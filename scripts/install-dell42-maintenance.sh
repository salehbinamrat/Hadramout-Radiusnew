#!/bin/bash
# One-time root administrator entry point. Not callable through the web sudo rule.
# Requires a separately signed maintenance permit for this exact clean checkout.
set -Eeuo pipefail
trap 'echo "MAINTENANCE_HOLD=line.$LINENO" >&2' ERR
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
installed=$(runuser -u "$user" -- git --no-replace-objects -c core.hooksPath=/dev/null -C /var/www/salfanet-radius rev-parse HEAD)
presence=false
case "$installed" in
  9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7) presence=true ;;
  903835eb662146e8b6b328b6c2bd9bce95645dda) ;;
  *) exit 1 ;;
esac
# The permit binds both the source archive and the already trusted publisher key.
# Private signing material is never opened by the installer.
read -r target digest transition < <(node --input-type=module - "$root" "$bundle" "$installed" <<'JS'
import {readFileSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [root,bundle,installed]=process.argv.slice(2);
try {
  const {verifyMaintenancePermit,PLANS50}=await import(pathToFileURL(root+'/scripts/dell42-maintenance-permit.mjs'));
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
  // Refuse a different target before publishing any marker or changing helpers.
  const {validatePermitReplacement}=await import(pathToFileURL(root+'/scripts/dell42-permit-state.mjs'));
  validatePermitReplacement('/var/lib/hadramout-update/private/dell42-maintenance.json',v,
    readFileSync(bundle+'/maintenance.sig'),pem,{installedCommit:installed,target,tree:git(['rev-parse','HEAD^{tree}']),
    archiveSha256:digest,archiveSize:archive.length,publisherSha256:createHash('sha256').update(pem).digest('hex')});
  console.log(target+' '+digest+' '+(v.format===PLANS50.format?'transition50':'transition'));
} catch {console.error('MAINTENANCE_SIGNATURE_HOLD');process.exitCode=1;}
JS
)
[[ $target =~ ^[a-f0-9]{40}$ && $digest =~ ^[a-f0-9]{64}$ ]]
if [[ -e $private/dell42-install.pending || -L $private/dell42-install.pending ]]; then
  [[ ! -L $private/dell42-install.pending && $(stat -c '%u:%g:%a' "$private/dell42-install.pending") == 0:0:600 ]]
  [[ $(cat "$private/dell42-install.pending") == "$target" ]]
fi
[[ $transition == transition || $transition == transition50 ]]
(cd "$root"; node scripts/verify-dell42-maintenance.mjs "$transition" "$installed" "$target")
cmp -s "$root/scripts/mobile-local-tls.py" /usr/local/lib/hadramout-mobile/helper.py
systemctl is-active --quiet hadramout-mobile.socket
cmp -s "$root/frontend/vps-install/hadramout-nas-sync.py" /usr/local/sbin/hadramout-nas-sync
cmp -s "$root/frontend/vps-install/nas-ufw.py" /usr/local/lib/hadramout-nas-ufw.py
# The existing Dell bridge gained read-only health fields in the approved
# application revision. Refuse unknown local edits; never run a routing action.
cloud_lib=/usr/local/lib/hadramout-links
cloud_state=/var/lib/hadramout-links
rp_guard_directory "$cloud_lib"
rp_guard_directory "$cloud_state"
[[ -f $cloud_state/dell-host && ! -L $cloud_state/dell-host ]]
[[ ! -e $cloud_state/gateway && ! -e $cloud_state/cert.pem && ! -e $cloud_state/key.pem ]]
[[ -f $cloud_lib/hr_gateway.py && ! -L $cloud_lib/hr_gateway.py && $(stat -c '%u:%g:%a' "$cloud_lib/hr_gateway.py") == 0:0:700 ]]
rp_guard_directory /usr/local/sbin
[[ -f /usr/local/sbin/hadramout-remote-site && ! -L /usr/local/sbin/hadramout-remote-site && $(stat -c '%u:%g:%a' /usr/local/sbin/hadramout-remote-site) == 0:0:755 ]]
cmp -s "$root/frontend/vps-install/hadramout-remote-site.py" /usr/local/sbin/hadramout-remote-site
cloud_digest=$(sha256sum "$cloud_lib/hr_gateway.py" | cut -d' ' -f1)
if $presence; then
  cmp -s "$root/frontend/vps-install/hr_gateway.py" "$cloud_lib/hr_gateway.py"
fi
case "$cloud_digest" in
  9c0fb6379df6a881792370205a4ff4ce8da01dd6ba5adc79c2770212bc7689e8|88d00fc3a6825729694c06a6af7c062b5f24187186fdcd7b2f3bc68c81762adf) ;;
  *) echo MAINTENANCE_CLOUD_HELPER_HOLD >&2; exit 1;;
esac
[[ $(sha256sum "$root/frontend/vps-install/hr_gateway.py" | cut -d' ' -f1) == 88d00fc3a6825729694c06a6af7c062b5f24187186fdcd7b2f3bc68c81762adf ]]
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
for unit in hadramout-update.service hadramout-update-failure-recover.service hadramout-update-recover.service hadramout-update-verify@.service; do
  path="/etc/systemd/system/$unit"
  [[ -f $path && ! -L $path && $(stat -c '%u:%g:%a' "$path") == 0:0:644 ]]
  cmp -s "$root/frontend/vps-install/safe-update/$unit" "$path"
