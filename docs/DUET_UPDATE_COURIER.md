# Duet update courier

Already paired? Run `bash duet/update.sh cayden@172.16.42.2` from the checkout
for a password-free manual check. Routine updates do not need another pairing or
`sudo systemctl restart`. Enabled couriers check every four minutes and retry
Tiny delivery every 30 seconds; long-running jobs finish before the next check.

Use the [one-device automatic update setup](ONE_DEVICE_UPDATES.md). The current
courier downloads software, the official Home Assistant image and signed Ubuntu
Docker prerequisites on **Duet**, then installs on the offline **Tiny** over the
existing wired SSH link. Home Assistant does not need a separate Internet
connection on Tiny for the carried installation.

The one-time setup, initiated on Duet, is:

```sh
cd ~/car-dashboard
git pull --ff-only
bash duet/setup-offline-updates.sh cayden@172.16.42.2
```

Tiny must be attached for pairing and already have its existing dashboard/SSH
setup. Replace the account as appropriate. After pairing, downloads, retries,
transfers, validation and managed updater self-upgrades run automatically.

Old Git-only v1 receivers require this one-time bootstrap upgrade before accepting
full runtime bundles. All previously recorded car/GPS data and normal recovery
interfaces remain separate from the transferred packages.

Pairing uses administrative password/keyboard-interactive authentication by
default, excluding agent keys and existing multiplexed connections. The
display-only key can authenticate but is restricted from running pairing
commands, so it must never be selected for this bootstrap. The courier key
remains restricted too. Host-key verification is preserved.

For a Tiny that permits only an administrative SSH key, explicitly select your
normal unrestricted admin identity when running setup:

```sh
CAR_ADMIN_IDENTITY="$HOME/.ssh/my-admin-key" bash duet/setup-offline-updates.sh cayden@172.16.42.2
```

Do not select the display or courier identity. SSH and sudo may prompt separately
for the Tiny's normal password. Failed bootstrap phases now report their names;
background downloads are not cancelled by a pairing failure.

When the copied receiver is newer than Tiny's checkout, pairing deliberately
prints that role setup is deferred. This is expected: the signed courier bundle
updates Git before provisioning the current networking/GPS/application features.
It must not try to read new role source files from the old Git commit or execute
unverified working-tree replacements. No additional manual role setup is needed.

Offline APT uses its normal acquisition phase against the carried, signed
`file:` repository; `--no-download` can otherwise leave a relative package
basename for dpkg. This does not enable Internet package sources. Already
installed root packages are preserved with `--no-upgrade`, avoiding unnecessary
desktop-package upgrades and their version-locked reverse dependencies.

Docker 29's containerd image store can expose a manifest digest as the image ID,
while older Docker versions expose the image configuration digest. The receiver
keeps the signed configuration digest as the integrity pin. For containerd it
streams the local Docker save API, hashes the selected manifest/configuration,
checks the manifest-to-config binding and the selected image's platform/layer
IDs, then passes Docker's immutable engine ID to the Home Assistant manager.
A matching tag alone is never sufficient. A protected local proof cache avoids
exporting unchanged images on subsequent updates. No extra image copy is written
to disk and no image registry connection is needed on Tiny.

The optional `tests/native_docker_identity.py --socket /path/to/disposable/docker.sock`
regression test exercises loading, verification and stopped-container creation
against an explicitly isolated daemon. It refuses the production default socket.

### Missing display helpers

During normal preparation the Duet checks for an enabled, installer-created
GNOME autostart entry. If its managed display files are missing, the worker
checks the replacement sources from the fetched commit and creates only absent
files. This runs even when the prepared archive is current. It does not launch
Firefox, generate SSH keys, change host trust, or enable a disabled kiosk.
Recovery takes effect at the next graphical login. A customized or disabled
entry, symlinked helpers, and existing local files are left alone by this repair.
