import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from deploy import offline_updates as courier, runtime_assets as assets
import os

# Newer Git (2.5x on CI) runs detached auto-maintenance after fetch/commit. A
# background process still writing in .git races TemporaryDirectory cleanup
# ("Directory not empty"). Keep test repositories free of detached work.
QUIET_GIT={'GIT_CONFIG_COUNT':'4','GIT_CONFIG_KEY_0':'maintenance.auto','GIT_CONFIG_VALUE_0':'false',
           'GIT_CONFIG_KEY_1':'maintenance.autoDetach','GIT_CONFIG_VALUE_1':'false',
           'GIT_CONFIG_KEY_2':'gc.auto','GIT_CONFIG_VALUE_2':'0',
           'GIT_CONFIG_KEY_3':'gc.autoDetach','GIT_CONFIG_VALUE_3':'false'}


class CourierTests(unittest.TestCase):
    def setUp(self):
        quiet=patch.dict(os.environ,QUIET_GIT);quiet.start();self.addCleanup(quiet.stop)
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.source=self.root/'source';self.tiny=self.root/'tiny'
        courier.run(['git','init',self.source])
        self.source_git('symbolic-ref','HEAD','refs/heads/main')
        self.source_git('config','user.name','Courier Test');self.source_git('config','user.email','test@example.invalid')
        (self.source/'version.txt').write_text('old')
        self.source_git('add','.');self.source_git('commit','-m','old')
        self.old=self.source_git('rev-parse','HEAD').decode().strip()
        self.old_bundle=self.root/'old.bundle';self.source_git('bundle','create',str(self.old_bundle),'main')
        courier.run(['git','clone',self.source,self.tiny])
        self.git('remote','set-url','origin',courier.ORIGIN)
        (self.source/'version.txt').write_text('new')
        self.source_git('commit','-am','new')
        self.commit=self.source_git('rev-parse','HEAD').decode().strip()
        self.bundle=self.root/'update.bundle';self.source_git('bundle','create',str(self.bundle),'refs/heads/main')
        self.key=courier.ensure_key(self.root/'courier-key')
        self.signers=self.root/'allowed-signers'
        self.signers.write_text('duet '+self.key.with_suffix('.pub').read_text())

    def source_git(self,*args):return courier.run(['git','-C',self.source,*args])
    def git(self,*args):return courier.run(['git','-C',self.tiny,*args])

    def package(self,alter_manifest=False,alter_bundle=False):
        manifest={'schema':1,'repository':courier.REPOSITORY,'branch':'main','commit':self.commit,
                  'bundleSha256':courier.digest(self.bundle),'created':1}
        file=self.root/'manifest.json';file.write_text(json.dumps(manifest))
        courier.run(['ssh-keygen','-Y','sign','-f',self.key,'-n',courier.NAMESPACE,file])
        if alter_manifest:file.write_text(json.dumps(dict(manifest,commit=self.old)))
        package=self.root/'package.zip'
        with zipfile.ZipFile(package,'w') as archive:
            archive.write(file,'manifest.json');archive.write(self.root/'manifest.json.sig','manifest.json.sig')
            if alter_bundle:archive.writestr('update.bundle',b'not the signed bundle')
            else:archive.write(self.bundle,'update.bundle')
        return package

    def test_signature_checksum_and_real_offline_fast_forward(self):
        target=self.root/'verified';target.mkdir()
        manifest=courier.verify_package(self.package(),self.signers,target)
        checked=[]
        result=courier.apply_checkout(self.tiny,target/'update.bundle',manifest['commit'],self.git,lambda changed:checked.extend(changed))
        self.assertTrue(result['ok']);self.assertEqual((self.tiny/'version.txt').read_text(),'new')
        self.assertEqual(checked,['version.txt'])
        # Reconnection after a lost receipt is idempotent.
        again=courier.apply_checkout(self.tiny,target/'update.bundle',manifest['commit'],self.git,lambda changed:None)
        self.assertFalse(again['changed'])
        with self.assertRaises(RuntimeError):courier.apply_checkout(self.tiny,self.old_bundle,self.old,self.git,lambda changed:None)

    def test_reject_signature_or_checksum_tampering(self):
        for flags in [(True,False),(False,True)]:
            target=self.root/('verify'+str(flags));target.mkdir()
            signature=self.root/'manifest.json.sig'
            if signature.exists():signature.unlink()
            with self.assertRaises((ValueError,RuntimeError)):
                courier.verify_package(self.package(*flags),self.signers,target)
        self.assertEqual(self.git('rev-parse','HEAD').decode().strip(),self.old)

    def test_local_work_and_ignored_collision_are_preserved(self):
        (self.tiny/'version.txt').write_text('my changes')
        with self.assertRaises(ValueError):courier.apply_checkout(self.tiny,self.bundle,self.commit,self.git,lambda changed:None)
        self.assertEqual((self.tiny/'version.txt').read_text(),'my changes')
        self.git('restore','version.txt')
        (self.source/'new.local').write_text('from update')
        self.source_git('add','.');self.source_git('commit','-m','new file')
        commit=self.source_git('rev-parse','HEAD').decode().strip()
        bundle=self.root/'collision.bundle';self.source_git('bundle','create',str(bundle),'main')
        (self.tiny/'.git/info/exclude').write_text('new.local\n')
        (self.tiny/'new.local').write_text('local data')
        with self.assertRaises(ValueError):courier.apply_checkout(self.tiny,bundle,commit,self.git,lambda changed:None)
        self.assertEqual((self.tiny/'new.local').read_text(),'local data')
        (self.tiny/'new.local').unlink()
        (self.source/'local-cache').mkdir();(self.source/'local-cache/new.txt').write_text('new source')
        self.source_git('add','.');self.source_git('commit','-m','new directory')
        commit=self.source_git('rev-parse','HEAD').decode().strip()
        bundle=self.root/'parent-collision.bundle';self.source_git('bundle','create',str(bundle),'main')
        (self.tiny/'.git/info/exclude').write_text('new.local\nlocal-cache\n')
        (self.tiny/'local-cache').write_text('local parent data')
        with self.assertRaises(ValueError):courier.apply_checkout(self.tiny,bundle,commit,self.git,lambda changed:None)
        self.assertEqual((self.tiny/'local-cache').read_text(),'local parent data')

    def test_failed_validation_rolls_back_and_retains_notes(self):
        def fail(changed):
            (self.tiny/'notes.txt').write_text('user note')
            raise RuntimeError('health check failed')
        restored=[]
        with self.assertRaises(RuntimeError):
            courier.apply_checkout(self.tiny,self.bundle,self.commit,self.git,fail,lambda:restored.append(True))
        self.assertEqual(self.git('rev-parse','HEAD').decode().strip(),self.old)
        self.assertEqual((self.tiny/'version.txt').read_text(),'old')
        self.assertEqual((self.tiny/'notes.txt').read_text(),'user note')
        self.assertEqual(restored,[True])

    def test_duet_helpers_refresh_but_customizations_are_preserved(self):
        folder=self.source/'duet';folder.mkdir()
        (folder/'proxy.py').write_text('VERSION = 1\n')
        (folder/'launch.sh').write_text('#!/bin/bash\nexit 0\n')
        self.source_git('add','.');self.source_git('commit','-m','old helpers')
        runtime=self.root/'display';runtime.mkdir()
        (runtime/'proxy.py').write_text('VERSION = 1\n')
        (runtime/'launch.sh').write_text('#!/bin/bash\necho my_customization\n')
        (folder/'proxy.py').write_text('VERSION = 2\n')
        self.source_git('commit','-am','new helper')
        commit=self.source_git('rev-parse','HEAD').decode().strip()
        result=courier.refresh_duet_runtime(self.source/'.git',commit,runtime)
        self.assertEqual((runtime/'proxy.py').read_text(),'VERSION = 2\n')
        self.assertEqual(result['launch.sh'],'local customization preserved')
        self.assertIn('my_customization',(runtime/'launch.sh').read_text())

    def test_worker_fix_is_published_even_when_full_disk_blocks_the_download(self):
        deploy=self.source/'deploy';deploy.mkdir()
        for name in courier.COMPONENTS:(deploy/name).write_text('FIXED = True\n')
        (deploy/'offline-runtime.json').write_text('{"schema":1,"image":"x","ubuntu":{}}')
        self.source_git('add','.');self.source_git('commit','-m','worker fix')
        fixed=self.source_git('rev-parse','HEAD').decode().strip()
        state=self.root/'duet'/'courier'
        def full(cache,spec):raise assets.InsufficientSpace('Insufficient Duet storage')
        with patch.object(courier,'ORIGIN',str(self.source)),patch.object(assets,'build',full):
            with self.assertRaises(assets.InsufficientSpace):courier.prepare(state,self.key)
        current=self.root/'duet'/'courier-current'
        self.assertEqual(current.resolve().name,fixed)
        self.assertEqual((current/'runtime_assets.py').read_text(),'FIXED = True\n')
        self.assertFalse((state/'ready.zip').exists())

    def test_only_an_acknowledged_package_is_released_for_space(self):
        state=self.root/'courier';state.mkdir()
        with zipfile.ZipFile(state/'ready.zip','w') as archive:archive.writestr('manifest.json',json.dumps({'commit':self.commit,'payloadId':'p1'}))
        self.assertFalse(courier.release_delivered_package(state))
        (state/'delivered.json').write_text(json.dumps({'ok':True,'commit':self.commit,'payloadId':'old'}))
        self.assertFalse(courier.release_delivered_package(state))
        self.assertTrue((state/'ready.zip').exists())
        (state/'delivered.json').write_text(json.dumps({'ok':True,'commit':self.commit,'payloadId':'p1'}))
        self.assertTrue(courier.release_delivered_package(state))
        self.assertFalse((state/'ready.zip').exists())

    def test_unexpected_archive_paths_and_ref_mismatch(self):
        package=self.root/'evil.zip'
        with zipfile.ZipFile(package,'w') as archive:archive.writestr('../outside','bad')
        target=self.root/'target';target.mkdir()
        with self.assertRaises(ValueError):courier.verify_package(package,self.signers,target)
        self.assertFalse((self.root/'outside').exists())
        with self.assertRaises(ValueError):courier.apply_checkout(self.tiny,self.bundle,self.old,self.git,lambda changed:None)

    def test_display_repair_only_fills_missing_enabled_managed_files(self):
        src=self.source/'duet';src.mkdir()
        (src/'launch.sh').write_text('#!/bin/bash\nexit 0\n')
        (src/'launcher_lock.py').write_text('VERSION=2\n')
        (src/'proxy.py').write_text('VERSION=2\n')
        self.source_git('add','duet');self.source_git('commit','-m','display')
        dest=self.root/'.local/share/drive-console';dest.mkdir(parents=True)
        entry=self.root/'.config/autostart/drive-console-duet.desktop'
        entry.parent.mkdir(parents=True)
        entry.write_text(f'Exec=/usr/bin/python3 {dest}/launcher_lock.py {dest}/launch.sh\nX-GNOME-Autostart-enabled=true\n')
        (dest/'proxy.py').write_text('customized')
        def repair():return courier.restore_missing_display(self.source/'.git','HEAD',dest)
        with patch.object(Path,'home',return_value=self.root):
            original=entry.read_text()
            entry.write_text(original+'Hidden=true\n')
            self.assertEqual(repair(),[])
            entry.write_text(original)
            self.assertEqual(repair(),['launch.sh','launcher_lock.py'])
            self.assertEqual((dest/'proxy.py').read_text(),'customized')
            self.assertTrue(os.access(dest/'launch.sh',os.X_OK))
            self.assertFalse((dest/'duet-activation.json').exists())
            self.assertEqual(repair(),[])

    def test_standalone_rollback_refuses_concurrent_owner_edit(self):
        script=(Path(__file__).resolve().parents[1]/'deploy/update.sh').read_text()
        rollback=script[script.index('rollback(){'):script.index('run_git merge --ff-only')]
        self.git('fetch',self.bundle,'refs/heads/main')
        self.git('merge','--ff-only',self.commit)
        candidate=self.tiny/'version.txt'
        candidate.write_text('manual change during tests')
        harness='run_git(){ git "$@"; }\nsystemctl(){ touch restarted; }\n'
        with self.assertRaises(RuntimeError):
            courier.run(['bash','-c',harness+rollback+'\nOLD=$1 NEW=$2 rollback','test',self.old,self.commit],cwd=self.tiny)
        self.assertEqual(candidate.read_text(),'manual change during tests')
        self.assertFalse((self.tiny/'restarted').exists())
