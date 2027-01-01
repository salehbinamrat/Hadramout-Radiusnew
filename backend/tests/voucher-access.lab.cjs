// Run on the same isolated, migrated fixture as voucher-pdf.lab.cjs. All NAS calls are simulated.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {PrismaClient} = require('@prisma/client');
const {randomUUID} = require('node:crypto');

test('Freeze, disconnect, retry and restore only the suspended balance', async t => {
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.host,'127.0.0.1:3306');
  assert.equal(url.pathname,'/phase2_print');
  assert.equal(process.env.DATABASE_URL,process.env.TEST_DATABASE_URL);
  const db = globalThis.prisma = new PrismaClient(require('../prisma/lab-driver.ts').labDriver());
  const {changeVoucherAccess} = require('../src/server/services/voucher-access.ts');
  const {activateVoucher} = require('../src/server/services/radius/voucher-activation.ts');
  const {deleteVoucherSelection} = require('../src/server/services/voucher-deletion.ts');
  const {preparePrintStock} = require('../src/server/services/voucher-print-stock.ts');
  const {listVouchers} = require('../src/server/services/hotspot.service.ts');
  const root='pa'+randomUUID().slice(0,8);
  const scope={userId:root,username:root,role:'ADMIN',isGlobal:true,isDenied:false,allowedRouterIds:null,allowedAreaId:null};
  const ip='192.0.2.37', user=root+'a', cold=root+'b', other=root+'c', foreign=root+'d';
  const capped=root+'e', multi=root+'f';
  const guard=root+'guard', timed=root+'time';
  const names=[user,cold,other,foreign,capped,multi,guard,timed];
  const when = Date.now(), deadline=new Date(when+3600000), firstLoginAt=new Date(when-7200000);
  const card=id=>db.hotspotVoucher.findUniqueOrThrow({where:{id}});
  const live=username=>db.radacct.count({where:{username,acctstoptime:null}});
  const {POST:authorize} = require('../src/app/api/radius/authorize/route.ts');
  const access=async username=>(await authorize(new Request('http://localhost/api/radius/authorize',{
    method:'POST',body:JSON.stringify({username,nasIp:ip}),
  }))).json();
  const request=(action,revision,id=user)=>({id,revision,action,reason:'اختبار'});
  let sent=[];
  const send=async args=>{sent.push(args.acctSessionId);return {success:args.acctSessionId==='s1'}};
  const act=(action,revision,id=user,transport=send)=>changeVoucherAccess(scope,request(action,revision,id),transport);
  const ageClaim=async acctsessionid=>{
    const row=await db.radacct.findFirstOrThrow({where:{username:user,acctsessionid}});
    await db.cronLock.update({where:{jobKey:'card_dc_'+row.radacctid},data:{expiresAt:new Date(0)}});
  };
  const stop=acctsessionid=>db.radacct.updateMany({where:{username:user,acctsessionid},data:{acctstoptime:new Date()}});
  let nextAddress=2;
  const session=(username,acctsessionid,nasipaddress=ip,framedipaddress='192.0.2.'+nextAddress++)=>db.radacct.create({data:{
    username,acctsessionid,acctuniqueid:root+acctsessionid,nasipaddress,acctstarttime:firstLoginAt,
    acctinputoctets:123n,acctoutputoctets:456n,acctsessiontime:300,calledstationid:'',callingstationid:'',
    acctterminatecause:'',framedipaddress,
  }});
  try {
    await db.router.create({data:{id:root,name:root,shortname:root,nasname:ip,ipAddress:ip,secret:'test-only',authMode:'radius',isActive:true}});
    await db.hotspotProfile.create({data:{id:root,name:root,costPrice:150,sellingPrice:200,speed:'1M/2M',validityUnit:'DAYS',validityValue:1}});
    for(const code of names) {
      await db.hotspotVoucher.create({data:{id:code,code,profileId:root,routerId:root,batchCode:root,
        createdAt:new Date(when-9000000),status:code===cold?'WAITING':'ACTIVE',firstLoginAt:code===cold?null:firstLoginAt,
        expiresAt:code===cold?null:deadline,voucherType:code===cold?'username_only':'same'}});
      await db.radcheck.create({data:{username:code,attribute:code===cold?'Auth-Type':'Cleartext-Password',value:code===cold?'Accept':code}});
    }
    const liveRow=await session(user,'s1');
    assert.ok(liveRow.receivedAt && Math.abs(+liveRow.receivedAt-Date.now()) < 60000);
    const delayed=await db.radacct.update({where:{radacctid:liveRow.radacctid},
      data:{acctupdatetime:new Date(when-31*86400000)}});
    assert.ok(delayed.receivedAt >= liveRow.receivedAt);
    const duplicate=await session(user,'s2',ip,liveRow.framedipaddress);
    // Prove the original ambiguous two-session fixture is held. Then test
    // partial ACK and retry with two individually addressable HotSpot peers.
    const {disconnectSessions}=require('../src/server/services/radius/verified-disconnect.ts');
    assert.equal(await disconnectSessions({username:user,voucherId:user,routerId:root,createdAt:new Date(0)},
      send,async()=>true,[liveRow,duplicate]),0);
    assert.equal(sent.length,0);
    await db.radacct.update({where:{radacctid:duplicate.radacctid},data:{framedipaddress:'192.0.2.'+nextAddress++}});
    await assert.rejects(changeVoucherAccess({...scope,isGlobal:false,allowedRouterIds:['outside']},request('pause',0),send),{code:'FORBIDDEN'});
    await assert.rejects(changeVoucherAccess(scope,{...request('pause',0),reason:''},send),{code:'VALIDATION'});
    assert.equal(sent.length,0);
    const paused=await act('pause',0);
    assert.equal((await access(user))['control:Auth-Type'],'Reject');
    assert.equal(paused.disconnectState,'pending');
    assert.equal(paused.remaining,2);
    assert.equal(paused.outstanding,1);
    assert.equal(await live(user),2);
    await stop('s1');
    await ageClaim('s2');
    assert.equal(await live(user),1);
    const initial=await card(user);
    assert.equal(initial.expiresAt,null);
    assert.equal(+initial.pauseDeadline,+deadline);
    assert.equal(await activateVoucher(db,user,new Date()),'changed');
    assert.equal((await listVouchers({operatorScope:scope,status:'PAUSED',batchCode:root})).total,1);
    await assert.rejects(act('resume',1),{code:'CONFLICT'});
    await assert.rejects(act('pause',0),{code:'CONFLICT'});
    assert.deepEqual(sent,['s1','s2']);
    let release;
    const gate=new Promise(r=>{release=r});
    let started;
    const start=new Promise(r=>{started=r});
    const retry=act('retry',1,user,async s=>{sent.push(s.acctSessionId);started();await gate;await stop('s2');return {success:true}});
    await start;
    await assert.rejects(act('resume',1),{code:'CONFLICT'});
    await assert.rejects(act('retry',1),{code:'CONFLICT'});
    release();
    const retried=await retry;
    assert.equal(retried.disconnectState,'confirmed');
    assert.deepEqual(sent,['s1','s2','s2']);
    const recorded = await db.radacct.findMany({where:{username:user}});
    assert.equal(+recorded.find(s=>s.acctsessionid==='s1').receivedAt,+delayed.receivedAt);
    assert.ok(recorded.every(s=>s.acctstoptime && s.acctsessiontime===300 && s.acctinputoctets===123n && s.acctoutputoctets===456n));
    // Shift both pause timestamps by two days. A frozen deadline in the past remains recoverable.
    const frozen=+deadline-initial.pausedAt.getTime();
    await db.hotspotVoucher.update({where:{id:user},data:{pausedAt:new Date(+initial.pausedAt-172800000),pauseDeadline:new Date(+deadline-172800000)}});
    const before=Date.now();
    const resumed=await Promise.allSettled([act('resume',1),act('resume',1)]);
    assert.equal(resumed.filter(x=>x.status==='fulfilled').length,1);
    const restored=await card(user);
    assert.ok(+restored.expiresAt>=before+frozen && +restored.expiresAt<=Date.now()+frozen);
    assert.equal(restored.pauseRevision,2);
    assert.equal(+restored.firstLoginAt,+firstLoginAt);
    assert.equal(restored.status,'ACTIVE');
    const granted=await access(user);
    assert.equal(granted['control:Cleartext-Password'],user);
    const seconds=Number(granted['reply:Session-Timeout']);
    assert.ok(seconds>0 && seconds<=Math.ceil(frozen/1000) && seconds>=Math.floor((+restored.expiresAt-Date.now())/1000)-1);
    assert.equal(await live(user),0);
    await assert.rejects(act('resume',1),{code:'CONFLICT'});
    assert.equal(await db.radcheck.count({where:{username:user,attribute:'Auth-Type'}}),0);
    assert.equal(await db.radcheck.count({where:{username:user,attribute:'Cleartext-Password'}}),1);
    assert.equal((await act('pause',0,cold)).disconnectState,'idle');
    await assert.rejects(deleteVoucherSelection(db,{id:cold}),{code:'PROTECTED'});
    await assert.rejects(preparePrintStock({codes:[cold]},scope,null),{code:'CONFLICT'});
    assert.equal((await access(cold))['control:Auth-Type'],'Reject');
    await act('resume',1,cold);
    assert.equal((await access(cold))['control:Auth-Type'],'Accept');
    assert.equal((await card(cold)).expiresAt,null);
    assert.equal((await card(cold)).firstLoginAt,null);
    assert.equal(await db.radcheck.count({where:{username:cold,attribute:'Auth-Type',value:'Accept'}}),1);
    const {transferStock}=require('../src/server/services/voucher-transfer.ts');
    const move=(id,preview,snapshot)=>transferStock([id],{profileId:root+'new'}, {}, root,preview,snapshot);
    await db.hotspotProfile.create({data:{id:root+'new',name:root+'new',costPrice:200,sellingPrice:250,resellerFee:50,speed:'3M/4M',validityUnit:'DAYS',validityValue:2}});
    await assert.rejects(move(user,true),{code:'CONFLICT'});
    await db.radusergroup.create({data:{username:cold,groupname:'hotspot-'+root+'-'+cold}});
    const quote=await move(cold,true);
    await db.hotspotProfile.update({where:{id:root+'new'},data:{sellingPrice:300,resellerFee:100,updatedAt:new Date(Date.now()+1000)}});
    await assert.rejects(move(cold,false,quote.snapshot),{code:'CONFLICT'});
    assert.equal((await card(cold)).profileId,root);
    await move(cold,false,(await move(cold,true)).snapshot);
    assert.equal((await card(cold)).snapshotSellingPrice,300);
    assert.equal(await db.radgroupreply.count({where:{groupname:'hotspot-'+root+'new-'+cold,value:'3M/4M'}}),1);
    await db.agent.create({data:{id:root,name:root,phone:root,routerId:root}});
    const assign=(preview,snapshot)=>transferStock([cold],{agentId:root},{},root,preview,snapshot);
    await db.agent.update({where:{id:root},data:{accrualPoint:'ASSIGNMENT',balance:199}});
    await assert.rejects(assign(true),{code:'CONFLICT'});
    await db.agent.update({where:{id:root},data:{balance:250}});
    const offer=await assign(true);
    assert.equal(offer.charge,200);
    await db.hotspotProfile.update({where:{id:root+'new'},data:{agentAccess:false}});
    await assert.rejects(assign(false,offer.snapshot),{code:'CONFLICT'});
    await assert.rejects(assign(true),{code:'CONFLICT'});
    assert.equal((await card(cold)).agentId,null);
    await db.hotspotProfile.update({where:{id:root+'new'},data:{agentAccess:true}});
    await assign(false,(await assign(true)).snapshot);
    assert.equal((await db.agent.findUniqueOrThrow({where:{id:root}})).balance,50);
    assert.equal((await db.agentSale.findUniqueOrThrow({where:{id:'sale_'+cold}})).amount,100);
    await assert.rejects(assign(false,offer.snapshot),{code:'CONFLICT'});
    assert.equal((await db.agent.findUniqueOrThrow({where:{id:root}})).balance,50);
    const history=await db.activityLog.findMany({where:{userId:root,action:'VOUCHER_STOCK_TRANSFER'}});
    assert.equal(history.length,2);
    const change=history.map(row=>JSON.parse(row.metadata)).find(entry=>entry.to.agentId===root);
    assert.equal(change.from.agentId,null);
    assert.equal(change.voucherId,cold);
    assert.equal(change.to.routerId,root);
    const {requestVoucherAccess}=require('../src/server/services/agent-access-request.ts');
    const ask=(action,id=cold,revision=2)=>requestVoucherAccess(root,id,action,revision);
    await assert.rejects(ask('pause',other,0),{code:'CONFLICT'});
    const pending=await ask('pause');
    assert.deepEqual(await ask('pause'),pending);
    assert.equal(pending.status,'PENDING');
    assert.equal((await card(cold)).pausedAt,null);
    const decide=(action,revision,requestId,reject=false)=>changeVoucherAccess(scope,{
      ...request(action,revision,cold),requestId,reject,
    },send);
    await assert.rejects(decide('stop',2,pending.id),{code:'CONFLICT'});
    await db.agent.update({where:{id:root},data:{isActive:false}});
    await assert.rejects(decide('pause',2,pending.id),{code:'CONFLICT'});
    await db.agent.update({where:{id:root},data:{isActive:true}});
    await decide('pause',2,pending.id);
    assert.equal((await access(cold))['control:Auth-Type'],'Reject');
    await assert.rejects(decide('pause',2,pending.id),{code:'CONFLICT'});
    const priorResumes=await db.activityLog.count({where:{userId:root,action:'VOUCHER_RESUME'}});
    assert.equal(priorResumes,2);
    const resume=await ask('resume',cold,3);
    await decide('resume',3,resume.id);
    assert.equal((await access(cold))['control:Auth-Type'],'Accept');
    assert.equal(await db.activityLog.count({where:{userId:root,action:'VOUCHER_RESUME'}}),priorResumes+1);
    const hold=await ask('stop',cold,4);
    await decide('stop',4,hold.id,true);
    assert.equal((await ask('stop',cold,4)).status,'REJECTED');
    assert.equal((await card(cold)).pausedAt,null);
    await act('stop',0,other);
    assert.equal(+(await card(other)).expiresAt,+deadline);
    await act('resume',1,other);
    assert.equal(+(await card(other)).expiresAt,+deadline);
    await db.radcheck.create({data:{username:other,attribute:'Auth-Type',value:'Reject'}});
    await assert.rejects(act('pause',2,other),{code:'CONFLICT'});
    await session(foreign,'s3','192.0.2.99');
    assert.equal((await act('pause',0,foreign)).remaining,1);
    assert.deepEqual(sent,['s1','s2','s2']);
    const {disconnectExpiredVoucherSessions}=require('../src/server/services/voucher-access.ts');
    await db.hotspotVoucher.update({where:{id:user},data:{expiresAt:new Date(Date.now()-5000)}});
    await session(user,'s4');
    const attempts=[];
    const expired=ok=>disconnectExpiredVoucherSessions(async row=>{
      attempts.push(row.acctSessionId);
      return {success:ok};
    });
    assert.equal((await expired(false)).disconnected,0);
    assert.equal(await live(user),1);
    assert.equal((await card(user)).status,'EXPIRED');
    assert.equal((await expired(true)).disconnected,0);
    await ageClaim('s4');
    assert.equal((await expired(true)).disconnected,1);
    assert.equal(await live(user),1);
    await stop('s4');
    assert.equal(await live(foreign),1);
    assert.deepEqual(attempts,['s4','s4']);
    assert.equal(await db.activityLog.count({where:{userId:root,action:'VOUCHER_RESUME'}}),4);
    assert.equal(await db.activityLog.count({where:{userId:root,action:'ACCESS_APPROVED'}}),2);
    assert.equal(await db.activityLog.count({where:{userId:root,action:'ACCESS_REJECTED'}}),1);
    await t.test('receipt totals never report open rows as measured disconnects', async () => {
      assert.equal(paused.confirmed,0,'one ACK and one rejection with both sessions still open');
      assert.equal(paused.acknowledged,1);
      assert.equal(retried.confirmed,1);
      assert.equal(retried.acknowledged,1);
      const logs=await db.activityLog.findMany({where:{userId:root,action:'VOUCHER_DISCONNECT'}});
      const audit=logs.map(row=>JSON.parse(row.metadata)).find(row=>row.voucherId===user&&row.remaining===2);
      assert.equal(audit.confirmed,0);
      assert.equal(audit.acknowledged,1);
    });
    await t.test('cleanup during transport cannot turn an ACK into a verified Stop',async()=>{
      const row=await session(guard,'guarded');
      const result=await act('pause',0,guard,async()=>{
        await db.radacct.update({where:{radacctid:row.radacctid},data:{
          acctstoptime:new Date(),acctterminatecause:'Stale-Session-Cleanup'}});
        return {success:true};
      });
      assert.notEqual(result.disconnectState,'confirmed');
      assert.equal(result.confirmed,0);
      assert.equal(result.acknowledged,1);
      assert.equal(result.remaining,0);
      assert.equal((await card(guard)).disconnectState,result.disconnectState);
      assert.equal((await access(guard))['control:Auth-Type'],'Reject');
    });
    await t.test('two hours on hold restore exactly 90 minutes once, leaving the usage counters intact',async context=>{
      const row=await session(timed,'timed');
      await db.radacct.update({where:{radacctid:row.radacctid},data:{acctstoptime:new Date(),acctterminatecause:'User-Request'}});
      const before=await db.radacct.findUniqueOrThrow({where:{radacctid:row.radacctid}});
      const clock=Date.now();
      const seconds=90*60;
      await db.hotspotVoucher.update({where:{id:timed},data:{expiresAt:new Date(clock+seconds*1000)}});
      context.mock.timers.enable({apis:['Date'],now:clock});
      await act('pause',0,timed);
      assert.equal((await access(timed))['control:Auth-Type'],'Reject');
      context.mock.timers.tick(2*3600*1000);
      await act('resume',1,timed);
      assert.equal(+(await card(timed)).expiresAt-Date.now(),seconds*1000);
      await assert.rejects(act('resume',1,timed),{code:'CONFLICT'});
      assert.equal(+(await card(timed)).expiresAt-Date.now(),seconds*1000);
      assert.equal(Number((await access(timed))['reply:Session-Timeout']),seconds);
      assert.deepEqual(await db.radacct.findUniqueOrThrow({where:{radacctid:row.radacctid}}),before);
      assert.equal(await db.activityLog.count({where:{userId:root,action:'VOUCHER_RESUME',metadata:{contains:timed}}}),1);
    });
    await t.test('a delayed accounting Stop must belong to this pause and its NAS', async () => {
      const { POST:accounting } = require('../src/app/api/radius/accounting/route.ts');
      const event=async (uniqueSessionId,nasIp=ip,username=foreign) => {
        const res=await accounting(new Request('http://localhost/api/radius/accounting',{
          method:'POST',body:JSON.stringify({traceVersion:'1',username,nasIp,statusType:'Stop',uniqueSessionId}),
        }));
        assert.equal(res.status,204);
        return (await card(foreign)).disconnectState;
      };
      // Fixed fractional precision exercises both millisecond and RADIUS second timestamps.
      const pausedAt=new Date(Math.floor(when/1000)*1000+500);
      await db.hotspotVoucher.update({where:{id:foreign},data:{pausedAt}});
      const stopped=new Date(Math.floor(+pausedAt/1000)*1000);
      // Each closed row is immutable. Seed independent sessions for each case.
      const close=async (acctsessionid,nasipaddress=ip,acctterminatecause='User-Request',acctstoptime=stopped,acctupdatetime=null) => {
        const row=await session(foreign,acctsessionid,nasipaddress);
        const acctuniqueid=randomUUID().replaceAll('-','');
        await db.radacct.update({where:{radacctid:row.radacctid},data:{acctuniqueid,acctstoptime,acctterminatecause,acctupdatetime}});
        return acctuniqueid;
      };
      await db.radacct.updateMany({where:{username:foreign,acctsessionid:'s3'},data:{acctstoptime:new Date(+pausedAt-60000)}});
      const stale=await close('old',ip,'User-Request',new Date(+pausedAt-60000));
      assert.equal(await event(stale),'pending','old Stop must not confirm a later pause');
      const before=await close('before',ip,'User-Request',new Date(+pausedAt-1));
      assert.equal(await event(before),'pending','fractional SQL time before pause');
      const peer='192.0.2.99';
      const untrusted=await close('other-nas',peer);
      assert.equal(await event(untrusted,peer),'pending','unknown NAS');
      assert.equal(await event(untrusted),'pending','wrong source for SQL session');
      assert.equal(await event(await close('reboot',ip,'NAS-Reboot')),'pending','a NAS reboot is not a measured disconnect');
      assert.equal(await event(await close('cleanup',ip,'NAS-Reboot-Cleanup')),'pending','a local cleanup is not NAS evidence');
      assert.equal(await event(await close('future',ip,'User-Request',new Date(when+3600000))),'pending',
        'a future timestamp cannot prove the last session ended');
      // Supply malformed historical timestamps at closure. Later packets must
      // not be able to rewrite them, even to turn invalid evidence into valid.
      const older=await close('stop-early',ip,'User-Request',stopped,new Date(+stopped+1));
      assert.equal(await event(older),'pending','a later interim contradicts this Stop');
      const impossible=await close('update-before-start',ip,'User-Request',stopped,new Date(+firstLoginAt-1));
      assert.equal(await event(impossible),'pending','an interim before Start cannot prove a session ended');
      const current=await close('current',ip,'User-Request',stopped,stopped);
      assert.equal(await event(current,ip,foreign.toUpperCase()),'pending','case mismatch');
      await session(foreign,'s4-more');
      assert.equal(await event(current),'pending','second live row');
      await db.radacct.updateMany({where:{username:foreign,acctsessionid:'s4-more'},data:{acctstoptime:stopped}});
      await db.router.create({data:{id:root+'peer',name:root+'peer',shortname:root+'peer',
        nasname:peer,ipAddress:ip,secret:'test-only',authMode:'radius',isActive:true}});
      assert.equal(await event(current),'pending','ambiguous NAS address');
      await db.router.update({where:{id:root+'peer'},data:{ipAddress:peer}});
      assert.equal(await event(untrusted,peer),'pending','ungranted secondary NAS');
      assert.equal(await event(current),'confirmed','valid Stop with second-resolution time');
      assert.equal(await event(current),'confirmed','idempotent duplicate');
      assert.equal((await card(foreign)).pauseRevision,1);
      await db.hotspotVoucher.update({where:{id:foreign},data:{disconnectState:'awaiting_stop'}});
      await db.voucherRadiusGrant.create({data:{voucherId:foreign,routerId:root+'peer',ownerId:root}});
      assert.equal(await event(untrusted,peer),'confirmed','explicitly granted secondary NAS');
    });
    await t.test('a late worker cannot overwrite the new disconnect result on either NAS', async () => {
      const { disconnectSessions }=require('../src/server/services/radius/verified-disconnect.ts');
      const target={voucherId:multi,username:multi,routerId:root,createdAt:(await card(multi)).createdAt};
      const peer='192.0.2.71';
      await db.router.create({data:{id:root+'dc',name:root+'dc',shortname:root+'dc',
        nasname:peer,ipAddress:peer,secret:'test-only',authMode:'radius',isActive:true,coaPort:1700}});
      await db.voucherRadiusGrant.create({data:{voucherId:multi,routerId:root+'dc',ownerId:root}});
      const results=[];
      for(const [host,routerId,retryAck] of [[ip,root,true],[peer,root+'dc',false]]) {
        const sessionId='shared-dc';
        const created=await session(multi,routerId===root?'origin-dc':'peer-dc',host);
        const row=await db.radacct.update({where:{radacctid:created.radacctid},data:{acctsessionid:sessionId}});
        const id=randomUUID().replaceAll('-','');
        await db.radiusAttempt.create({data:{id,routerId,sourceIp:host,voucherId:multi,sessionKey:row.acctuniqueid,
          outcome:'ACCEPT',createdAt:firstLoginAt}});
        const calls=[];
        const run=handler=>disconnectSessions(target,async packet=>{
          calls.push([packet.nasIpAddress,packet.coaPort,packet.acctSessionId]);
          return handler();
        },async()=>true,[row]);
        let retry;
        const stale=await run(async()=>{
          // Another worker reclaims the lease while this response is in flight.
          await db.cronLock.update({where:{jobKey:'card_dc_'+row.radacctid},data:{expiresAt:new Date(0)}});
          retry=await run(async()=>({success:retryAck}));
          return {success:!retryAck};
        });
        const expected=[host,routerId===root?3799:1700,sessionId];
        assert.deepEqual(calls,[expected,expected]);
        assert.equal(retry,Number(retryAck));
        results.push({id,stale,retryAck});
      }
      assert.equal(await live(multi),2,'neither transport outcome closes an accounting row');
      for(const {id,stale,retryAck} of results) {
        const receipt=await db.radiusAttempt.findUniqueOrThrow({where:{id}});
        assert.equal(receipt.disconnectAck,retryAck,'only the active lease can store the result');
        assert.equal(stale,0,'an obsolete response cannot confirm the new request');
      }
      await db.radacct.updateMany({where:{username:multi,acctsessionid:'shared-dc'},data:{acctstoptime:new Date()}});
    });
    await t.test('revalidate the NAS, grant and session after the asynchronous ownership check', async () => {
      const {disconnectSessions}=require('../src/server/services/radius/verified-disconnect.ts');
      const target={voucherId:multi,username:multi,routerId:root,createdAt:(await card(multi)).createdAt};
      const peer='192.0.2.72', routerId=root+'rev';
      await db.router.create({data:{id:routerId,name:routerId,shortname:routerId,
        nasname:peer,ipAddress:peer,secret:'test-only',authMode:'radius',isActive:true}});
      await db.voucherRadiusGrant.create({data:{voucherId:multi,routerId,ownerId:root}});
      const row=await session(multi,'revoked-dc',peer);
      const where={radacctid:row.radacctid};
      let calls=0, checks=0;
      const run=change=>disconnectSessions(target,async()=>{calls++;return {success:true};},
        async()=>{checks++;await change();return true;},[row]);
      assert.equal(await run(()=>db.radacct.update({where,data:{framedipaddress:'192.0.2.54'}})),0);
      await db.radacct.update({where,data:{framedipaddress:row.framedipaddress}});
      assert.equal(await run(()=>db.router.update({where:{id:routerId},data:{isActive:false}})),0);
      await db.router.update({where:{id:routerId},data:{isActive:true}});
      assert.equal(await run(()=>db.voucherRadiusGrant.deleteMany({where:{voucherId:multi,routerId}})),0);
      assert.equal(checks,3);
      assert.equal(calls,0);
      assert.equal(await db.cronLock.count({where:{jobKey:'card_dc_'+row.radacctid}}),0);
      await db.radacct.update({where,data:{acctstoptime:new Date()}});
    });
    await t.test('a PPPoE ACK cannot close a reassigned session or overwrite a measured Stop', async () => {
      const {disconnectSessions}=require('../src/server/services/radius/verified-disconnect.ts');
      const username=root+'ppp';
      names.push(username);
      const target={username,routerId:root,createdAt:new Date(0)};
      const row=await session(username,'ppp-dc');
      const where={radacctid:row.radacctid};
      const read=()=>db.radacct.findUniqueOrThrow({where});
      const run=async data=>disconnectSessions(target,async()=>{
        await db.radacct.update({where,data});
        return {success:true};
      },async()=>true,[await read()]);
      const receipts=new Set();
      assert.equal(await disconnectSessions(target,async()=>({success:true}),async()=>true,[row],receipts),0);
      assert.ok(receipts.has(row.radacctid));
      assert.equal((await read()).acctstoptime,null);
      assert.equal(await run({framedipaddress:'192.0.2.55'}),0);
      assert.equal((await read()).framedipaddress,'192.0.2.55');
      assert.equal((await read()).acctstoptime,null);
      assert.equal(await run({acctstoptime:new Date(),acctterminatecause:'User-Request'}),0);
      assert.equal((await read()).acctterminatecause,'User-Request');
      const next=await session(username,'ppp-next');
      const key={radacctid:next.radacctid};
      assert.equal(await disconnectSessions(target,async()=>{
        await db.radacct.update({where:key,data:{acctstoptime:new Date(),acctterminatecause:'Admin-Reset',acctinputoctets:180n}});
        return {success:true};
      },async()=>true,[next]),1);
      assert.equal((await db.radacct.findUniqueOrThrow({where:key})).acctinputoctets,180n);
    });
    await t.test('a cutoff set before first login is absolute, including on a legacy pause', async () => {
      await db.hotspotVoucher.update({where:{id:capped},data:{firstLoginAt:null,status:'WAITING'}});
      assert.equal((await act('pause',0,capped)).disconnectState,'idle');
      assert.equal(+(await card(capped)).expiresAt,+deadline);
      await db.hotspotVoucher.update({where:{id:capped},data:{
        expiresAt:null,pausedAt:new Date(when-7200000),pauseDeadline:deadline,
      }});
      const {readVoucherBalance}=require('../src/server/services/radius/voucher-balance.ts');
      const {mapVoucherListRow}=require('../src/lib/voucher-list-row.ts');
      const balance=await readVoucherBalance(db,scope,capped);
      assert.equal(balance.frozenSeconds,null);
      assert.equal(balance.expiresAt,deadline.toISOString());
      const list=mapVoucherListRow(await card(capped));
      assert.equal(list.frozenMs,null);
      assert.equal(+list.expiresAt,+deadline);
      await act('resume',1,capped);
      assert.equal(+(await card(capped)).expiresAt,+deadline);
      await assert.rejects(act('resume',1,capped),{code:'CONFLICT'});
      await act('pause',2,capped);
      await db.hotspotVoucher.update({where:{id:capped},data:{
        expiresAt:null,pausedAt:new Date(when-7200000),pauseDeadline:new Date(when-1000),
      }});
      await assert.rejects(act('resume',3,capped),{code:'CONFLICT'});
      assert.equal((await card(capped)).pauseRevision,3);
      assert.equal((await access(capped))['control:Auth-Type'],'Reject');
    });
    await t.test('late Start, Interim and duplicate Stop preserve the original timeline and cleanup cause', async () => {
      const {radacctid}=await session(foreign,'closed-clock');
      const where={radacctid};
      const read=()=>db.radacct.findUniqueOrThrow({where});
      const interim=new Date(when-9000), ended=new Date(when-4000), later=new Date(when+2000);
      await db.radacct.update({where,data:{acctupdatetime:interim,acctinterval:10,acctinputoctets:500n}});
      await db.radacct.update({where,data:{acctstoptime:ended,acctterminatecause:'Stale-Session-Cleanup'}});
      const snapshot=await read();
      assert.equal(+snapshot.acctupdatetime,+interim);
      assert.equal(+snapshot.acctstoptime,+ended);
      await db.radacct.update({where,data:{acctupdatetime:later,acctinterval:11,acctinputoctets:200n}});
      await db.radacct.update({where,data:{acctstarttime:later,acctupdatetime:later}});
      await db.radacct.update({where,data:{acctstoptime:later,acctterminatecause:'User-Request'}});
      assert.deepEqual(await read(),snapshot);
    });
    await t.test('Class binds only a matching NAS, exact voucher and measured Stop', async () => {
      const {linkAccounting}=require('../src/server/services/radius/attempts.ts');
      const id=randomUUID().replaceAll('-','');
      const event={username:foreign,nasIp:ip,tag:'4852'+id,statusType:'Stop'};
      const read=async()=> (await db.$queryRaw`SELECT session_key,stopped_at FROM radius_attempts WHERE id=${id}`)[0];
      const closed=async(name,acctterminatecause,acctstarttime=new Date(Date.now()-3000),acctupdatetime=null)=>{
        const {radacctid}=await session(foreign,name);
        const acctuniqueid=randomUUID().replaceAll('-','');
        await db.radacct.update({where:{radacctid},data:{acctuniqueid,acctstarttime,acctstoptime:new Date(),acctterminatecause,acctupdatetime}});
        return acctuniqueid;
      };
      await db.$executeRaw`INSERT INTO radius_attempts (id,router_id,source_ip,voucher_id,outcome,created_at)
        VALUES (${id},${root},${ip},${foreign},'ACCEPT',UTC_TIMESTAMP(3)-INTERVAL 10 SECOND)`;
      await linkAccounting(db,{...event,uniqueSessionId:await closed('previous','User-Request',firstLoginAt)});
      assert.equal((await read()).session_key,null,'session predates the authentication');
      const key=await closed('measured','User-Request');
      const packet={...event,uniqueSessionId:key};
      for(const change of [{username:foreign.toUpperCase()},{nasIp:'192.0.2.99'}]){
        await linkAccounting(db,{...packet,...change});
        assert.equal((await read()).session_key,null);
      }
      await linkAccounting(db,packet);
      const saved=await read();
      assert.equal(saved.session_key,key);
      assert.ok(saved.stopped_at);
      await linkAccounting(db,packet);
      assert.deepEqual(await read(),saved);
      const cleanupId=randomUUID().replaceAll('-','');
      await db.$executeRaw`INSERT INTO radius_attempts (id,router_id,source_ip,voucher_id,outcome,created_at)
        VALUES (${cleanupId},${root},${ip},${foreign},'ACCEPT',UTC_TIMESTAMP(3)-INTERVAL 10 SECOND)`;
      const uniqueSessionId=await closed('administrative','Stale-Session-Cleanup');
      await linkAccounting(db,{...event,tag:'4852'+cleanupId,uniqueSessionId});
      const [cleanup]=await db.$queryRaw`SELECT session_key,stopped_at FROM radius_attempts WHERE id=${cleanupId}`;
      assert.equal(cleanup.session_key,uniqueSessionId);
      assert.equal(cleanup.stopped_at,null);
      const invalidId=randomUUID().replaceAll('-','');
      await db.$executeRaw`INSERT INTO radius_attempts (id,router_id,source_ip,voucher_id,outcome,created_at)
        VALUES (${invalidId},${root},${ip},${foreign},'ACCEPT',UTC_TIMESTAMP(3)-INTERVAL 10 SECOND)`;
      const invalidKey=await closed('bad-interim','User-Request',new Date(Date.now()-3000),new Date(Date.now()-6000));
      await linkAccounting(db,{...event,tag:'4852'+invalidId,uniqueSessionId:invalidKey});
      const [invalid]=await db.$queryRaw`SELECT session_key,stopped_at FROM radius_attempts WHERE id=${invalidId}`;
      assert.equal(invalid.session_key,invalidKey);
      assert.equal(invalid.stopped_at,null,'do not certify a session with an interim before Start');
    });
    console.log('PASS scoped reject, two sessions, partial ACK, pending retry, stale/concurrent resume, freeze, unused credential, independent ban, foreign NAS.');
  } finally {
    await db.$executeRaw`DELETE FROM radius_attempts WHERE router_id IN (${root},${root+'dc'})`;
    const rows=await db.radacct.findMany({where:{username:{in:names}},select:{radacctid:true}});
    await db.cronLock.deleteMany({where:{jobKey:{in:rows.map(s=>'card_dc_'+s.radacctid)}}});
    for(const model of ['radacct','radcheck']) await db[model].deleteMany({where:{username:{in:names}}});
    await db.radusergroup.deleteMany({where:{username:cold}});
    await db.radgroupreply.deleteMany({where:{groupname:'hotspot-'+root+'new-'+cold}});
    await db.hotspotVoucher.deleteMany({where:{id:{in:names}}});
    await db.hotspotProfile.deleteMany({where:{id:{in:[root,root+'new']}}});
    await db.agentSale.deleteMany({where:{agentId:root}});
    await db.agent.deleteMany({where:{id:root}});
    await db.router.deleteMany({where:{id:{in:[root,root+'peer',root+'dc',root+'rev']}}});
    await db.activityLog.deleteMany({where:{userId:root}});
    await db.$disconnect();
  }
});
