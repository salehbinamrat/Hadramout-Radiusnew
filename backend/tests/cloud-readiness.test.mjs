import test from 'node:test';
import assert from 'node:assert/strict';
import {awsHostNeedsReview,publicHost,hostReadiness} from '../src/server/network/cloud-readiness.ts';

const unavailable = async () => ({certificateStatus:'unavailable',certificateDays:null});

test('cloud status does not bless local app addresses or echo the configured domain, credentials or network interfaces',async()=>{
  for(const v of ['http://radius.example.org','https://localhost','https://dell.lan','https://10.0.0.1','https://[::1]','https://a:b@panel.example.com','https://nas']) assert.equal(publicHost(v),null);
  const config={NEXTAUTH_URL:'https://panel.example.org',RADIUSPLUS_DEPLOYMENT_MODE:'aws'};
  for (const api of ['//old.internal','http://192.168.0.2','https://dell.local','/\\local']){
    const result=await hostReadiness({...config,NEXT_PUBLIC_API_URL:api},unavailable);
    assert.equal(result.publicWeb,true);
    assert.equal(result.publicApi,false);
    assert.doesNotMatch(JSON.stringify(result),/panel|dell|192\.168/);
  }
  assert.equal((await hostReadiness(config,unavailable)).publicApi,true);
});

test('AWS readiness reports binding and key presence without echoing credentials or hostnames',async()=>{
  const result=await hostReadiness({NEXTAUTH_URL:'https://panel.example.org', RADIUSPLUS_DEPLOYMENT_MODE:'aws',
    DATABASE_URL:'mysql://fixture:fake_password@127.0.0.1/db', SECRETS_ENCRYPTION_KEY:'fixture_private_key', VPS_IP:'10.1.1.1'},unavailable);
  assert.equal(result.radiusBound,false);
  assert.equal(result.localDatabase,true);
  assert.equal(result.vaultReady,true);
  assert.doesNotMatch(JSON.stringify(result),/127\.0|10\.1|fixture|fake_password|example\.org/);
});

test('AWS uses a verified gateway certificate and reports pending renewal, missing binding and failed TLS',async()=>{
  const status=await hostReadiness({RADIUSPLUS_DEPLOYMENT_MODE:'aws', NEXTAUTH_URL:'https://portal.example.org',
    SECRETS_ENCRYPTION_KEY:'test-key-presence-only'},async host=>{
      assert.equal(host,'portal.example.org');
      return {certificateStatus:'verified',certificateDays:21};
    });
  const healthy={...status,radiusBound:true};
  assert.equal(awsHostNeedsReview(healthy),false);
  for (const patch of [{certificateStatus:'file_only'}, {certificateStatus:'rejected'}, {certificateDays:20},
    {certificateDays:null}, {radiusBound:false}, {vaultReady:false}, {publicApi:false}])
    assert.equal(awsHostNeedsReview({...healthy,...patch}),true);
  assert.equal(awsHostNeedsReview({...status,mode:'hybrid'}),false);
  assert.doesNotMatch(JSON.stringify(status),/portal|test-key/);
});