done
# The panel supervisor provisions exactly one post-PM2 boot proof. Preserve
# that file in place. Never allow an override just because its name matches.
check_recovery_dropins() {
  local verify="hadramout-update-verify@$user.service" unit paths proof reload
  proof="/etc/systemd/system/$verify.d/radiusplus.conf"
  for unit in hadramout-update-failure-recover.service hadramout-update-recover.service "$verify"; do
    paths=$(systemctl show "$unit" -p DropInPaths --value) || return 1
    reload=$(systemctl show "$unit" -p NeedDaemonReload --value) || return 1
    [[ $reload == no ]] || return 1
    if [[ $unit != "$verify" ]]; then
      [[ -z $paths ]] || return 1
    elif [[ -z $paths ]]; then
      # Older bootstrap installations have no proof drop-in.
      [[ $presence == false && ! -e $proof && ! -L $proof ]] || return 1
    else
      [[ $paths == "$proof" ]] || return 1
      rp_guard_directory "${proof%/*}"
      [[ -f $proof && ! -L $proof && $(stat -c '%u:%g:%a:%h' "$proof") == 0:0:644:1 ]] || return 1
      # Exact bytes of the verified unit in radiusplus-supervisor.sh at 903835e.
      printf '4a0e7f587d0a647dbf7bf1997ff4d78a153f9c67931ae15a95adebf729c9ba86  %s\n' "$proof" |
        sha256sum --check --status || return 1
    fi
  done
}
check_recovery_dropins || { echo MAINTENANCE_RECOVERY_DROPIN_HOLD >&2; exit 1; }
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
check_site() {
  local operation=$1
  if $presence; then operation=presence-"$operation"; fi
  python3 -I "$root/scripts/dell42-radius-site.py" "$operation" "$target"
}
check_site check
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
# Publish the backward-compatible request barrier while both locks are held,
# before any pending marker or privileged-library exchange can be interrupted.
tmp=$(mktemp /usr/local/sbin/.hadramout-request.XXXXXXXX)
install -o root -g root -m 755 "$root/frontend/vps-install/safe-update/request.sh" "$tmp"
mv -T "$tmp" /usr/local/sbin/hadramout-update-request
sync -f /usr/local/sbin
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
# Serialize with both bridge installation and active site operations. Replace
# only the code file atomically; all trust stores, keys, tunnels and routes stay
# untouched. The additional health fields are compatible with the old app too.
(
  [[ ! -L /run/hadramout-links-install.lock && ! -L /run/hadramout-remote-site.lock && ! -L $cloud_state/lock ]]
  exec 5>>/run/hadramout-links-install.lock
  flock -w 10 5
  exec 6>>/run/hadramout-remote-site.lock
  flock -w 10 6
  exec 4>>"$cloud_state/lock"
  flock -w 10 4
  [[ $(sha256sum "$cloud_lib/hr_gateway.py" | cut -d' ' -f1) == "$cloud_digest" ]]
  if [[ $cloud_digest == 9c0fb6379df6a881792370205a4ff4ce8da01dd6ba5adc79c2770212bc7689e8 ]]; then
    tmp=$(mktemp "$backup/.gateway.XXXXXXXX")
    install -o root -g root -m 600 "$cloud_lib/hr_gateway.py" "$tmp"
    mv -T "$tmp" "$backup/gateway-before.py"
    sync -f "$backup"
    tmp=$(mktemp "$cloud_lib/.gateway.XXXXXXXX")
    install -o root -g root -m 700 "$root/frontend/vps-install/hr_gateway.py" "$tmp"
    mv -T "$tmp" "$cloud_lib/hr_gateway.py"
    sync -f "$cloud_lib"
  fi
  cmp -s "$root/frontend/vps-install/hr_gateway.py" "$cloud_lib/hr_gateway.py"
)
# Installer idle checks and locks exclude an active swap. A renewed signed
# authorization may replace an expired record only for the identical target.
node --input-type=module - "$lib" "$bundle" "$target" "$digest" <<'STATE'
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [lib,bundle,target,digest]=process.argv.slice(2);
const {savePermitState}=await import(pathToFileURL(lib+'/dell42-permit-state.mjs'));
const permit=JSON.parse(readFileSync(bundle+'/maintenance.json'));
const pem=readFileSync('/etc/hadramout-update/publisher.pem');
savePermitState('/var/lib/hadramout-update/private/dell42-maintenance.json',permit,
  readFileSync(bundle+'/maintenance.sig'),pem,{installedCommit:permit.baseline,target,tree:permit.tree,
  archiveSha256:digest,archiveSize:permit.archiveSize,publisherSha256:createHash('sha256').update(pem).digest('hex')});
STATE
node "$lib/verify-dell42-maintenance.mjs" permit "$target" "$digest" >/dev/null
check_site apply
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
