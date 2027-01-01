import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../control/web/panel.js',import.meta.url),'utf8');
function panel(){
  const controls={};
  const document={getElementById:id=>controls[id]??={addEventListener(){},replaceChildren(){},append(){}},
    createElement:()=>({append(){}})};
  const device=document.getElementById('device');
  device.value='tiny';
  const posts=[];
  const api=Function('document',source+`
    renderModules=renderPrefs=()=>{};
    return {refresh,save,change,respond(fn){call=fn;}};
  `)(document);
  api.respond(async(path,payload)=>{
    if(payload)posts.push(payload);
    return {items:[],revision:1};
  });
  return {api,posts,device,controls};
}
test('a failed device switch cannot redirect a draft',async()=>{
  const {api,device,posts}=panel();
  await api.refresh();
  device.value='duet';
  api.respond(async(path,payload)=>{
    if(payload)posts.push(payload);
    throw Error('offline');
  });
  await assert.rejects(api.refresh());
  api.change('home.map.visible',false);
  await api.save();
  assert.equal(posts.length,0);
});
test('a slow refresh and an in-flight save preserve later card edits',async()=>{
  const {api,posts}=panel();
  await api.refresh();
  const pending=api.refresh();
  api.change('home.clock.order',20);
  await pending;
  api.respond(async(path,payload)=>{
    if(payload){posts.push(payload);return {revision:posts.length+1};}
    return {revision:3,items:[]};
  });
  const saving=api.save();
  api.change('home.clock.order',30);
  await saving;
  await api.save();
  assert.deepEqual(posts,[
    {device:'tiny',baseRevision:1,changes:{'home.clock.order':20}},
    {device:'tiny',baseRevision:2,changes:{'home.clock.order':30}}
  ]);
});
