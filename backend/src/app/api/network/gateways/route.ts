import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import type { remoteSite } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { invalidateKey, CACHE_KEYS } from '@/server/cache/redis';
import { encryptSecret } from '@/server/crypto/secret-vault';
import { readFieldEvidence, receiptExpiry } from '@/server/network/cloud-path-evidence';
import { fieldComparison, summarize, historicalSample, type Sample } from '@/server/network/cloud-performance';
import { transferAddress } from '@/server/services/network/site-prefix';
import { gatewayBootstrap, deriveSubnetPrefix } from '@/server/services/network/remote-site-planner';
import { gatewayPreflight, isolationPrefix, unpairPrefix, command, conflicts, freshManagement, decode, endpoint, exclusive, gateways, identifier, interfaceName,
  label, matches, pack, prefix, publicKey, rememberRetirement, retiredKey, sameOrigin, type Gateway } from '@/server/services/network/gateway-registry';
import { enrollmentCommand, enrollmentPrefix, enrollmentStatus, enrollmentOrigin, manageEnrollment } from '@/server/services/network/site-enrollment';

const siteCommand=z.object({
  action:z.enum(['edit','transfer','preview','apply','suspend','rollback','revoke','attach','detach','isolate']),
  confirmIsolation:z.literal(true).optional(),
  siteId:z.string().cuid(),routerRevision:z.string().datetime().nullable(),revision:z.string().datetime(),id:identifier,authorized:z.literal(true),
  name:label.optional(),key:publicKey.optional(),destination:identifier.optional(),
  service:z.enum(['hotspot','ppp']).optional(),
  username:z.string().trim().min(1).max(120).optional(),password:z.string().min(1).max(191).optional(),
}).strict();
const measuredSite=z.object({siteId:z.string().cuid(),routerRevision:z.string().datetime().nullable(),revision:z.string().datetime()}).strict();
const adoption=z.object({action:z.enum(['review_ppp','adopt_ppp']),id:identifier,authorized:z.literal(true),
  siteId:z.string().cuid(),revision:z.string().datetime(),routerRevision:z.string().datetime(),
  board:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 +_.-]{1,63}$/),featuresChecked:z.literal(true)}).strict();
const schema=z.union([
  adoption,
  z.object({action:z.literal('measure'),target:measuredSite.optional(),id:identifier,authorized:z.literal(true),window:z.enum(['1','24','168']).default('168')}).strict(),
  z.object({action:z.literal('preflight'),authorized:z.literal(true)}).strict(),
  z.object({action:z.literal('pair'),descriptor:z.string().trim().max(768).regex(/^[A-Za-z0-9_-]+={0,2}$/),
    iface:interfaceName,name:label,host:endpoint,authorized:z.literal(true)}).strict(),
  z.object({action:z.enum(['health','unpair','rename']),id:identifier,name:label.optional(),authorized:z.literal(true)}).strict(),
  siteCommand, enrollmentCommand,
]);
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const fail=(error:string,status=409)=>json({error},status);
const stale='تغيّرت الإعدادات أو تعارضت العناوين. حدّث القائمة ثم أعد المعاينة.';
const blank={lastVerifiedAt:null,lastHandshakeAgeSec:null,lastReturnRouteOk:false,lastApiReachable:false,lastRadiusValidated:false};
const publicGateway=(g:Gateway)=>({id:g.id,name:g.name,host:g.host,hub:g.hub,dell:g.dell,iface:g.iface,port:g.port,
  pool:deriveSubnetPrefix(g.hub)+'0/24',public:g.public});

