import test from 'node:test';
import assert from 'node:assert/strict';
import {publicHost,hostReadiness} from '../src/server/network/cloud-readiness.ts';

test('cloud status does not bless local app addresses or echo the configured domain, credentials or network interfaces',async()=>{
  for(const v of ['http://radius.example.org','https://localhost','https://dell.lan','https://10.0.0.1','https://[::1]','https://a:b@panel.example.com','https://nas']) assert.equal(publicHost(v),null);
  const config={NEXTAUTH_URL:'https://panel.example.org',RADIUSPLUS_DEPLOYMENT_MODE:'aws'};
  for (const api of ['//old.internal','http://192.168.0.2','https://dell.local','/\\local']){
    const result=await hostReadiness({...config,NEXT_PUBLIC_API_URL:api});
    assert.equal(result.publicWeb,true);
    assert.equal(result.publicApi,false);
    assert.doesNotMatch(JSON.stringify(result),/panel|dell|192\.168/);
  }
  assert.equal((await hostReadiness(config)).publicApi,true);
});

test('AWS readiness reports binding and key presence without echoing credentials or hostnames',async()=>{
  const result=await hostReadiness({NEXTAUTH_URL:'https://panel.example.org', RADIUSPLUS_DEPLOYMENT_MODE:'aws',
    DATABASE_URL:'mysql://fixture:fake_password@127.0.0.1/db', SECRETS_ENCRYPTION_KEY:'fixture_private_key', VPS_IP:'10.1.1.1'});
  assert.equal(result.radiusBound,false);
  assert.equal(result.localDatabase,true);
  assert.equal(result.vaultReady,true);
  assert.doesNotMatch(JSON.stringify(result),/127\.0|10\.1|fixture|fake_password|example\.org/);
});
