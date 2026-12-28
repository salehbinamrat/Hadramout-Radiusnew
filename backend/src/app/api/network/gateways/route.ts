import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { invalidateKey, CACHE_KEYS } from '@/server/cache/redis';
import { encryptSecret } from '@/server/crypto/secret-vault';
import { gatewayBootstrap, deriveSubnetPrefix } from '@/server/services/network/remote-site-planner';
import { command, conflicts, freshManagement, decode, endpoint, exclusive, gateways, identifier, interfaceName,
  label, matches, pack, prefix, publicKey, rememberRetirement, retiredKey, sameOrigin, type Gateway } from '@/server/services/network/gateway-registry';
import { enrollmentCommand, enrollmentPrefix, enrollmentStatus, enrollmentOrigin, manageEnrollment } from '@/server/services/network/site-enrollment';

const siteCommand=z.object({
  action:z.enum(['edit','transfer','preview','apply','suspend','rollback','revoke','attach','detach']),
  siteId:z.string().cuid(),revision:z.string().datetime(),id:identifier,authorized:z.literal(true),
  name:label.optional(),key:publicKey.optional(),destination:identifier.optional(),
  service:z.enum(['hotspot','ppp']).optional(),
  username:z.string().trim().min(1).max(120).optional(),password:z.string().min(1).max(191).optional(),
}).strict();
const schema=z.union([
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
      prisma.remoteSite.findMany({where:{onboardingMode:{startsWith:'gw_'}},orderBy:{slot:'asc'}}),
      prisma.appFlag.findMany({where:{key:{startsWith:enrollmentPrefix}}}),
      prisma.activityLog.findMany({where:{module:'network',action:{startsWith:'GATEWAY_'}},
        take:12,orderBy:{createdAt:'desc'},select:{createdAt:true,action:true,status:true,description:true}})]);
    const tasks=new Map(requests.map(row=>[row.key,row]));
    return json({registrationConfigured:!!enrollmentOrigin(),gateways:list.map(g=>({...publicGateway(g),sites:sites.filter(s=>s.onboardingMode===g.id).map(s=>({
      id:s.id,name:s.name,status:s.status,lastVerifiedAt:s.lastVerifiedAt,updatedAt:s.updatedAt,
      ip:s.tunnelIp,nas:s.nasSourceIp,kind:s.kind,key:s.wgPublicKey,existing:s.existingPeer,api:s.apiPort,
      slot:s.slot,applied:s.dellApplied,radius:s.radiusEnabled,route:s.lastReturnRouteOk,authenticated:s.lastApiReachable,
      accounting:s.lastRadiusValidated,age:s.lastHandshakeAgeSec,
      enrollment:enrollmentStatus(tasks.get(enrollmentPrefix+s.id),g,s),
      bootstrap:matches(g,s)?gatewayBootstrap({...s,kind:s.kind==='relay'?'relay':'v7'},g.public):'',
    }))})),events,standalone:process.env.RADIUSPLUS_DEPLOYMENT_MODE==='aws'});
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

