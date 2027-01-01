// A loopback-only FreeRADIUS peer exercises the real radclient and the
// application's decoder. No RouterOS session or accounting closure is inferred.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { setTimeout: pause } = require('node:timers/promises');
const { sendDisconnectRequest, sendCoARequest } = require('../src/server/services/radius/coa.service.ts');

async function main() {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.V24_DISPOSABLE_DB, 'yes');
  assert.equal(process.env.LAB_SCENARIO, 'coa');
  const url=new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.pathname,'/phase_radsql');
  const peer = spawn('freeradius', ['-f','-l','stdout','-d',process.env.FR,'-D',process.env.LAB_DICTIONARY],
    {stdio:['ignore','pipe','pipe']});
  const observe=chunk=>{
    const out=String(chunk);
    if(/missing Message-Authenticator|without.*Message-Authenticator|require.*Message-Authenticator|invalid Message-Authenticator/i.test(out)) console.log('Peer signaled a Message-Authenticator diagnostic');
    if(/unknown client/i.test(out)) console.log('Peer signaled unknown client');
    if(/invalid Request Authenticator/i.test(out)) console.log('Peer signaled invalid authenticator');
  };
  peer.stdout.on('data',observe);
  peer.stderr.on('data',observe);
  const stopped = once(peer, 'exit');
  const options = {host:'127.0.0.1',port:'38353',secret:readFileSync(process.env.LAB_SECRET_FILE+'1','utf8').trim()};
  const request = id=>({acctSessionId:id,nasIpAddress:options.host,framedIpAddress:'192.0.2.17'});
  try {
    await pause(1000);
    assert.equal(peer.exitCode,null);
    await selectedSession(options);
    for(const [kind,send] of [
      ['Disconnect',s=>sendDisconnectRequest(s,options)],
      ['CoA',s=>sendCoARequest(s,{rateLimit:'2M/2M'},options)],
    ]) {
      for (const accepted of [true,false]) {
        const answer=await send(request(accepted?'fixture-accepted':'fixture-unknown'));
        assert.equal(answer.response,'Received '+kind+(accepted?'-ACK':'-NAK'));
        assert.equal(answer.success,accepted);
        if (!accepted) assert.equal(answer.rejected,true);
        console.log('PASS',accepted?'D24':'D25',answer.response,'real UDP loopback FreeRADIUS peer');
      }
    }
  } finally {
    if(peer.exitCode===null) peer.kill('SIGTERM');
    await stopped;
  }
  const timeout=await sendDisconnectRequest(request('fixture-accepted'),options);
  assert.equal(timeout.success,false);
  assert.equal(timeout.response,'No reply from NAS');
  assert.ok(!timeout.rejected);
  console.log('PASS D26 stopped peer, retry timeout distinct from NAK and ACK');
}
async function selectedSession(options){
  const {prisma:db}=require('../src/server/db/client.ts');
  const {disconnectSessions}=require('../src/server/services/radius/verified-disconnect.ts');
  const {randomUUID}=require('node:crypto');
  const routerId='coanas',voucherId='coafixture',username='lab-user';
  try {
    await db.router.create({data:{id:routerId,name:routerId,shortname:routerId,ipAddress:options.host,nasname:options.host,
      authMode:'radius',isActive:true,secret:options.secret,coaPort:Number(options.port)}});
    await db.hotspotProfile.create({data:{id:'coap',name:'Lab',sellingPrice:0,costPrice:0,speed:'1M/1M',
      validityValue:1,validityUnit:'DAYS',sharedUsers:2}});
    const target=await db.hotspotVoucher.create({data:{id:voucherId,code:username,profileId:'coap',routerId,batchCode:'coa'}});
    const add=(name,id,ip)=>db.radacct.create({data:{username:name,nasipaddress:options.host,
      acctsessionid:id,acctuniqueid:randomUUID().replaceAll('-',''),acctstarttime:new Date(),
      acctsessiontime:42,acctinputoctets:123n,acctoutputoctets:45n,calledstationid:'',callingstationid:'',
      acctterminatecause:'',framedipaddress:ip}});
    const chosen=await add(username,'fixture-accepted','192.0.2.17');
    const sibling=await add(username,'other-session','192.0.2.18');
    const sent=[],acked=new Set(),evidence={};
    const send=session=>{
      if(session.nasIpAddress!==options.host || Number(session.coaPort)!==Number(options.port)) throw Error('non-lab target');
      sent.push(session.acctSessionId);
      return sendDisconnectRequest(session);
    };
    const run=routerId=>disconnectSessions({voucherId,username,routerId,createdAt:target.createdAt},
      send,async()=>true,[chosen],acked,evidence);
    assert.equal(await run('different-nas'),0);
    const conflicting=await add('another-user','reassigned','192.0.2.17');
    assert.equal(await run(routerId),0);
    assert.equal(sent.length,0);
    await db.radacct.update({where:{radacctid:conflicting.radacctid},data:{acctstoptime:new Date()}});
    assert.equal(await run(routerId),1);
    assert.deepEqual(sent,['fixture-accepted']);
    assert.deepEqual([...acked],[chosen.radacctid]);
    assert.equal(evidence.transport,'ack');
    assert.equal(evidence.accounting,'open');
    assert.equal(evidence.retry,'check-accounting');
    const rows=await db.radacct.findMany({where:{username},orderBy:{radacctid:'asc'}});
    assert.deepEqual(rows,[chosen,sibling]);
    console.log('PASS D13 D14 D15 D28 D35 one selected session, wrong NAS and reused IP blocked, ACK left both accounting rows open and unchanged');
  }finally{await db.$disconnect();}
}
main().catch(e=>{console.error(e.name,e.code,e.stack?.split('\n').filter(l=>l.includes('coa-loopback.lab.cjs')).slice(0,2));process.exitCode=1;});
