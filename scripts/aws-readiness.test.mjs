import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, chmodSync, readFileSync } from 'node:fs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:tls';
import { once } from 'node:events';
import { promisify } from 'node:util';

const cwd = fileURLToPath(new URL('../',import.meta.url));
const env = {
  PATH:process.env.PATH, INSTALL_LOG:'/dev/null', INSTALL_LOG_INITIALIZED:'true',
  DEPLOY_ENV:'vps', RADIUSPLUS_DEPLOYMENT_MODE:'aws', VPS_DOMAIN:'portal.example.org',
  RADIUS_SERVER_IP:'10.7.0.3', VPS_IP:'8.8.8.8', RADIUSPLUS_PANEL_SHA:'a'.repeat(40),
};
function run(file,args,extra={}) {
  return spawnSync(file,args,{cwd,encoding:'utf8',timeout:10000,env:{...env,...extra}});
}
function checkPython(checks,extra) {
  const result=run('python3',['-I','-B','-c',`
from pathlib import Path
import json, os, runpy
from unittest.mock import patch
lab = runpy.run_path('frontend/vps-install/aws-readiness.py')
${checks}
`],extra);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,'');
}

test('AWS initialization keeps explicit VPS, private NAS and domain settings without external IP discovery',()=>{
  const result=run('bash',['-c',`
source frontend/vps-install/vps-installer.sh
validate_aws_host() { [[ $VPS_DOMAIN == portal.example.org && $RADIUS_SERVER_IP == 10.7.0.3 ]]; }
detect_ip_address() { echo unexpected; return 1; }
initialize_installer
[[ $VPS_DOMAIN == portal.example.org && $VPS_IP == 8.8.8.8 && $VPS_USE_SSL == true ]]
DEPLOY_ENV=vm
if initialize_installer; then exit 1; fi
DEPLOY_ENV=vps
VPS_DOMAIN=''
if initialize_installer; then exit 1; fi
`]);
  assert.equal(result.status,0,result.stderr);
});

test('AWS direct host validation rejects ambiguous DNS, unbound service IP and unreadable certs without exposing config',()=>{
  checkPython(`
inspect = lab['inspect']
bound = lab['bound']
def addresses(host, port, **kwargs):
    assert host=='portal.example.org' and port==443
    return [(2,1,6,'',('8.8.8.8',443))]
def links(name):
    return json.dumps([dict(ifname=name,addr_info=[dict(local='10.7.0.3',family='inet')])])
with patch('socket.getaddrinfo',side_effect=addresses) as dns, patch.dict(inspect.__globals__,
    {'command':lambda *args:links('ens5'),'certificate':lambda host:True}):
    env=dict(os.environ)
    good=inspect(env)
    assert good['status']=='PASS' and good['release']=='HOLD'
    assert all(value not in json.dumps(good) for value in ('portal.example.org','8.8.8.8','10.7.0.3','ens5'))
    for key,value in [('VPS_DOMAIN','a.local'),('VPS_DOMAIN','localhost'),('VPS_DOMAIN','a.b/../key'),
                      ('VPS_DOMAIN','x\\n.org'),('VPS_IP','10.7.0.3'),('RADIUS_SERVER_IP','8.8.8.8'),
                      ('RADIUS_SERVER_IP','10.7.0.4'),('RADIUSPLUS_DEPLOYMENT_MODE','hybrid')]:
        assert inspect({**env,key:value})['status']=='REVIEW'
    with patch.dict(inspect.__globals__,{'command':lambda *args:links('docker0')}):
        assert not inspect(env)['checks']['bound']
    with patch.dict(inspect.__globals__,{'certificate':lambda host:False}):
        assert not inspect(env)['checks']['tlsFiles']
    dns.side_effect=lambda *args,**kwargs: addresses(*args,**kwargs)+[(2,1,6,'',('1.1.1.1',443))]
    assert not inspect(env)['checks']['dns']
    dns.side_effect=OSError()
    assert inspect(env)['status']=='REVIEW'
`);
});

