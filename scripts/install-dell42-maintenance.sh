#!/bin/bash
# One-time root administrator entry point. Not callable through the web sudo rule.
# Requires a separately signed maintenance permit for this exact clean checkout.
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin
[[ $EUID == 0 && $# == 1 && $1 = /* ]]
root=$(cd "$(dirname "$0")/.." && pwd -P)
bundle=$1
source "$root/frontend/vps-install/radiusplus-supervisor.sh"
rp_guard_directory "$root"
rp_guard_directory "$bundle"
lib=/usr/local/lib/hadramout-update
private=/var/lib/hadramout-update/private
rp_guard_directory "$lib"
rp_guard_directory "$private"
[[ $(stat -c '%u:%g:%a' /etc/hadramout-update/app-user) == 0:0:600 ]]
user=$(cat /etc/hadramout-update/app-user)
[[ $user =~ ^[a-z_][a-z0-9_-]*$ && $user != root ]]
rp_check_units "$user"
exec 7>/run/radiusplus-provision.lock
exec 8>"$private/worker.lock"
exec 9>"$private/request.lock"
flock -n 7
flock -n 8
flock -n 9
rp_idle
[[ ! -e $private/expansion.pending ]]
if [[ -e $private/dell42-maintenance.json || -L $private/dell42-maintenance.json ]]; then
  [[ ! -L $private/dell42-maintenance.json && ! -L $private/dell42-maintenance.sig ]]
  cmp -s "$bundle/maintenance.json" "$private/dell42-maintenance.json"
  cmp -s "$bundle/maintenance.sig" "$private/dell42-maintenance.sig"
fi
installed=$(runuser -u "$user" -- git --no-replace-objects -c core.hooksPath=/dev/null -C /var/www/salfanet-radius rev-parse HEAD)
[[ $installed == 903835eb662146e8b6b328b6c2bd9bce95645dda ]]
# The permit binds both the source archive and the already trusted publisher key.
# Private signing material is never opened by the installer.
read -r target digest < <(node --input-type=module - "$root" "$bundle" "$installed" <<'JS'
import {readFileSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [root,bundle,installed]=process.argv.slice(2);
try {
  const {verifyMaintenancePermit}=await import(pathToFileURL(root+'/scripts/dell42-maintenance-permit.mjs'));
  for(const name of ['maintenance.json','maintenance.sig']) {
    const s=lstatSync(bundle+'/'+name);
    if(!s.isFile()||s.uid!==0||(s.mode&0o077)||s.size<1||s.size>4096)throw Error();
  }
  const key='/etc/hadramout-update/publisher.pem',s=lstatSync(key);
  if(!s.isFile()||s.uid!==0||(s.mode&0o022)||s.size>4096)throw Error();
  const pem=readFileSync(key),v=JSON.parse(readFileSync(bundle+'/maintenance.json'));
  const git=args=>execFileSync('git',['--no-replace-objects','-c','core.hooksPath=/dev/null',...args],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trimEnd();
  if(git(['symbolic-ref','--short','HEAD'])!=='main'||git(['status','--porcelain','--untracked-files=all','--ignored=matching'])||
     git(['remote','get-url','--all','origin'])!=='https://github.com/salehbinamrat/Hadramout-Radiusnew.git')throw Error();
  const target=git(['rev-parse','HEAD']);
  git(['merge-base','--is-ancestor',target,'refs/remotes/origin/main']);
  if(git(['show','HEAD:VERSION'])!==v.version)throw Error();
  const archive=execFileSync('git',['--no-replace-objects','archive','--format=tar',target],{cwd:root,maxBuffer:256*1024*1024});
  const digest=createHash('sha256').update(archive).digest('hex');
  if(!verifyMaintenancePermit(v,readFileSync(bundle+'/maintenance.sig'),pem,{
    installedCommit:installed,target,tree:git(['rev-parse','HEAD^{tree}']),archiveSha256:digest,archiveSize:archive.length,
    publisherSha256:createHash('sha256').update(pem).digest('hex'),
  }))throw Error();
  console.log(target+' '+digest);
} catch {console.error('MAINTENANCE_SIGNATURE_HOLD');process.exitCode=1;}
JS
)
[[ $target =~ ^[a-f0-9]{40}$ && $digest =~ ^[a-f0-9]{64}$ ]]
(cd "$root"; node scripts/verify-dell42-maintenance.mjs transition "$installed" "$target")
cmp -s "$root/scripts/mobile-local-tls.py" /usr/local/lib/hadramout-mobile/helper.py
systemctl is-active --quiet hadramout-mobile.socket
cmp -s "$root/frontend/vps-install/hadramout-nas-sync.py" /usr/local/sbin/hadramout-nas-sync
cmp -s "$root/frontend/vps-install/nas-ufw.py" /usr/local/lib/hadramout-nas-ufw.py
# Complete these checks before replacing any privileged executable.
override=/etc/systemd/system/hadramout-update.service.d
[[ ! -L $override ]]
if [[ -d $override ]]; then rp_guard_directory "$override"; fi
if [[ -e $override/dell42.conf ]]; then
  [[ ! -L $override/dell42.conf && $(stat -c '%u:%g:%a' "$override/dell42.conf") == 0:0:644 ]]
  printf '[Service]\nExecStart=\nExecStart=/bin/bash /usr/local/lib/hadramout-update/worker.sh --dell42-maintenance\n' | cmp -s - "$override/dell42.conf"
fi
dropins=$(systemctl show hadramout-update.service -p DropInPaths --value)
[[ -z $dropins || $dropins == "$override/dell42.conf" ]]
cmp -s "$root/frontend/vps-install/safe-update/hadramout-update.service" /etc/systemd/system/hadramout-update.service
[[ -z $(find "$lib" \( -type l -o ! -user root -o -perm /022 \) -print -quit) ]]
[[ ! -L /usr/local/sbin/hadramout-update-request ]]
backup="$private/dell42-install-$target"
previous="/usr/local/lib/.hadramout-update-before-$target"
if [[ -e $backup ]]; then
  rp_guard_directory "$backup"
else
  [[ ! -e $previous && ! -L $previous ]]
  mkdir -m 700 "$backup"
fi
if [[ ! -e $backup/supervisor-before.sha256 ]]; then
  [[ ! -e $backup/exchange.json ]]
  archive_tmp=$(mktemp "$backup/.supervisor.XXXXXXXX")
  sum_tmp=$(mktemp "$backup/.sha256.XXXXXXXX")
  tar -C / -cf "$archive_tmp" usr/local/lib/hadramout-update usr/local/sbin/hadramout-update-request etc/systemd/system/hadramout-update.service
  printf '%s  supervisor-before.tar\n' "$(sha256sum "$archive_tmp" | cut -d' ' -f1)" >"$sum_tmp"
  mv -T "$archive_tmp" "$backup/supervisor-before.tar"
  mv -T "$sum_tmp" "$backup/supervisor-before.sha256"
  sync -f "$backup"
fi
(cd "$backup"; sha256sum -c supervisor-before.sha256 >/dev/null)
if [[ -e $private/dell42-install.pending || -L $private/dell42-install.pending ]]; then
  [[ ! -L $private/dell42-install.pending && $(stat -c '%u:%g:%a' "$private/dell42-install.pending") == 0:0:600 ]]
  [[ $(cat "$private/dell42-install.pending") == "$target" ]]
else
  tmp=$(mktemp "$private/install.XXXXXXXX")
  printf '%s\n' "$target" >"$tmp"
  mv -T "$tmp" "$private/dell42-install.pending"
  sync -f "$private"
fi
# Durable before/after inventories allow repeating this command after a cut
# before worker startup. A changed library or journal is never silently replaced.
python3 -I "$root/scripts/dell42-supervisor-exchange.py" "$root" "$target"
tmp=$(mktemp /usr/local/sbin/.hadramout-request.XXXXXXXX)
install -o root -g root -m 755 "$lib/request.sh" "$tmp"
mv -T "$tmp" /usr/local/sbin/hadramout-update-request
install -o root -g root -m 600 "$bundle/maintenance.sig" "$private/dell42-maintenance.sig"
install -o root -g root -m 600 "$bundle/maintenance.json" "$private/dell42-maintenance.json"
node "$lib/verify-dell42-maintenance.mjs" permit "$target" "$digest" >/dev/null
install -d -o root -g root -m 755 "$override"
tmp=$(mktemp "$override/.dell42.XXXXXXXX")
printf '[Service]\nExecStart=\nExecStart=/bin/bash /usr/local/lib/hadramout-update/worker.sh --dell42-maintenance\n' >"$tmp"
chmod 644 "$tmp"
mv -T "$tmp" "$override/dell42.conf"
tmp=$(mktemp "$private/request.XXXXXXXX")
printf '%s\n%s\n\n' "$target" "$digest" >"$tmp"
mv -T "$tmp" "$private/request"
sync -f "$private"
systemctl daemon-reload
rm -- "$private/dell42-install.pending"
sync -f "$private"
flock -u 9
flock -u 8
flock -u 7
systemctl start --no-block hadramout-update.service
echo MAINTENANCE_STARTED
