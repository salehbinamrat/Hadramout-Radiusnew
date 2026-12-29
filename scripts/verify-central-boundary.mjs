// Compare tracked, staged and new files with the reviewed HRN-LAN-CENTRAL-001 baseline.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const git=(...args)=>execFileSync('git',args,{cwd:fileURLToPath(new URL('..',import.meta.url)),encoding:'utf8'}).split('\0').filter(Boolean);
const base='09f1a45dea22af8cccb36f6edda6bfcccc9d1ffd';
const router='backend/src/app/api/network/routers/';
const ui='frontend/src/app/admin/network/routers/';
const allowed=new Set([
  ...['route.ts','[id]/local-profiles/route.ts','[id]/diagnostics/route.ts','[id]/setup-radius/route.ts'].map(p=>router+p),
  'backend/src/server/services/network/direct-radius.ts',
  'backend/src/server/services/mikrotik/local-hotspot.ts',
  ...['RouterOnboarding.tsx','LocalProfiles.tsx','page.tsx','[id]/page.tsx'].map(p=>ui+p),
  'frontend/src/components/network/RadiusFieldCheck.tsx',
  'frontend/scripts/router-settings-browser.mjs','frontend/scripts/connection-center-browser.mjs',
  'scripts/verify-central-boundary.mjs','scripts/check-lan-maintenance.mjs',
]);
const changed=new Set([...git('diff','--no-renames','--name-only','-z',base,'--'),
 ...git('ls-files','-z','--others','--exclude-standard')]);
const outside=[...changed].filter(p=>!allowed.has(p)&&!/^docs\/|^backend\/tests\/[^/]+\.(lab\.ts|test\.mjs)$/.test(p));
if(outside.length){console.error('OUTSIDE_LAN_SCOPE',outside);process.exitCode=1}
else console.log('CENTRAL_BOUNDARY_OK',base,changed.size);
