// Disposable loopback lab. The browser and app-channel requests hit the real
// Next handlers. No credential is printed and the generated CA is local only.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { once } = require('node:events');
const env = process.env;
const dbUrl = new URL(env.DATABASE_URL);
const home = fs.realpathSync(env.MANAGER_LAB_HOME);
assert.equal(env.V24_DISPOSABLE_DB, 'yes');
assert.equal(env.RADIUSPLUS_LAB_MARIADB, '1');
assert.equal(env.NETWORK_MANAGER_ENABLED, 'true');
assert.equal(env.LAB_SCENARIO, 'manager-activation');
assert.equal(dbUrl.host, '127.0.0.1:33953');
assert.equal(dbUrl.pathname, '/phase_radsql');
assert.ok(!dbUrl.search && !dbUrl.hash && process.getuid() !== 0);
assert.ok(fs.statSync(path.join(home, '../db/lab.sock')).isSocket());
assert.equal(fs.statSync(home).mode & 0o077, 0);
assert.equal(fs.readdirSync(home).length, 0);
const { prisma: db } = require('../src/server/db/client.ts');
const { administer } = require('../src/server/owners/directory.ts');
const { NextRequest } = require('next/server');
const frontend = path.resolve('../frontend');
const client = createRequire(path.join(frontend,'package.json'));
const { chromium } = client('playwright');
const routes = new Map([
  ['POST /api/network-manager', require('../src/app/api/network-manager/route.ts').POST],
  ['POST /api/admin/auth/pre-login', require('../src/app/api/admin/auth/pre-login/route.ts').POST],
  ['GET /api/public/mobile-connection', require('../src/app/api/public/mobile-connection/route.ts').GET],
]);
const id = crypto.randomUUID;
const root = 'lab-root';
const admin = data => administer(root, data);
const person = username => ({ username, password: id(), name: 'مسؤول المختبر' });
const credentials = ({ username, password }) => ({ username, password });
const grants = routers => ['presence', 'routers', 'notifications.view', 'notifications.receive']
  .map(operation => ({operation,routers,networks:[],all:false}));
function policy(routers) {
  return { grants:grants(routers), web:true, app:true, active:true, startsAt:'2026-01-01T00:00:00.000Z', endsAt:null };
}
async function seed() {
  assert.equal(await db.adminUser.count(),0);
  assert.equal(await db.router.count(),0);
  await db.adminUser.create({data:{id:root, username:root, password:id(), name:'المدير', role:'SUPER_ADMIN'}});
  const ids = ['najm','tarim','mukalla','private'];
  const org = (await admin({action:'createOrg',name:'مختبر حضرموت'})).id;
  const other = (await admin({action:'createOrg',name:'جهة مستقلة'})).id;
  const networks = [];
  for (const [index,r] of ids.entries()) {
    const ip = '192.0.2.'+(index+1);
    await db.router.create({data:{id:r,name:'NAS-'+r,nasname:ip,ipAddress:ip,shortname:r,authMode:'radius',secret:id()}});
    networks.push((await admin({action:'network',organizationId:index===3?other:org,
      name:['نجم نت','تريم','المكلا','شبكة أخرى'][index],routerIds:[r],confirm:true})).id);
  }
  const account=person('manager-one'), neighbor=person('manager-two');
  const member=await admin({action:'save',futureConfirmed:false,organizationId:org,person:account,policy:policy(ids.slice(0,3))});
  await admin({action:'save',futureConfirmed:false,organizationId:other,person:neighbor,policy:policy([ids[3]])});
  await db.hotspotProfile.create({data:{id:'plan',name:'خطة تجربة',sellingPrice:10,costPrice:5,speed:'2M/2M',
    validityValue:1,validityUnit:'DAYS',sharedUsers:2,usageQuota:1000n}});
  const cards=Array.from({length:74},(_,i)=>({id:'v'+i,code:crypto.randomBytes(10).toString('hex'),profileId:'plan',routerId:ids[0],createdAt:new Date(Date.now()-300000)}));
  await db.hotspotVoucher.createMany({data:cards});
  const start=new Date(Date.now()-150000);
  await db.radacct.createMany({data:Array.from({length:80},(_,i)=>({
    username:cards[i%cards.length].code,nasipaddress:'192.0.2.1',acctsessionid:'sid'+i,acctuniqueid:'session'+i,
    acctstarttime:start,acctsessiontime:150,acctinputoctets:150n,acctoutputoctets:0n,calledstationid:'',
    callingstationid:'02:00:00:00:00:'+i.toString(16).padStart(2,'0'),acctterminatecause:'',framedipaddress:'198.51.100.'+(i+1)
  }))});
  return {org,member,account,neighbor,networks};
}
function tls() {
  const run = (cmd,args) => execFileSync(cmd,args,{cwd:home,stdio:'pipe'});
  const openssl = args => run('openssl',args.split(' '));
  openssl('req -new -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=HR-Test-CA -keyout ca.key -out ca.pem');
  openssl('req -new -newkey rsa:2048 -nodes -subj /CN=localhost -keyout lab.key -out lab.csr');
  fs.writeFileSync(path.join(home,'extensions'),'subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\n');
  openssl('x509 -req -in lab.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 1 -extfile extensions -out lab.pem');
  fs.unlinkSync(path.join(home,'ca.key'));
  for(const dir of ['.pki/nssdb','.local/share/pki/nssdb']) {
    const nss=path.join(home,dir);
    fs.mkdirSync(nss,{recursive:true});
    run('certutil',['-N','-d','sql:'+nss,'--empty-password']);
    run('certutil',['-A','-d','sql:'+nss,'-n','HR-Test-CA','-t','C,,','-i','ca.pem']);
  }
  const read = name=>fs.readFileSync(path.join(home,name));
  return {key:read('lab.key'),cert:read('lab.pem'),ca:read('ca.pem'),minVersion:'TLSv1.2'};
}