async function operate(g:Gateway,body:z.infer<typeof siteCommand>) {
  const s=await prisma.remoteSite.findUnique({where:{id:body.siteId}});
  if(!s || s.onboardingMode!==g.id || !matches(g,s) || s.updatedAt.toISOString()!==body.revision) return fail(stale);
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
  if(body.action==='preview') {
    const info=await command(g,'preview',s);
    if(!s.existingPeer){
      await prisma.appFlag.upsert({where:{key:'links.preview.'+s.id},
        create:{key:'links.preview.'+s.id,value:body.revision},
        update:{value:body.revision,createdAt:new Date()}});
    }
    return json({info,message:s.existingPeer?'تطابقت هوية النظير القائم والمسارات. لم نعدّلها.':
      'فحصنا العناوين والمفاتيح والمسارات على الطرفين. راجع النطاق قبل التطبيق.'});
  }
  if(body.action==='attach'||body.action==='detach'){
    if(!s.routerId || !s.radiusEnabled || s.status!=='connected' || s.kind!=='v7'|| !s.dellApplied ||
       !s.lastVerifiedAt || !freshManagement(s) || !body.service || !(await command(g,'inspect',s)).ready)
      return fail('يلزم اتصال موثّق بالراوتر وخادم RADIUS مفعّل وفحص حديث.');
    const router=await prisma.router.findUnique({where:{id:s.routerId}});
    if(!router || router.updatedAt>s.lastVerifiedAt || !freshManagement(s)) return fail(stale);
    const marker='links.radius.'+s.id;
    const existing=await prisma.appFlag.findUnique({where:{key:marker}});
    if(existing && existing.value!==body.service) return fail('الخدمة المحددة تختلف عن الربط المسجّل.');
    if(!existing && body.action==='detach')return fail('لا يوجد مدخل تحت إدارة هذا الموقع.');
    const auth=await requireGlobalOperation(requirePermission('routers.manage'));
    if(!auth.authorized) return auth.response;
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
    const ip=moving?deriveSubnetPrefix(dest.hub)+String(s.slot):s.tunnelIp;
    const nas=moving?ip:s.nasSourceIp;
    const ok=await prisma.$transaction(async tx=>{
      const registry=await gateways(tx);
      if(moving && !registry.some(v=>v.id===dest.id)) return false;
      if(body.key&&(registry.some(v=>v.public===body.key)||
        await tx.appFlag.findUnique({where:{key:retiredKey(s.id,body.key)}})))return false;
      if(await tx.remoteSite.findFirst({where:{id:{not:s.id},OR:[{tunnelIp:{in:[ip,nas]}},{nasSourceIp:{in:[ip,nas]}},
        ...(body.key?[{wgPublicKey:body.key}]:[])]}})) return false;
      if([dest.hub,dest.dell].includes(ip)||await tx.router.findFirst({where:{...(s.routerId&&{id:{not:s.routerId}}),
        OR:[{nasname:nas},{ipAddress:nas}]}})) return false;
      if(s.routerId){
        if(moving && await tx.radacct.findFirst({where:{nasipaddress:s.nasSourceIp}})) return false;
        await tx.router.update({where:{id:s.routerId,authMode:'local',nasname:s.nasSourceIp,ipAddress:s.nasSourceIp},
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
    const ticket=await prisma.appFlag.deleteMany({where:{key:'links.preview.'+s.id,value:body.revision,
      createdAt:{gte:new Date(Date.now()-300000)}}});
    if(ticket.count!==1) return fail('أعد معاينة هذا الإصدار قبل التطبيق خلال خمس دقائق.');
  }
  // Reserve the exact revision before I/O. On timeout a visible recovery state blocks
  // key/address changes and deletion until re-apply or scoped removal succeeds.
  if(!s.wgPublicKey)return fail('أكمل تسجيل مفتاح الموقع أولًا.');
  // A timeout after either host has removed the peer must not allow re-applying the retired key.
  const hold={where,data:{...blank,status:'recovering'}};
  const held=body.action==='revoke'?await prisma.$transaction(async tx=>{
    const locked=await tx.remoteSite.update(hold);
    await rememberRetirement(tx,s.id,s.wgPublicKey!);
    return locked;
  }):await prisma.remoteSite.update(hold);
  await command(g,body.action,s);
  const active=body.action==='apply';
  await prisma.remoteSite.update({where:{id:s.id,updatedAt:held.updatedAt},data:{
    dellApplied:active,dellAppliedAt:active?new Date():null,status:active?'configured':body.action==='revoke'?'revoked':'suspended'}});
  if(body.action==='revoke')return json({message:'سُحب الربط. يتطلب تسجيل الموقع من جديد مفتاحًا مختلفًا.'});
  return json({message:active?'طُبّقت قواعد الإدارة على الطرفين. افحص الاتصال الآن.':'أزيلت إضافات الموقع عن الطرفين. بقي السجل محفوظًا.'});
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
      if(body.action==='issue' || body.action==='approve' || body.action==='cancel') {
        const result=await manageEnrollment(g,body);
        return result ? json(result) : fail('تحقّق من رمز المطابقة وصلاحية المهمة وإعدادات الموقع. حدّث السجل قبل إعادة المحاولة.');
      }
      if('siteId' in body) return operate(g,body);
      if(body.action==='health'){
        const info=await command(g,'health');
        incomplete=info.recovery!==0 || info.dellRecovery!==0 || !info.version;
        return json({info,message:incomplete?'وصل رد الوكيل. راجع حالة الاستعادة.':'وصل رد موثّق من الوكيل.'});
      }
      if(body.action==='rename' && body.name){
        await prisma.appFlag.update({where:{key:prefix+id},data:{value:pack({...g,name:body.name})}});
        return json({message:'حُفظ اسم البوابة.'});
      }
      if(body.action!=='unpair'||await prisma.remoteSite.count({where:{onboardingMode:id}})) return fail('أزل سجلات المواقع أولًا.');
      await command(g,'unpair');
      await prisma.appFlag.delete({where:{key:prefix+id}});
      return json({message:'سُحب اعتماد الوكيل. بقي نفق Dell قائمًا.'});
    });
    await prisma.activityLog.update({where:{id:audit.id},data:{status:result.ok?(incomplete?'warning':'success'):'error'}});
    return result;
  } catch(err) {
    const code=err instanceof Error && /^[A-Z_]{2,40}$/.test(err.message)?err.message:'CHECK_REQUIRED';
    return fail('لم يتأكد اكتمال العملية. افحص الطرفين قبل إعادة المحاولة ('+code+').');
  }
}