export async function GET() {
  const auth=await requireGlobalOperation(requirePermission('routers.view'));
  if(!auth.authorized) return auth.response;
  try {
    const [list,sites,requests,events]=await Promise.all([gateways(),
      prisma.remoteSite.findMany({where:{OR:[{onboardingMode:{startsWith:'gw_'}},
        {onboardingMode:'management_only',kind:'v6_l2tp',dellApplied:false,radiusEnabled:false}]},orderBy:{slot:'asc'},
        include:{router:{select:{updatedAt:true,isActive:true,nasname:true,ipAddress:true,port:true,authMode:true}}}}),
      prisma.appFlag.findMany({where:{OR:[enrollmentPrefix,isolationPrefix,unpairPrefix,'links.radius.'].map(startsWith=>({key:{startsWith}}))}}),
      prisma.activityLog.findMany({where:{module:'network',action:{startsWith:'GATEWAY_'}},
        take:12,orderBy:{createdAt:'desc'},select:{createdAt:true,action:true,status:true,description:true}})]);
    const transport=await import('@/server/managed-links');
    const tasks=new Map(requests.map(row=>[row.key,row]));
    const cleanupService=(id:string)=>{
      const service=tasks.get('links.radius.'+id)?.value;
      return service==='hotspot'||service==='ppp'?service:null;
    };
    return json({registrationConfigured:!!enrollmentOrigin(),gateways:list.map(g=>({...publicGateway(g),unpairPending:tasks.has(unpairPrefix+g.id),
      candidates:sites.filter(s=>s.onboardingMode==='management_only'&&s.router?.authMode==='local'&&
        s.router.isActive&&s.status==='configured'&&!s.lastBackupPath&&transport.pppMatches(g,s)).map(s=>({
          siteId:s.id,revision:s.updatedAt,routerRevision:s.router!.updatedAt,slot:s.slot,name:s.name,
          ip:s.tunnelIp,version:s.routerOsVersion})),sites:sites.filter(s=>s.onboardingMode===g.id).map(s=>{
      const router=s.router;
      const current=!!(router?.isActive && router.nasname===s.nasSourceIp && router.ipAddress===s.nasSourceIp &&
        router.port===s.apiPort && router.authMode===(s.radiusEnabled?'radius':'local') &&
        s.lastVerifiedAt && router.updatedAt<=s.lastVerifiedAt);
      return {
        routerRevision:router?.updatedAt??null,
        id:s.id,name:s.name,area:s.notes?.startsWith('area: ')?s.notes.slice(6,66):null,status:s.status,lastVerifiedAt:s.lastVerifiedAt,updatedAt:s.updatedAt,
        ip:s.tunnelIp,nas:s.nasSourceIp,kind:s.kind,key:s.wgPublicKey,existing:s.existingPeer,api:s.apiPort,
        slot:s.slot,applied:s.dellApplied,radius:s.radiusEnabled,route:s.lastReturnRouteOk,authenticated:current&&s.lastApiReachable,
        accounting:current&&s.lastRadiusValidated,age:s.lastHandshakeAgeSec,
        cleanup:s.radiusEnabled?null:cleanupService(s.id),
        isolation:['isolating','isolated'].includes(s.status)?isolationEvidence(tasks.get(isolationPrefix+s.id)?.value):null,
        enrollment:enrollmentStatus(tasks.get(enrollmentPrefix+s.id),g,s),
        bootstrap:s.kind==='v6_l2tp'?transport.pppBootstrap(g,s,/^board: ([^\n]+)/.exec(s.notes||'')?.[1]||''):
          matches(g,s)?transport.disabledBootstrap(gatewayBootstrap({...s,kind:s.kind==='relay'?'relay':'v7'},g.public)):'',
      };
    })})),events,standalone:['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'')});
  } catch {return fail('تعذّر قراءة سجل البوابات. راجع سلامة السجل.');}
}

async function provision(g:Gateway) {
  // The credential is created only inside the two hosts. Retrying a lost response is safe.
  if(conflicts(g,await gateways())) return fail('المفتاح أو العنوان أو نطاق البوابة مستخدم.');
  const info=await command(g,'pair');
  if(!info.version) return fail('لم يصل إصدار الوكيل.');
  const created=await prisma.$transaction(async tx=>{
    if(conflicts(g,await gateways(tx))) return false;
    const bound=await tx.remoteSite.findFirst({where:{OR:[{tunnelIp:{in:[g.hub,g.dell]}},{nasSourceIp:{in:[g.hub,g.dell]}}]}});
    if(bound) return false;
    await tx.appFlag.create({data:{key:prefix+g.id,value:pack(g)}});
    return true;
  },{isolationLevel:'Serializable'});
  return created?json({id:g.id,info,message:'تمت مطابقة البوابة مع نظير Dell. لم تتغير الأنفاق.'}):fail(stale);
}

function isolationEvidence(value?:string|null) {
  const bits=value && /^[01]{3}$/.test(value)?value:'000';
  return {dell:bits[0]==='1',gateway:bits[1]==='1',nas:bits[2]==='1'};
}

// The router may be offline. Disable the central NAS and its managed overlay
// independently, retaining the router-side marker until authenticated cleanup.
async function isolate(g:Gateway,s:remoteSite,actor:string,routerRevision:string|null) {
  const allowed=async()=>{
    for(const permission of ['routers.edit','routers.manage'] as const){
      const auth=await requireGlobalOperation(requirePermission(permission));
      if(!auth.authorized || auth.userId!==actor) return false;
    }
    return true;
  };
  if(!await allowed())return fail('يلزم تفويض إدارة الراوتر وتعديله.',403);
  if(s.existingPeer||!s.routerId||!s.wgPublicKey||(!s.dellApplied&&s.status!=='isolating'))
    return fail('العزل متاح لموقع مُدار ومطبّق فقط.');
  const routerId=s.routerId;
  const key=isolationPrefix+s.id;
  const pending=await prisma.$transaction(async tx=>{
    const router=await tx.router.findUnique({where:{id:routerId}});
    if(!router || router.updatedAt.toISOString()!==routerRevision || router.ipAddress!==s.nasSourceIp || router.nasname!==s.nasSourceIp ||
       router.port!==s.apiPort || router.authMode!==(s.radiusEnabled?'radius':'local') ||
       await tx.remoteSite.findFirst({where:{id:{not:s.id},routerId:router.id}}) ||
       await tx.router.findFirst({where:{id:{not:router.id},OR:[{nasname:s.nasSourceIp},{ipAddress:s.nasSourceIp}]}}))
      return null;
    const held=await tx.remoteSite.update({where:{id:s.id,onboardingMode:g.id,routerId:router.id,updatedAt:s.updatedAt},
      data:{...blank,status:'isolating',radiusEnabled:false,dellApplied:false,dellAppliedAt:null}});
    if(router.authMode==='radius')await tx.router.update({where:{id:router.id,updatedAt:router.updatedAt},data:{authMode:'local'}});
    await tx.appFlag.deleteMany({where:{key:{in:['links.preview.'+s.id,'links.accounting.'+s.id,key]}}});
    return held;
  },{isolationLevel:'Serializable'});
  if(!pending)return fail(stale);
  await invalidateKey(CACHE_KEYS.routers).catch(()=>undefined);
  if(!await allowed())return fail('العزل معلّق. انتهى التفويض.',403);
  const closed=await command(g,'isolate',pending).catch(()=>null);
  const dell=closed?.dellClosed===true, gateway=closed?.gatewayClosed===true;
  let nas=false;
  if(await allowed()) {
    const {reloadFreeRadius}=await import('@/server/services/radius/freeradius.service');
    nas=await reloadFreeRadius().then(()=>true,()=>false);
  }
  const done=dell && gateway && nas;
  const value=[dell,gateway,nas].map(Number).join('');
  await prisma.$transaction(async tx=>{
    await tx.remoteSite.update({where:{id:s.id,updatedAt:pending.updatedAt,status:'isolating',
      router:{is:{id:routerId,nasname:s.nasSourceIp,ipAddress:s.nasSourceIp,authMode:'local'}}},
      data:{status:done?'isolated':'isolating'}});
    await tx.appFlag.create({data:{key,value}});
  });
  return json({isolation:isolationEvidence(value),message:done?
    'تأكد إغلاق المسار على الطرفين ومزامنة NAS. تحقّق من أي تنظيف معلّق على الراوتر.':
    'العزل غير مكتمل. راجع تأكيد كل طرف وأعد المحاولة. لا تعتمد على الحفظ وحده.'},done?200:202);
}

async function adoptPpp(g:Gateway,body:z.infer<typeof adoption>,actor:string) {
  const authorized=async()=>{
    for(const p of ['routers.edit','routers.manage'] as const){
      const auth=await requireGlobalOperation(requirePermission(p));
      if(!auth.authorized||auth.userId!==actor)return false;
    }
    return true;
  };
  if(!await authorized())return fail('يلزم تفويض التعديل والإدارة.',403);
  const {pppMatches,pppCommand}=await import('@/server/managed-links');
  const site=await prisma.remoteSite.findUnique({where:{id:body.siteId},include:{router:true}});
  if(!site||!site.router||!site.routerId||!pppMatches(g,site)||site.onboardingMode!=='management_only'||
     site.status!=='configured'||site.dellApplied||site.dellAppliedAt||site.lastBackupPath||site.radiusEnabled||
     site.updatedAt.toISOString()!==body.revision||site.router.updatedAt.toISOString()!==body.routerRevision||
     !site.router.isActive||site.router.authMode!=='local'||site.router.port!==site.apiPort||
     site.router.nasname!==site.tunnelIp||site.router.ipAddress!==site.tunnelIp)return fail(stale);
  const key='links.adopt.'+site.id;
  const value=createHash('sha256').update(JSON.stringify([actor,g.id,site.id,body.revision,body.routerRevision,body.board])).digest('hex');
  await pppCommand(g,'preview',{...site,onboardingMode:g.id});
  if(!await authorized())return fail('انتهى التفويض.',403);
  const ok=await prisma.$transaction(async tx=>{
    const ip=site.tunnelIp;
    const current=(await gateways(tx)).find(v=>v.id===g.id);
    if(!current||!pppMatches(current,site)||await tx.appFlag.findUnique({where:{key:unpairPrefix+g.id}})||
       await tx.remoteSite.findFirst({where:{id:{not:site.id},OR:[{routerId:site.routerId},{name:site.name},
         {tunnelIp:ip},{nasSourceIp:ip},{hubTunnelIp:ip},{dellTunnelIp:ip}]}})||
       await tx.router.findFirst({where:{id:{not:site.routerId!},OR:[{ipAddress:ip},{nasname:ip}]}}))return false;
    const where={id:site.id,onboardingMode:'management_only',updatedAt:site.updatedAt,
      router:{is:{id:site.routerId!,updatedAt:site.router!.updatedAt}}};
    if(!await tx.remoteSite.findFirst({where}))return false;
    if(body.action==='review_ppp'){
      await tx.appFlag.upsert({where:{key},create:{key,value},update:{value,createdAt:new Date()}});
    }else{
      const ticket=await tx.appFlag.deleteMany({where:{key,value,createdAt:{gte:new Date(Date.now()-300000),lte:new Date()}}});
      if(ticket.count!==1)return false;
      await tx.remoteSite.update({where,data:{...blank,onboardingMode:g.id,status:'saved',
        notes:'board: '+body.board+'\n'+(site.notes||'')}});
    }
    return true;
  },{isolationLevel:'Serializable'});
  return !ok?fail(stale):json({message:body.action==='review_ppp'?
    'اكتمل فحص الطرفين. راجع الهوية واعتمد السجل خلال خمس دقائق.':'اعتُمد السجل للإدارة فقط. لم يُطبّق أي مسار.'});
}

async function operate(g:Gateway,body:z.infer<typeof siteCommand>,actor:string) {
  const s=await prisma.remoteSite.findUnique({where:{id:body.siteId},include:{router:{select:{updatedAt:true}}}});
  const ppp=s?.kind==='v6_l2tp'?await import('@/server/managed-links'):null;
  if(ppp){
    const edit=await requireGlobalOperation(requirePermission('routers.edit'));
    if(!edit.authorized||edit.userId!==actor)return fail('يلزم تفويض التعديل والإدارة.',403);
  }
  if(ppp && (body.key||!['edit','preview','apply','rollback','suspend'].includes(body.action)))
    return fail('اختر عملية تخص موقع PPP دون مفتاح WireGuard.');
  if(!s || s.onboardingMode!==g.id || !(ppp?ppp.pppMatches(g,s):matches(g,s)) || s.updatedAt.toISOString()!==body.revision ||
     (s.router?.updatedAt.toISOString()??null)!==body.routerRevision) return fail(stale);
  // Proof of preview is short-lived, one-use and specific to both the operator and the reviewed NAS.
  const previewKey=createHash('sha256').update(JSON.stringify(
    [actor,g.id,s.id,s.routerId,body.revision,body.routerRevision])).digest('hex');
  const where={id:s.id,updatedAt:s.updatedAt,onboardingMode:g.id};
  const editable=!s.radiusEnabled && s.status!=='radius_pending';
  if(s.status==='revoked'){
    if(body.action==='revoke')return json({message:'سُحب الربط سابقًا.'});
    if(body.action!=='edit'||!body.key||body.key===s.wgPublicKey)
      return fail('سُحب هذا الربط. طابق مفتاحًا عامًا جديدًا للموقع قبل إعادة الربط.');
  }
  if(s.status==='recovering' && s.wgPublicKey && body.action!=='revoke' &&
     await prisma.appFlag.findUnique({where:{key:retiredKey(s.id,s.wgPublicKey)}}))
    return fail('طلب السحب لم يُحسم. أعد سحب الربط قبل أي تغيير آخر.');
  if(s.status==='stopping' && !['suspend','rollback','revoke'].includes(body.action))
    return fail('أكمل إيقاف الربط قبل متابعة التعديل.');
  if(body.action==='isolate')return body.confirmIsolation===true?isolate(g,s,actor,body.routerRevision):fail('يلزم تأكيد العزل الطارئ.',403);
  if(s.status==='isolating')return fail('أكمل العزل الطارئ أولاً.');
  const cleanup=!s.radiusEnabled && !s.existingPeer && s.kind==='v7' &&
    !!(await prisma.appFlag.findUnique({where:{key:'links.radius.'+s.id}}));
  const credentialEdit=body.action==='edit' && s.dellApplied && !body.key;
  if(cleanup && !credentialEdit && !['preview','apply','detach','suspend','rollback'].includes(body.action))
    return fail('أعد ربط الإدارة فقط واسحب مدخل الراوتر المعلّق أولاً.');
  if(ppp&&body.action!=='suspend'&&body.action!=='rollback'){
    const router=s.routerId&&await prisma.router.findUnique({where:{id:s.routerId}});
    if(!router||!router.isActive||router.port!==s.apiPort||router.nasname!==s.tunnelIp||
      router.ipAddress!==s.tunnelIp||router.updatedAt.toISOString()!==body.routerRevision||
      router.authMode!==(s.radiusEnabled?'radius':'local')||
      await prisma.router.findFirst({where:{id:{not:router.id},OR:[{ipAddress:s.tunnelIp},{nasname:s.tunnelIp}]}}))
      return fail(stale);
  }
  if(body.action==='preview') {
    const info=ppp?await ppp.pppCommand(g,'preview',s):await command(g,'preview',s);
    if(!s.existingPeer){
      await prisma.appFlag.upsert({where:{key:'links.preview.'+s.id},
        create:{key:'links.preview.'+s.id,value:previewKey},
        update:{value:previewKey,createdAt:new Date()}});
    }
    return json({info,message:s.existingPeer?'تطابقت هوية النظير القائم والمسارات. لم نعدّلها.':
      'فحصنا العناوين والمفاتيح والمسارات على الطرفين. راجع النطاق قبل التطبيق.'});
  }
  if(body.action==='attach'||body.action==='detach'){
    if(!s.routerId || (!s.radiusEnabled && !(cleanup && body.action==='detach')) || s.status!=='connected' || s.kind!=='v7'|| !s.dellApplied ||
       !s.lastVerifiedAt || !freshManagement(s) || !body.service || !(await command(g,'inspect',s)).ready)
      return fail(cleanup?'أعد ربط الإدارة وافحص اتصال الراوتر قبل تنظيف المدخل.':'يلزم اتصال موثّق بالراوتر وخادم RADIUS مفعّل وفحص حديث.');
    const router=await prisma.router.findUnique({where:{id:s.routerId}});
    if(!router || router.updatedAt.toISOString()!==body.routerRevision || router.authMode!==(s.radiusEnabled?'radius':'local') || router.updatedAt>s.lastVerifiedAt || !freshManagement(s)) return fail(stale);
    const marker='links.radius.'+s.id;
    const existing=await prisma.appFlag.findUnique({where:{key:marker}});
    if(existing && existing.value!==body.service) return fail('الخدمة المحددة تختلف عن الربط المسجّل.');
    if(!existing && body.action==='detach')return fail('لا يوجد مدخل تحت إدارة هذا الموقع.');
    const auth=await requireGlobalOperation(requirePermission('routers.manage'));
    if(!auth.authorized) return auth.response;
    if(auth.userId!==actor)return fail('انتهى التفويض.',403);
    const {provisionDestination}=await import('@/server/services/mikrotik/gateway-radius');
    // Store intent first. A lost reply cannot orphan a live entry or permit a transfer.
    if(!existing)await prisma.appFlag.create({data:{key:marker,value:body.service}});
    await provisionDestination(s,router,body.service,body.action==='detach');
    if(body.action==='detach')await prisma.appFlag.delete({where:{key:marker}});
    return json({message:body.action==='attach'?'قُرئ مدخل الخادم على الراوتر. يلزم إثبات الدخول والمحاسبة بعد تفعيل الخدمة في الموقع.':'تأكد غياب المدخل الخاص بالموقع.'});
  }
  if(!editable) return fail('أوقف RADIUS وأكمل المزامنة قبل تغيير الربط.');
  if(body.action==='edit'||body.action==='transfer') {
    if(['pending_bootstrap','revoked'].includes(s.status) && enrollmentStatus(
      await prisma.appFlag.findUnique({where:{key:enrollmentPrefix+s.id}}) ?? undefined,g,s)?.pending)
      return fail('ألغِ مهمة التسجيل قبل تعديل الموقع أو إدخال المفتاح يدويًا.');
    if((body.key||body.action==='transfer') && (s.dellApplied || s.existingPeer || !['saved','suspended','pending_bootstrap','revoked'].includes(s.status)))
      return fail('أوقف الربط المُدار قبل تبديل المفتاح أو النقل.');
    if(body.password && !process.env.SECRETS_ENCRYPTION_KEY) return fail('يلزم تجهيز تشفير الأسرار قبل إدخال بيانات API.');
    if(Boolean(body.username)!==Boolean(body.password) || (body.username&&!s.routerId)) return fail('أدخل بيانات حساب الإدارة معًا.');
    const dest=body.action==='transfer'?(await gateways()).find(v=>v.id===body.destination):g;
    if(!dest || (body.action==='transfer' && (dest.id===g.id || s.kind!=='v7'))) return fail('النقل يتطلب بوابة أخرى وموقعًا مباشرًا متوقفًا.');
    const moving=dest.id!==g.id;
    const ok=await prisma.$transaction(async tx=>{
      if(ppp&&body.name&&await tx.remoteSite.findFirst({where:{id:{not:s.id},name:body.name}}))return false;
      const ip=moving?transferAddress(s,dest,await tx.remoteSite.findMany({where:{id:{not:s.id}},
        select:{tunnelIp:true,nasSourceIp:true,hubTunnelIp:true,dellTunnelIp:true,lanPrefix:true,kind:true,onboardingMode:true}})):s.tunnelIp;
      if(!ip)return false;
      const nas=moving?ip:s.nasSourceIp;
      const registry=await gateways(tx);
      if(moving && (!registry.some(v=>v.id===dest.id)||await tx.appFlag.findUnique({where:{key:unpairPrefix+dest.id}}))) return false;
      if(body.key&&(registry.some(v=>v.public===body.key)||
        await tx.appFlag.findUnique({where:{key:retiredKey(s.id,body.key)}})))return false;
      if(await tx.remoteSite.findFirst({where:{id:{not:s.id},OR:[{tunnelIp:{in:[ip,nas]}},{nasSourceIp:{in:[ip,nas]}},
        ...(body.key?[{wgPublicKey:body.key}]:[])]}})) return false;
      if([dest.hub,dest.dell].includes(ip)||await tx.router.findFirst({where:{...(s.routerId&&{id:{not:s.routerId}}),
        OR:[{nasname:nas},{ipAddress:nas}]}})) return false;
      if(s.routerId){
        if(moving && await tx.radacct.findFirst({where:{nasipaddress:s.nasSourceIp}})) return false;
        if(!s.router)return false;
        await tx.router.update({where:{id:s.routerId,updatedAt:s.router.updatedAt,authMode:'local',nasname:s.nasSourceIp,ipAddress:s.nasSourceIp},
          data:{ipAddress:nas,nasname:nas,name:body.name,...(body.username&&{username:body.username,password:encryptSecret(body.password!)})}});
      }
      if(s.status==='revoked'&&s.wgPublicKey)await rememberRetirement(tx,s.id,s.wgPublicKey);
      await tx.appFlag.deleteMany({where:{key:enrollmentPrefix+s.id}});
      await tx.remoteSite.update({where,data:{...blank,name:body.name,wgPublicKey:moving?null:body.key,
        onboardingMode:dest.id,hubTunnelIp:dest.hub,dellTunnelIp:dest.dell,wgInterface:dest.iface,
        hubPublicIp:dest.host,wgPort:dest.port,tunnelIp:ip,nasSourceIp:nas,
        status:moving?'pending_bootstrap':s.dellApplied?'configured':body.key?'saved':s.status}});
      return true;
    },{isolationLevel:'Serializable'});
    if(!ok) return fail('راجع العنوان وسجل المحاسبة وتأكد من أن المفتاح متاح ولم يُسحب لهذا الموقع. لم نغيّر الموقع.');
    await invalidateKey(CACHE_KEYS.routers).catch(()=>undefined);
    return json({message:moving?'حُجز عنوان البوابة الجديدة. يلزم تسجيل الراوتر من جديد بعد فصل الربط القديم.':'حُفظ التعديل. أعد المعاينة والفحص.'});
  }
  if(s.existingPeer) return fail('النظير القائم للفحص فقط.');
  if(body.action==='apply') {
    const ticket=await prisma.appFlag.deleteMany({where:{key:'links.preview.'+s.id,value:previewKey,
      createdAt:{gte:new Date(Date.now()-300000),lte:new Date()}}});
    if(ticket.count!==1) return fail('أعد معاينة هذا الإصدار قبل التطبيق خلال خمس دقائق.');
  }
  // Reserve the exact revision before I/O. On timeout a visible recovery state blocks
  // key/address changes and deletion until re-apply or scoped removal succeeds.
  if(!ppp&&!s.wgPublicKey)return fail('أكمل تسجيل مفتاح الموقع أولًا.');
  // A timeout after either host has removed the peer must not allow re-applying the retired key.
  const hold={where:{...where,router:s.router?{is:{updatedAt:s.router.updatedAt}}:null},data:{...blank,status:['suspend','rollback'].includes(body.action)?'stopping':'recovering'}};
  const held=body.action==='revoke'?await prisma.$transaction(async tx=>{
    const locked=await tx.remoteSite.update(hold);
    await rememberRetirement(tx,s.id,s.wgPublicKey!);
    return locked;
  }):await prisma.remoteSite.update(hold);
  if(ppp){
    for(const permission of ['routers.manage','routers.edit'] as const){
      const auth=await requireGlobalOperation(requirePermission(permission));
      if(!auth.authorized||auth.userId!==actor)return fail('انتهى التفويض. أعد التحقق من حالة الموقع.',403);
    }
    await ppp.pppCommand(g,body.action,s);
  }
  else await command(g,body.action,s);
  const active=body.action==='apply';
  await prisma.remoteSite.update({where:{id:s.id,updatedAt:held.updatedAt},data:{
    dellApplied:active,dellAppliedAt:active?new Date():null,status:active?'configured':ppp&&body.action==='rollback'?'saved':body.action==='revoke'?'revoked':'suspended'}});
  if(body.action==='revoke')return json({message:'سُحب الربط. يتطلب تسجيل الموقع من جديد مفتاحًا مختلفًا.'});
  return json({message:active?'طُبّقت قواعد الإدارة على الطرفين. افحص الاتصال الآن.':'أزيلت إضافات الموقع عن الطرفين. بقي السجل محفوظًا.'});
}

// A gateway agent only establishes management health. RADIUS measurements
// and eligibility must come from an independent, scoped field qualification.
async function compareSite(g: Gateway, target: z.infer<typeof measuredSite>, checkedThrough: number) {
  const missing = (advice: string) => ({ decision: 'insufficient' as const, advice });
  if (checkedThrough <= Date.now()) return missing('راجع مصافحة الطرفين وحالة استعادة البوابة الأساسية.');
  const site = await prisma.remoteSite.findUnique({
    where: {id: target.siteId},
    include: {router:{select:{updatedAt:true,isActive:true,nasname:true,ipAddress:true,port:true,authMode:true}}},
  });
  const router = site?.router;
  if (!site || site.onboardingMode !== g.id || !matches(g, site) ||
      site.updatedAt.toISOString() !== target.revision || !router ||
      router.updatedAt.toISOString() !== target.routerRevision)
    return missing('تغيّرت هوية الموقع أو الراوتر. حدّث السجل وأعد الفحص.');
  if (site.existingPeer || !site.dellApplied || !site.radiusEnabled || !router.isActive ||
      router.authMode !== 'radius' || router.nasname !== site.nasSourceIp ||
      router.ipAddress !== site.nasSourceIp || router.port !== site.apiPort)
    return missing('يلزم موقع مُدار ومفعّل وهوية NAS مطابقة لخادم الراديوس المركزي.');
  if (!freshManagement(site) || !site.lastVerifiedAt || router.updatedAt > site.lastVerifiedAt ||
      !site.lastRadiusValidated)
    return missing('افحص الموقع بعد وصول محاسبة حديثة وتأكد من مسار العودة واتصال الإدارة.');
  const organizations = await prisma.company.findMany({take:2, select:{id:true}});
  if (organizations.length !== 1) return missing('تعذّر إثبات هوية المؤسسة.');
  let comparison;
  try {
    const raw = await readFieldEvidence(site.id);
    comparison = fieldComparison(raw, {
      tenant: organizations[0].id, site: site.id, nas: site.nasSourceIp, gateway: g.id,
    }, Date.now());
  } catch {
    return missing('البيانات غير كافية لاختيار أفضل مسار. يلزم سجل ميداني حديث وموثوق للمصادقة والمحاسبة والعزل على المسارين لنفس الموقع.');
  }
  if (comparison.decision === 'insufficient') return comparison;
  if (comparison.at < Math.max(router.updatedAt.getTime(),site.dellAppliedAt?.getTime() ?? 0))
    return missing('تغيّر إعداد الموقع بعد القياس الميداني. أعد تأهيل المسارين.');
  const other = (await gateways()).find(row=>row.id === comparison.secondary);
  if (!other || conflicts(other, [g]) || await prisma.appFlag.findUnique({where:{key:unpairPrefix+other.id}}))
    return missing('لم تثبت هوية بوابة بديلة مستقلة ومعتمدة في السجل.');
  // Never contact another gateway by implication. Require the operator to have
  // already measured it and refuse to skip past any newer failed check.
  const last = await prisma.activityLog.findFirst({
    where:{module:'network',description:other.id,action:{in:['GATEWAY_MEASURE','GATEWAY_HEALTH','GATEWAY_PAIR','GATEWAY_UNPAIR']},createdAt:{gte:new Date(Date.now()-180000)}},
    orderBy:[{createdAt:'desc'},{id:'desc'}],select:{action:true,status:true,metadata:true},
  });
  const now = Date.now();
  const until = last?.action === 'GATEWAY_MEASURE' && last.status === 'success'
    ? receiptExpiry(last.metadata, now) : 0;
  if (until <= now) return missing('نفّذ اختبار الأداء للبوابة البديلة ' + other.name + ' أولًا ثم أعد فحص هذا الموقع.');
  const expires = Math.min(comparison.expires, checkedThrough, until,
    site.lastVerifiedAt.getTime() + 180000 - (site.lastHandshakeAgeSec ?? 180) * 1000);
  if (expires <= now) return missing('انتهت صلاحية أدلة المسارين. أعد الفحص.');
  return {...comparison, expires, secondary:other.name};
}

export async function POST(req:NextRequest) {
  if(!sameOrigin(req)) return fail('العملية متاحة من لوحة الخادم الهجين فقط.',403);
  if(await rateLimit(req,{max:20,windowMs:60000})) return fail('تمهّل ثم أعد المحاولة.',429);
  const check=await requireGlobalOperation(requirePermission('routers.manage'));
  if(!check.authorized) return check.response;
  const parsed=await parseBody(req,schema);
  if(parsed.error) return parsed.error;
  const body=parsed.data;
  try {
    if(body.action==='preflight'){
      const setup=await gatewayPreflight(!!enrollmentOrigin());
      const auth=await requireGlobalOperation(requirePermission('routers.manage'));
      if(!auth.authorized || auth.userId!==check.userId)return fail('انتهى التفويض.',403);
      await prisma.activityLog.create({data:{userId:check.userId,username:check.session.user.email||'admin',
        action:'GATEWAY_PREFLIGHT',module:'network',status:setup.complete?'success':'warning',description:'Dell'}});
      return json({setup});
    }
    const pairing=body.action==='pair'?decode(body.descriptor,body.iface,body.name,body.host):null;
    const id='id' in body?body.id:pairing!.id;
    const audit=await prisma.activityLog.create({data:{userId:check.userId,username:check.session.user.email||'admin',
      action:'GATEWAY_'+body.action.toUpperCase(),module:'network',status:'warning',
      description:id+('siteId' in body?' / '+body.siteId:'')}});
    let incomplete=false;
    const result=await exclusive(id,async()=>{
      const auth=await requireGlobalOperation(requirePermission('routers.manage'));
      if(!auth.authorized || auth.userId!==check.userId) return fail('انتهى التفويض.',403);
      if(pairing) return provision(pairing);
      const g=(await gateways()).find(item=>item.id===id);
      if(!g) return fail('البوابة غير موجودة.',404);
      if(body.action!=='unpair' && await prisma.appFlag.findUnique({where:{key:unpairPrefix+id}}))
        return fail('سحب اعتماد الوكيل معلّق. أعد محاولة السحب.');
      if(body.action==='issue' || body.action==='approve' || body.action==='cancel') {
        const result=await manageEnrollment(g,body);
        if(result && 'script' in result && result.script)
          result.script=(await import('@/server/managed-links')).disabledBootstrap(result.script);
        return result ? json(result) : fail('تحقّق من رمز المطابقة وصلاحية المهمة وإعدادات الموقع. حدّث السجل قبل إعادة المحاولة.');
      }
      if('featuresChecked' in body)return adoptPpp(g,body,auth.userId);
      if('siteId' in body) return operate(g,body,auth.userId);
      if(body.action==='measure'){
        const dbStart=performance.now();
        await prisma.$queryRaw`SELECT 1`;
        const dbMs=Number((performance.now()-dbStart).toFixed(2));
        const at=Date.now(), start=performance.now();
        let info:Awaited<ReturnType<typeof command>>|undefined;
        let outcome:Sample['outcome']='reply';
        try {
          info=await command(g,'health');
          if(!info.version||!info.dellVersion)outcome='invalid';
        } catch (error) {
          outcome=error instanceof Error && error.message==='HELPER_TIMEOUT'?'timeout':'unavailable';
        }
        const sample={source:'agent-v1',at,ms:Number((performance.now()-start).toFixed(2)),dbMs,outcome,
          rx:info?.rx,tx:info?.tx,uptime:info?.uptime,ramUsed:info?.ramUsed,ramTotal:info?.ramTotal,
          busyTicks:info?.busyTicks,totalTicks:info?.totalTicks};
        const current=await requireGlobalOperation(requirePermission('routers.manage'));
        if(!current.authorized||current.userId!==auth.userId)return fail('انتهى التفويض.',403);
        incomplete=outcome!=='reply'||!info?.recoverySupported||info.pending||info.recovery!==0||info.dellRecovery!==0||
          info.age===null||info.age>180||info.dellAge===null||info.dellAge>180;
        const checkedThrough=incomplete ? 0 : at + 1000*(180-Math.max(info?.age??180,info?.dellAge??180));
        const history=await prisma.activityLog.findMany({
          where:{action:'GATEWAY_MEASURE',module:'network',description:g.id,metadata:{not:null},
            createdAt:{gte:new Date(at-Number(body.window)*3600000)}},
          orderBy:[{createdAt:'desc'},{id:'desc'}],take:512,select:{metadata:true}});
        await prisma.activityLog.update({where:{id:audit.id},data:{metadata:JSON.stringify({...sample,checkedThrough})}});
        const summary=summarize([...history.slice(0,511).flatMap(r=>historicalSample(r.metadata)),sample]);
        const comparison=body.target ? await compareSite(g,body.target,checkedThrough) : undefined;
        return json({info,measurement:{sample,summary,truncated:history.length===512,comparison,serverTime:Date.now()},
          message:outcome==='timeout'?'انتهت مهلة أداة الفحص.':outcome!=='reply'?'تعذّر تأكيد رد موثوق للبوابة.':
          incomplete?'استجاب الوكيل. راجع المصافحتين وحالة الاستعادة.':'وصل رد موثّق من وكيل البوابة. يلزم فحص الموقع لإثبات المحاسبة.'});
      }
      if(body.action==='health'){
        const info=await command(g,'health');
        incomplete=info.dellAge===null||info.dellAge>180||info.recovery!==0 || info.dellRecovery!==0 || !info.recoverySupported || info.age===null || info.age>180;
        return json({info,message:incomplete?'وصل رد الوكيل. راجع الإصدار والمصافحة وحالة الاستعادة.':'وصل رد موثّق من الوكيل.'});
      }
      if(body.action==='rename' && body.name){
        await prisma.appFlag.update({where:{key:prefix+id},data:{value:pack({...g,name:body.name})}});
        return json({message:'حُفظ اسم البوابة.'});
      }
      if(body.action!=='unpair')return fail(stale);
      const key=unpairPrefix+id;
      const held=await prisma.$transaction(async tx=>{
        if(await tx.remoteSite.count({where:{onboardingMode:id}}))return false;
        await tx.appFlag.upsert({where:{key},create:{key,value:'pending'},update:{value:'pending'}});
        return true;
      },{isolationLevel:'Serializable'});
      if(!held)return fail('أزل سجلات المواقع أولًا.');
      const current=await requireGlobalOperation(requirePermission('routers.manage'));
      if(!current.authorized || current.userId!==auth.userId)return fail('انتهى التفويض.',403);
      await command(g,'unpair');
      await prisma.$transaction([
        prisma.appFlag.delete({where:{key:prefix+id}}),
        prisma.appFlag.delete({where:{key}}),
      ]);
      return json({message:'سُحب اعتماد الوكيل. بقي نفق Dell قائمًا.'});
    });
    await prisma.activityLog.update({where:{id:audit.id},data:{status:result.ok?(incomplete || result.status===202?'warning':'success'):'error'}});
    return result;
  } catch(err) {
    const code=err instanceof Error && /^[A-Z_]{2,40}$/.test(err.message)?err.message:'CHECK_REQUIRED';
    if(code==='PPP_PREFLIGHT')return fail('تعذّر تأكيد حالة PPP الآمن. راجع تجهيز الوكيلين وعزل الموقع ومسار العودة قبل إعادة المحاولة.');
    return fail('لم يتأكد اكتمال العملية. افحص الطرفين قبل إعادة المحاولة ('+code+').');
  }
}