async function assets(){
  const { outputFiles } = await client('esbuild').build({
    stdin:{contents:"import {createRoot} from 'react-dom/client';import Manager from './src/app/network-manager/page';createRoot(document.getElementById('root')).render(<Manager/>);",resolveDir:frontend,loader:'tsx'},
    jsx:'automatic',write:false,bundle:true,minify:true,platform:'browser',format:'iife',
    define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
  });
  const plugins = createRequire(client.resolve('@tailwindcss/postcss'));
  const file = path.join(frontend,'src/app/globals.css');
  const css = fs.readFileSync(file,'utf8').replace('@import "tailwindcss";','@import "tailwindcss" source(none);\n@source "./network-manager/page.tsx";');
  const sheet = await plugins('postcss')([client('@tailwindcss/postcss')({base:frontend})]).process(css,{from:file});
  const items = new Map([
    ['/network-manager',['text/html; charset=utf-8','<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script></html>']],
    ['/app.js',['text/javascript',outputFiles[0].text]],['/app.css',['text/css',sheet.css]],
  ]);
  for(const name of fs.readdirSync(path.join(frontend,'src/app/fonts'))) if(name.endsWith('.ttf'))
    items.set('/fonts/'+name,['font/ttf',fs.readFileSync(path.join(frontend,'src/app/fonts',name))]);
  return items;
}

