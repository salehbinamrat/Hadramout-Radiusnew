import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const ts=require('typescript');
const fingerprint=s=>createHash('sha256').update(s).digest('hex');
function load(path,dependencies){
  const js=ts.transpileModule(readFileSync(new URL('../src/server/'+path+'.ts',import.meta.url),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  const exports={};
  new Function('exports','require','process',js)(exports,k=>dependencies[k]??require(k),{
    env:{TENANT_STORE_ORGANIZATION_ID:'org',TENANT_STORE_ENABLED:'true',TENANT_PLANS_ENABLED:'true'},
  });
  return exports;
}

function fixture(){
  const assignedAt=new Date('2025-02-01T00:00:00Z');
  const site={id:'a',networkId:'n',ownerId:'org',name:'r1',network:'w1',linked:true};
  const order={id:'order1',orderNumber:'EVC-20250101-0001',profileId:'plan-1',quantity:1,totalAmount:500,snapshotSellingPrice:500};
  const membership={assignedAt,networkId:'n',network:{organizationId:'org'}};
  const edition={profileId:'plan-1',status:'PUBLISHED',designId:'design',title:'plan',edition:1,
    resource:{proof:assignedAt.toISOString()},profile:{id:'plan-1',sellingPrice:500,resellerFee:0,createdAt:assignedAt},
    destinations:[{routerId:'a',networkId:'n',assignedAt,router:{membership}}]};
  const db={managementEvent:{create:({data})=>db.proof=structuredClone(data),findUnique:()=>db.proof},planEdition:{findMany:()=>[edition]}};
  const scope=load('services/voucher-scope',{'@/server/auth/tenant-scope':{},'./radius/access-policy':{
    subscriberRouterEvidence:async()=>new Map([['a',{addresses:['local']}]]),
  }});
  db.router={findMany:()=>[{...site,nasname:'local',membership:{network:{name:site.network,id:site.networkId,ownerId:site.ownerId}}}]};
  db.adminUser={findMany:()=>[{id:'org',name:'Owner'}]};
  db.sessionObservation={findMany:()=>[{routerId:'a',kind:'acct-insert',readAt:assignedAt}]};
  const {storeReceipt}=load('owners/store-editions',{
    '../services/voucher-scope':scope,'./authority':{fingerprint},
    './edition-terms':{editionTerms:()=>new Map([['plan-1',{store:true,mode:'same'}]])},
    './plan-access':load('owners/plan-access',{'./authority':{}}),
  });
  return {db,site,order,edition,read:phase=>storeReceipt(db,order,phase)};
}

test('store receipt freezes labels and revalidates the original right at each handoff',async()=>{
  const {db,site,order,edition,read}=fixture();
  assert.equal(await read('payment'),null);
  const original=await read('create');
  assert.ok(original);
  for(const changes of [{name:'renamed'},{network:'renamed network'}]){
    Object.assign(site,changes);
    for(const phase of ['payment','settlement','delivery']){
      const result=await read(phase);
      assert.ok(result,phase);
      assert.deepEqual(result.scope,original.scope);
      assert.deepEqual(result.offer.view.destinations,['r1']);
    }
  }
  const proof=structuredClone(db.proof);
  for(const changes of [{actorId:'other'},{organizationId:'other'},{action:'OTHER'},
      ...[{currency:'USD'},{version:3},{scope:'wrong'},{routers:['b']},{digest:'wrong'}].map(fields=>({evidence:{...proof.evidence,...fields}}))]){
    db.proof={...proof,...changes};
    assert.equal(await read('settlement'),null);
  }
  db.proof=proof;
  for(const [target,key,value] of [[order,'quantity',2],[order,'orderNumber','other'],[edition,'designId','other'],
    [edition,'edition',2],[edition.profile,'speed','2M'],[edition.destinations[0].router.membership,'networkId','other']]){
    const previous=target[key];target[key]=value;
    assert.equal(await read('delivery'),null);
    target[key]=previous;
  }
  const d=edition.destinations[0];
  d.router.membership.assignedAt=d.assignedAt=new Date();
  assert.equal(await read('settlement'),null);
});

test('v1 requires the original event and immutable assignment, without guessing lost historical names',async()=>{
  const {db,site,read}=fixture();
  const {scope}=await read('create');
  const digest=fingerprint(JSON.stringify(['order1','EVC-20250101-0001','plan-1',1,500,1,'design','same',scope.digest]));
  db.proof.createdAt=new Date('2025-03-01');
  db.proof.evidence={digest,scope:scope.digest,profileId:'plan-1',edition:1,designId:'design',routers:['a']};
  assert.ok(await read('payment'));
  site.name='renamed'; site.network='changed';
  assert.ok(await read('settlement'));
  assert.deepEqual((await read('delivery')).offer.view.destinations,[]);
  db.proof.evidence.routers=['b'];
  assert.equal(await read('payment'),null);
  db.proof.evidence.routers=['a'];
  db.proof.evidence.scope='a'.repeat(64);
  assert.equal(await read('delivery'),null);
});

test('payment webhook marks store review privately and permits retry after a rejected settlement',async()=>{
  const crypto=require('node:crypto');
  const key=crypto.randomUUID();
  const logs=[];
  const rows=new Map();
  const errors=['STORE_RECONCILIATION_REQUIRED','sensitive diagnostic','AMOUNT_MISMATCH'];
  let claims=0;
  const {POST}=load('../app/api/payment/webhook/route',{
    crypto:{default:crypto},
    '@/server/logger':{logError:msg=>logs.push(msg)},
    '@/server/finance/payment-amount':load('finance/payment-amount',{}),
    '@/server/db/client':{prisma:{
      paymentGateway:{findUnique:()=>({isActive:true,xenditWebhookToken:key})},
      webhookLog:{
        findFirst:({where})=>[...rows.values()].find(v=>v.success===where.success&&v.transactionId===where.transactionId),
        create:({data})=>{rows.set(data.id,data);return {id:data.id}},
        update:({where,data})=>Object.assign(rows.get(where.id),data),
      },
    }},
    '@/server/services/monitoring.service':{logPaymentDuplicateCallback:()=>{}},
    '@/server/services/payment/order-settlement.service':{settleOrder:()=>{
      const message=errors[claims++];
      if(message)throw Error(message);
    }},
  });
  const notify=(token=key)=>POST(new Request('https://store.invalid/api/payment/webhook',{
    method:'POST',headers:{'content-type':'application/json','x-callback-token':token},
    body:JSON.stringify({id:'attempt',external_id:'EVC-20270102-0001',amount:1000,status:'PAID'}),
  }));
  assert.equal((await notify('invalid')).status,401);
  assert.equal(rows.size,0);
  assert.equal(claims,0);
  const review=await notify();
  assert.equal(review.status,500);
  assert.deepEqual(await review.json(),{error:'Webhook processing failed'});
  assert.equal((await notify()).status,500);
  assert.equal((await notify()).status,400);
  assert.equal((await notify()).status,200);
  assert.match((await (await notify()).json()).message,/Duplicate/);
  assert.equal(claims,4);
  assert.deepEqual([...rows.values()].map(v=>[v.success,v.errorMessage]),[
    [false,'STORE_RECONCILIATION_REQUIRED'],[false,'Settlement not confirmed'],
    [false,'Settlement not confirmed'],[true,undefined],
  ]);
  const audit=JSON.stringify([logs,[...rows.values()]]);
  assert.equal(audit.includes(key),false);
  assert.equal(audit.includes('sensitive diagnostic'),false);
});
