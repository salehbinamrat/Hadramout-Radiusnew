// No provider I/O. Exercise the previous app's signed session, SQL and actual route.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const url=new URL(process.env.DATABASE_URL);
assert.equal(process.env.TEST_DATABASE_URL,url.href);
assert.equal(url.host,'127.0.0.1:3306');
assert.equal(url.pathname,'/phase_retirement');
assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
process.env.JWT_SECRET=randomUUID();
process.env.REDIS_URL='redis://127.0.0.1:1';
const delivered=[];
for (const [path,exports] of [
  ['../src/server/services/firebase-config.service.ts',{readServiceAccount:()=>({signature:'test',account:{}})}],
  ['firebase-admin',{apps:[],credential:{cert:()=>({})},initializeApp:()=>({}),
    messaging:()=>({sendEachForMulticast:async ({tokens})=>{
      delivered.push(...tokens);
      return {responses:tokens.map(()=>({success:true}))};
    }})}],
]){
  const filename=require.resolve(path);
  require.cache[filename]={filename,id:filename,loaded:true,exports};
}
const {NextRequest}=require('next/server');
const {prisma:db}=require('../src/server/db/client.ts');
const auth=require('../src/app/api/collector/auth/login/route.ts');
const registration=require('../src/app/api/collector/push-token/route.ts');
const {sendFcmToCollector}=require('../src/server/services/fcm-push.service.ts');
test('T64 T68 R26 retire only the current phone and revalidate the collector just before send',async t=>{
  t.after(async()=>{
    await require('../src/server/middleware/rate-limit.ts').disconnectRateLimitStore();
    await db.$disconnect();
  });
  const id='legacy',password=randomUUID();
  await db.adminUser.create({data:{id,name:id,username:id,role:'COLLECTOR',
    password:await require('bcryptjs').hash(password,10)}});
  const root='https://lab.invalid/api/collector/';
  const login=await auth.POST(new NextRequest(root+'auth/login',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({username:id,password})}));
  assert.equal(login.status,200);
  const cookie=login.cookies.get('collector-token');
  assert.ok(cookie?.value);
  const req=(method,token)=>registration[method](new NextRequest(root+'push-token',{method,
    headers:{'content-type':'application/json',cookie:'collector-token='+cookie.value},body:JSON.stringify({token})}));
  const old='A'+randomUUID(),kept='B'+randomUUID();
  for(const token of [old,kept])assert.equal((await req('POST',token)).status,200);
  assert.equal((await req('DELETE','   ')).status,400);
  assert.equal((await (await req('DELETE',old.toLowerCase())).json()).removed,0);
  assert.equal(await db.collectorPushToken.count(),2);
  for (const removed of [1,0]) assert.equal((await (await req('DELETE',old)).json()).removed,removed);
  assert.equal(await db.collectorPushToken.count(),1);
  const payload={title:'lab',body:'test'};
  await sendFcmToCollector(id,payload);
  assert.ok(delivered.length===1 && delivered[0]===kept);
  assert.equal(await db.managementMembership.count({where:{userId:id}}),0);
  const find=db.collectorPushToken.findMany;
  let first=true;
  try{
    db.collectorPushToken.findMany=async input=>{
      const rows=await find(input);
      if(first){
        first=false;
        await db.adminUser.update({where:{id},data:{isActive:false}});
      }
      return rows;
    };
    await sendFcmToCollector(id,payload);
  }finally{db.collectorPushToken.findMany=find}
  assert.equal(first,false);
  assert.equal(delivered.length,1);
  assert.equal((await req('POST',old)).status,401);
  assert.equal((await db.adminUser.findUniqueOrThrow({where:{id}})).role,'COLLECTOR');
  console.log('PASS T64 T68 blank and case mismatch kept both phones, exact retirement replay 1/0, revoked recipient not dispatched');
});