async function run() {
  const {org,member,account,neighbor,networks}=await seed();
  const options=tls();
  const files=await assets();
  const server=https.createServer(options,async(req,res)=>{
    try {
      const base='https://127.0.0.1:'+server.address().port;
      if(req.headers.host!==new URL(base).host || (req.headers.origin && req.headers.origin!==base))
        return res.writeHead(403).end();
      const url=new URL(req.url,base);
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'");
      if(req.method==='GET' && files.has(url.pathname)){
        const [type,body]=files.get(url.pathname);
        return res.writeHead(200,{'Content-Type':type}).end(body);
      }
      const handler=routes.get(req.method+' '+url.pathname);
      if(!handler) return res.writeHead(404).end();
      const buffers=[];
      let size=0;
      for await(const chunk of req){
        size+=chunk.length;
        if(size>65536) return res.writeHead(413).end();
        buffers.push(chunk);
      }
      const r=await handler(new NextRequest(url,{method:req.method,headers:req.headers,
        body:req.method==='POST'?Buffer.concat(buffers):undefined}));
      res.writeHead(r.status,Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
    } catch {res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='https://127.0.0.1:'+server.address().port;
  const exchange=(url,body,token,ca=options.ca,servername='localhost')=>new Promise((resolve,reject)=>{
    const req=https.request(origin+url,{ca,servername,agent:false,method:body?'POST':'GET',timeout:8000,
      headers:{'content-type':'application/json','x-hr-channel':'app',...(token?{authorization:'Bearer '+token}:{})}},res=>{
      const parts=[];
      res.on('data',b=>parts.push(b));
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts).toString()}));
    });
    req.on('timeout',()=>req.destroy(new Error('lab timeout')));
    req.on('error',reject);
    req.end(body?JSON.stringify(body):undefined);
  });
  async function api(action,data,token,expected=200){
    const response=await exchange('/api/network-manager',{action,data},token);
    assert.equal(response.status,expected,action+' status '+response.status);
    assert.match(response.headers['cache-control'],/no-store/);
    const parsed=JSON.parse(response.body);
    if(expected!==200) assert.deepEqual(Object.keys(parsed),['error']);
    return parsed;
  }
  let browser;
  try {
    const probe='/api/public/mobile-connection?role=admin&readiness=all';
    await assert.rejects(exchange(probe,null,null,null),e=>['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(e.code));
    await assert.rejects(exchange(probe,null,null,options.ca,'wrong.invalid'),{code:'ERR_TLS_CERT_ALTNAME_INVALID'});
    const check=await exchange(probe);
    assert.equal(check.status,200);
    const result=JSON.parse(check.body);
    assert.equal(result.loginVerified,false);
    assert.deepEqual(result.roles,{admin:true,collector:true,technician:true,agent:true,customer:true});
    console.log('PASS T62 T66 T74 TLS CA and name checked, five server channels configured, pairing grants no login');
    const app=(await api('login',credentials(account))).token;
    const second=(await api('login',credentials(neighbor))).token;
    const read=(token,f={},expected=200)=>api('read',f,token,expected);
    const a=await read(app);
    const b=await read(second);
    const counts=p=>[p.registered,p.linked,p.waiting,p.ready,p.hotspot.accounts,p.hotspot.sessions];
    assert.deepEqual(counts(a.values.presence),[3,1,2,1,74,80]);
    assert.deepEqual(counts(b.values.presence),[1,0,1,0,null,null]);
    assert.equal(a.values['finance.receipts'],undefined);
    assert.equal(a.values['notifications.receive'].length,0);
    assert.doesNotMatch(JSON.stringify(a),/NAS-private|شبكة أخرى/);
    assert.doesNotMatch(JSON.stringify(b),/NAS-najm|نجم نت/);
    await read(app,{networkId:networks[3]},403);
    await read(second,{routerId:'najm'},403);
    await api('export',{},app,403);
    assert.deepEqual(counts((await read(app,{networkId:networks[0]})).values.presence),[1,1,0,1,74,80]);
    console.log('PASS A12 T01 T80 app channel, two independent owners, counts 74/80, pending 2, foreign scope 403, finance export 403');
    browser=await chromium.launch({executablePath:env.CHROMIUM_PATH,env:{HOME:home,PATH:env.PATH,TMPDIR:home,LANG:'C.UTF-8'}});
    const context=await browser.newContext({viewport:{width:390,height:844},locale:'ar'});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    page.setDefaultTimeout(8000);
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await page.goto(origin+'/network-manager');
    const login=async user=>{
      await page.locator('input[name=username]').fill(user.username);
      await page.locator('input[name=password]').fill(user.password);
      await page.getByRole('button',{name:'تسجيل الدخول'}).click();
    };
    await login(account);
    await page.getByText('74 حسابًا').waitFor();
    await page.getByText(/80 جلسة مؤكدة · 1 من 1/).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/شبكة أخرى|مقبوضات|تصدير/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const cookies=await page.context().cookies(origin);
    assert.ok(cookies.some(c=>c.name==='__Host-hr-network' && c.secure && c.httpOnly && c.sameSite==='Strict'));
    const capture=async name=>{
      if(env.MANAGER_LAB_EVIDENCE){
        await page.evaluate(()=>document.fonts.ready);
        await page.screenshot({path:path.join(env.MANAGER_LAB_EVIDENCE,name+'.png'),fullPage:true});
      }
    };
    await capture('manager-online');
    console.log('PASS A12 mobile-width Chromium and app API 74/80 scoped, strict TLS cookie');
    // Two genuine SQL rows for one account. Capture the outbound command only.
    const {disconnectSelectedVoucher,sessionFields}=require('../src/server/services/radius/verified-disconnect.ts');
    const picked=await db.radacct.findUniqueOrThrow({where:{acctuniqueid:'session0'},select:sessionFields});
    const sibling=await db.radacct.findUniqueOrThrow({where:{acctuniqueid:'session74'},select:sessionFields});
    assert.equal(sibling.username,picked.username);
    const sentTo=[];
    const send=async request=>{
      sentTo.push([request.nasIpAddress,request.acctSessionId,request.framedIpAddress]);
      return {success:true};
    };
    assert.equal(await disconnectSelectedVoucher('private',picked,send),false);
    assert.equal(await disconnectSelectedVoucher('najm',{...picked,framedipaddress:sibling.framedipaddress},send),false);
    assert.equal(sentTo.length,0);
    const evidence={transport:'not-submitted',accounting:'unavailable',retry:'review'};
    assert.equal(await disconnectSelectedVoucher('najm',picked,send,evidence),true);
    assert.deepEqual(sentTo,[[picked.nasipaddress,picked.acctsessionid,picked.framedipaddress]]);
    assert.deepEqual(evidence,{transport:'ack',accounting:'open',retry:'check-accounting'});
    assert.equal(await db.radacct.count({where:{username:picked.username,acctstoptime:null}}),2);
    console.log('PASS R35 wrong NAS and stale IP refused; selected one of two; simulated ACK kept both rows and reservations open');
    const linkDown=async()=>{
      const readAt=new Date();
      await db.sessionObservation.upsert({where:{routerId_kind:{routerId:'najm',kind:'link-down'}},
        create:{routerId:'najm',kind:'link-down',readAt},update:{readAt}});
    };
    const before=await db.radacct.aggregate({_count:true,_sum:{acctinputoctets:true}});
    let previous;
    for(let cycle=1;cycle<=10;cycle++){
      await linkDown();
      const cut=await read(app);
      assert.equal(cut.values.presence.disconnected,1);
      assert.equal(cut.values['notifications.receive'].length,1);
      const {key}=cut.values['notifications.receive'][0];
      assert.equal((await read(app,{alert:key})).values['notifications.receive'][0].detail.network,'نجم نت');
      if(previous) await read(app,{alert:previous},403);
      previous=key;
      await db.radacct.update({where:{acctuniqueid:'session0'},data:{acctsessiontime:150+cycle}});
      const recovered=await read(app);
      assert.deepEqual(counts(recovered.values.presence).slice(-2),[1,1]);
      assert.equal(recovered.values['notifications.receive'].length,0);
      await read(app,{alert:key},403);
    }
    assert.deepEqual(await db.radacct.aggregate({_count:true,_sum:{acctinputoctets:true}}),before);
    assert.equal(await db.radacct.count({where:{acctstoptime:null}}),80);
    console.log('PASS A06 A07 T47 T69 ten SQL link cuts, only one refreshed session counted, 80 records preserved, no added bytes, expired links refused');
    await linkDown();
    const incident=(await read(app)).values['notifications.receive'][0].key;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.getByText('انقطاع ربط موثّق').first().waitFor();
    await capture('manager-link-down');
    const since=Date.now();
    const revoked=await admin({action:'save',organizationId:org,userId:member.userId,version:member.version,futureConfirmed:false,
      policy:{...policy(['najm']),active:false}});
    await read(app,{alert:incident},403);
    await read(app,{},403);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.locator('input[name=username]').waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/نجم نت|انقطاع ربط|مختبر حضرموت/);
    console.log('PASS T15 T69 revalidation after membership revocation, alert and app denied, web cleared on next read, elapsed_ms',Date.now()-since);
    await login(neighbor);
    await page.getByText('جهة مستقلة',{exact:true}).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/نجم نت|انقطاع ربط|مختبر حضرموت/);
    assert.equal(errors.length,0);
    console.log('PASS T71 browser account switch, no previous site or alert');
    // Deliberately lose the logout request: the existing HTTP-only cookie remains valid.
    const mirror=await page.context().newPage();
    mirror.setDefaultTimeout(8000);
    await mirror.goto(origin+'/network-manager');
    await mirror.getByText('جهة مستقلة',{exact:true}).waitFor();
    await page.bringToFront();
    await page.getByText('جهة مستقلة',{exact:true}).waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await page.getByText('تعذّر الاتصال',{exact:true}).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/جهة مستقلة|شبكة أخرى/);
    let interrupted=false;
    await page.route('**/api/network-manager',route=>{
      if(route.request().postDataJSON().action==='logout' && !interrupted){
        interrupted=true;
        return route.abort('internetdisconnected');
      }
      return route.fallback();
    });
    await page.getByRole('button',{name:'تسجيل الخروج'}).click();
    const form=page.locator('input[name=username]');
    await form.waitFor();
    assert.ok(interrupted);
    await page.getByText(/تم الخروج محليًا/).waitFor();
    await mirror.locator('input[name=username]').waitFor();
    await mirror.close();
    await page.reload();
    await form.waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.waitForLoadState('networkidle');
    assert.ok(await form.isVisible());
    assert.doesNotMatch(await page.locator('body').innerText(),/جهة مستقلة|شبكة أخرى/);
    console.log('PASS T71 offline logout and reload cannot restore a previous browser identity in either tab');
    // Hold the decoded result, after the browser has already verified TLS.
    await page.evaluate(()=>{
      const json=Response.prototype.json;
      Response.prototype.json=async function(){
        const payload=await json.call(this);
        if(this.url.endsWith('/auth/pre-login')){
          Response.prototype.json=json;
          await new Promise(resolve=>window.releasePreflight=resolve);
        }
        return payload;
      };
    });
    let sent=0;
    page.on('request',req=>{
      if(req.url()===origin+'/api/network-manager' && req.postDataJSON().action==='login')sent++;
    });
    await login(neighbor);
    await page.waitForFunction(()=>typeof window.releasePreflight==='function');
    await page.evaluate(()=>{
      window.dispatchEvent(new Event('offline'));
      window.releasePreflight();
    });
    await page.waitForLoadState('networkidle');
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await form.waitFor();
    assert.equal(sent,0);
    await login(neighbor);
    await page.getByText('جهة مستقلة',{exact:true}).waitFor();
    assert.equal(sent,1);
    await page.getByRole('button',{name:'تسجيل الخروج'}).click();
    await form.waitFor();
    assert.equal(errors.length,0);
    console.log('PASS T70 T71 aborted preflight cannot log in after going offline, explicit re-login works');
    await browser.close();
    browser=null;
    await admin({action:'save',organizationId:org,userId:member.userId,version:revoked.version,futureConfirmed:false,
      policy:policy(['najm','tarim','mukalla'])});
    await read(app,{},403);
    const renewed=(await api('login',credentials(account))).token;
    await db.radacct.updateMany({where:{nasipaddress:'192.0.2.1'},data:{acctsessiontime:180}});
    assert.deepEqual(counts((await read(renewed)).values.presence),[3,1,2,1,74,80]);
    await api('logout',null,renewed);
    await read(renewed,{},403);
    await api('logout',null,second);
    await read(second,{},403);
    console.log('PASS T15 T69 fresh login after re-grant, prior token still invalid, explicit app logout denies reuse');
    if(env.MANAGER_LAB_HOLD==='yes'){
      // The two accounts have independent scopes and disposable credentials.
      const file=path.join(home,'access.json');
      fs.writeFileSync(file,JSON.stringify({origin,ca:path.join(home,'ca.pem'),accounts:[credentials(account),credentials(neighbor)]}),{mode:0o600});
      console.log('ACTIVE private lab',origin,'access file',file);
      await new Promise(resolve=>{const timer=setTimeout(resolve,3600000);process.once('SIGTERM',()=>{clearTimeout(timer);resolve();});});
      fs.unlinkSync(file);
    }
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  }
}
run().catch(e=>{
  // Never log credentials, raw responses, API payloads or full Playwright traces.
  console.error('FAIL',e.name,e.code||'',e.stack?.split('\n').filter(l=>l.includes('manager-activation.lab.cjs')).slice(0,2).join(' '));
  process.exitCode=1;
}).finally(()=>db.$disconnect()).then(()=>process.exit(process.exitCode||0));