test('AWS emits one TLS proxy with private uploads, fixed redirect and rejected default host',()=>{
  const out=run('bash',['-c','source frontend/vps-install/install-nginx.sh; aws_nginx_site']);
  assert.equal(out.status,0,out.stderr);
  assert.match(out.stdout,/return 308 https:\/\/portal\.example\.org\$request_uri;/);
  assert.match(out.stdout,/ssl_reject_handshake on/);
  assert.match(out.stdout,/live\/portal\.example\.org\/fullchain.pem/);
  assert.doesNotMatch(out.stdout,/selfsigned|8\.8\.8\.8/);
  assert.equal(out.stdout.match(/include .*salfanet-uploads.conf;/g).length,1);
  assert.equal(out.stdout.match(/location \/api\/ \{/g).length,1);
  assert.doesNotMatch(out.stdout.split('ssl_certificate_key')[0],/proxy_pass/);
});

test('AWS rejects mismatched TLS names and keys, untrusted issuers and unsafe key permissions',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'radius-aws-'));
  t.after(()=>rmSync(folder,{force:true,recursive:true}));
  const ssl=(...args)=>execFileSync('openssl',args,{cwd:folder,stdio:'ignore',timeout:12000});
  ssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-days','3',
    '-subj','/CN=lab','-keyout','ca.key','-out','ca.pem');
  ssl('req','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-subj','/CN=portal.example.org',
    '-addext','subjectAltName=DNS:portal.example.org','-keyout','privkey.pem','-out','leaf.csr');
  ssl('x509','-req','-in','leaf.csr','-copy_extensions','copy','-CA','ca.pem','-CAkey','ca.key',
    '-CAcreateserial','-days','2','-out','fullchain.pem');
  const key=join(folder,'privkey.pem'), cert=join(folder,'fullchain.pem'),ca=join(folder,'ca.pem');
  chmodSync(key,0o600);
  checkPython(`
folder=Path(os.environ['LAB'])
for host in ['portal.example.org','other.example.org']:
    (folder/host).symlink_to(folder,target_is_directory=True)
verify = lab['certificate']
with patch.dict(verify.__globals__,{'LIVE':folder,'CA':folder/'ca.pem'}):
    assert verify('portal.example.org')
    try:
        assert not verify('other.example.org')
    except lab['subprocess'].CalledProcessError:
        pass
    key=folder/'privkey.pem'
    key.chmod(0o644)
    assert not verify('portal.example.org')
    key.chmod(0o600)
    key.rename(folder/'safe.key')
    key.symlink_to(folder/'ca.key')
    try:
        assert not verify('portal.example.org')
    except lab['ssl'].SSLError:
        pass
    key.unlink()
    (folder/'safe.key').rename(key)
`,{LAB:folder});
  const server=createServer({key:readFileSync(key),cert:readFileSync(cert)},socket=>socket.end());
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const probe=async(host,trust)=>{
    const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',`
      import {localGatewayCertificate} from './backend/src/server/network/cloud-readiness.ts';
      console.log(JSON.stringify(await localGatewayCertificate('${host}',${server.address().port})));
    `],{cwd,timeout:10000,env:trust?{NODE_EXTRA_CA_CERTS:ca}:{}});
    return JSON.parse(stdout);
  };
  const good=await probe('portal.example.org',true);
  assert.equal(good.certificateStatus,'verified');
  assert.ok(good.certificateDays>=0 && good.certificateDays<=2);
  for (const result of [await probe('other.example.org',true),await probe('portal.example.org',false)]) {
    assert.deepEqual(result,{certificateStatus:'rejected',certificateDays:null});
  }
});

test('runtime separates boots without saving raw Linux identifiers and tolerates unavailable boot evidence',()=>{
  checkPython(`
evidence=lab['boot_evidence']
first='99999999-2222-4444-aaaa-123456789012'
with patch.object(Path,'read_text',return_value=first):
    result=evidence()
    assert first not in json.dumps(result)
    assert len(result['fingerprint'])==64 and result['sampledAt']>0
    assert evidence()['fingerprint']==result['fingerprint']
with patch.object(Path,'read_text',return_value=first.upper()):
    assert evidence()['fingerprint']==result['fingerprint']
with patch.object(Path,'read_text',return_value=first.replace('9','8')):
    assert evidence()['fingerprint']!=result['fingerprint']
with patch.object(Path,'read_text',return_value='not a boot ID'):
    assert evidence() is None
with patch.object(Path,'read_text',side_effect=OSError()):
    assert evidence() is None
`);
});

test('post-boot requires both local revisions, the HTTPS upstream, a fixed redirect and every service',()=>{
  checkPython(`
runtime = lab['runtime']
sha = 'a'*40
def reply(port,path,domain=None):
    if port==80:
        return path=='/admin/login' and domain=='portal.example.org'
    assert (port, path) in [(3000, '/api/hadramout-health'),(3001,'/api/health'),(443,'/api/health')]
    return dict(commit=sha,dbReady=True,status='ok',memory='PRIVATE')
with patch.dict(runtime.__globals__, {'request':reply,'command':lambda *args:'active',
    'inspect':lambda env:dict(release='HOLD',checks={'domain':True})}):
    good=runtime(os.environ,sha)
    assert good['status']=='PASS' and good['release']=='HOLD'
    assert 'PRIVATE' not in json.dumps(good) and 'boot' in good
    assert runtime(os.environ,'b'*40)['status']=='REVIEW'
    for failed in (3000,3001,443,80):
        def unavailable(port,*args):
            if port==failed: raise OSError()
            return reply(port,*args)
        with patch.dict(runtime.__globals__,{'request':unavailable}):
            assert runtime(os.environ,sha)['status']=='REVIEW'
    with patch.dict(runtime.__globals__,{'command':lambda *args:'inactive'}):
        assert runtime(os.environ,sha)['status']=='REVIEW'
`);
  for(const sha of ['bad','0'.repeat(40),'a'.repeat(39)]) {
    const result=run('python3',['-I','-B','frontend/vps-install/aws-readiness.py','--runtime',sha]);
    assert.notEqual(result.status,0);
    assert.equal(result.stdout,'');
  }
});

test('AWS cannot enter installation after failed preflight or dismissed confirmation, even in a shell condition',()=>{
  for (const stage of ['preflight','confirm']) {
    const out=run('bash',['-c',`
source frontend/vps-install/vps-installer.sh
check_root(){ :; }
check_directory(){ :; }
detect_os(){ :; }
check_fresh_radius(){ :; }
initialize_installer(){ echo preflight; [[ $BLOCK != preflight ]]; }
confirm_installation(){ echo confirm; return 1; }
# No actual installation, even if the guard regresses.
SCRIPT_DIR=/nonexistent
run_installation(){ echo forbidden; exit 2; }
if main; then exit 3; fi
exit 4
`],{APP_DIR:'/nonexistent',BLOCK:stage});
    assert.equal(out.status,1,out.stdout);
    assert.match(out.stdout,/preflight/);
    assert.equal(out.stdout.includes('confirm'),stage==='confirm');
    assert.doesNotMatch(out.stdout+out.stderr,/forbidden|nonexistent/);
  }
});
