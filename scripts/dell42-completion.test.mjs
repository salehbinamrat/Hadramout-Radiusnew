import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
const worker=readFileSync(new URL('../frontend/vps-install/safe-update/worker.sh',import.meta.url),'utf8');
// Execute the actual function definitions with isolated directories and failed
// filesystem commands. Never load or run the privileged worker entry point.
const status=worker.slice(worker.indexOf('status() {'),worker.indexOf('\nstep() {'));
const complete=worker.slice(worker.indexOf('complete_maintenance() {'),worker.indexOf('\nrecover() {'));
for(const command of ['mktemp','printf','chmod','mv','sync']) {
  test('completion retains its journal when '+command+' fails',t=>{
    const dir=mkdtempSync(join(tmpdir(),'dell42-complete-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const privateDir=join(dir,'private');mkdirSync(privateDir);
    for(const file of ['swap.journal','dell42-maintenance.json'])writeFileSync(join(privateDir,file),'fixture');
    const result=spawnSync('bash',['-c',`
set -euo pipefail
STATE=$1; PRIVATE=$1/private; TARGET=fixture; LOCAL=fixture; STARTED=1; OP=
${status}
${complete}
${command}() { return 1; }
if complete_maintenance; then exit 99; fi
`,'fixture',dir],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.ok(existsSync(join(privateDir,'swap.journal')));
    assert.ok(existsSync(join(privateDir,'dell42-maintenance.json')));
  });
}
