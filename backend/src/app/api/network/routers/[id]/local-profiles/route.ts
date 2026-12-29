import {randomUUID} from 'node:crypto';
import type {NextRequest} from 'next/server';
import {RouterOSAPI} from 'node-routeros';
import {z} from 'zod';
import {prisma} from '@/server/db/client';
import {requirePermission} from '@/server/middleware/api-auth';
import {requireRouterOperation} from '@/server/middleware/operation-access';
import {rateLimit,RateLimitPresets} from '@/server/middleware/rate-limit';
import {acquireCronLock,releaseCronLock} from '@/server/services/cron-lock.service';
import {decryptSecret,encryptSecret} from '@/server/crypto/secret-vault';
import {pathIssue,directConnection} from '@/server/services/network/direct-radius';
import {radiusServerAddress} from '@/server/network/radius-endpoint';
import {prepareLanRadius} from '@/server/services/radius/freeradius.service';
import {withRouterDeadline} from '@/server/services/mikrotik/transport';
import {applyLan,checkSelection,choices,inspectLan,restoreLan,LanIssue,
  type LanBinding,type LanChange,type LanState,type Talk} from '@/server/services/mikrotik/local-hotspot';

const schema=z.discriminatedUnion('action',[
  z.object({action:z.literal('preview')}).strict(),
  z.object({action:z.literal('apply'),operation:z.string().uuid(),approved:z.literal(true),
    externalConfirmed:z.literal(true).optional(),confirmPpp:z.literal(true).optional(),
    selected:z.array(z.string().regex(/^\*[A-Fa-f0-9]{1,16}$/)).max(32)}).strict(),
  z.object({action:z.literal('rollback'),operation:z.string().uuid(),approved:z.literal(true)}).strict(),
]);
const errors:Record<string,string>={
  ACCESS:'تعذّر التحقق من API-SSL على 8729. راجع الشهادة وحساب الإدارة وصلاحياته.',
  PPP_READ:'تعذّرت قراءة إعدادات PPP AAA. لم نعتمد أي إعداد افتراضي.',
  PPP_SCOPE:'يلزم تأكيد الأثر العام على كل خدمات PPP قبل التطبيق.',
  LOCAL_SERVER:'راجع وجهة الراديوس المحلية واحتمال استخدام User Manager. لن نعطّلها.',
  READ:'تعذّرت قراءة إعدادات الخدمة كاملة. راجع صلاحية القراءة وإصدار RouterOS.',
  SOURCE:'مصدر NAS المسجّل غير مفعّل على هذا الراوتر. راجع العنوان قبل الربط.',
  EMPTY:'لا يوجد بروفايل مرتبط بخادم Hotspot على هذا الراوتر.',
  CONFLICT:'توجد وجهة راديوس متعارضة. راجعها في WinBox. لم نستبدل إعدادك.',
  SELECTION:'اختر من البروفايلات المعروضة فقط، بحد أقصى 32 بروفايلًا.',
  SCOPE:'توجد بروفايلات تستخدم الراديوس خارج اختيارك. راجعها قبل إضافة أول وجهة.',
  SECRET:'راجع سر NAS المشترك في إعدادات الراوتر قبل التفعيل.',
  STALE:'تغيّرت الإعدادات أو انتهت المعاينة. أعد قراءة البروفايلات.',
  SYNC:'لم تتأكد مزامنة FreeRADIUS. راجع أداة المزامنة ثم أعد المحاولة.',
  LEGACY:'حدّث أداة مزامنة NAS على الخادم لدعم التحقق من الجدار قبل التفعيل.',
  PATH:'مسار الراوتر غير معتمد في جدار الخادم. راجع الواجهة ومصدر NAS وعنوان الخدمة.',
  RESTORED:'تعذّر إتمام الربط. تأكدنا من عودة إعدادات الراوتر إلى حالتها السابقة.',
  REVIEW:'تعذّر تأكيد حالة الجهاز. راجع الوجهة والبروفايلات في WinBox قبل أي محاولة أخرى.',
};
function reply(data:object,status=200){
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
}
const intent='local-hotspot';
export async function POST(req:NextRequest,{params}:{params:Promise<{id:string}>}){
  const permission=()=>requireRouterOperation(requirePermission('routers.manage'),params);
  const auth=await permission();
  if(!auth.authorized)return auth.response;
  if(!auth.isGlobal||req.headers.get('origin')!==new URL(process.env.NEXTAUTH_URL||req.url).origin||
    ![null,'same-origin'].includes(req.headers.get('sec-fetch-site')))
    return reply({error:'الربط المحلي متاح للمدير العام من لوحة النظام نفسها.'},403);
  if(await rateLimit(req,RateLimitPresets.strict))return reply({error:'انتظر قليلًا ثم أعد المحاولة.'},429);
  const parsed=schema.safeParse(await req.json().catch(()=>null));
  const {id}=await params;
  if(!parsed.success||!/^[a-zA-Z0-9_-]{1,64}$/.test(id))return reply({error:'راجع اختيار الراوتر والبروفايلات.'},400);
  const request=parsed.data;
  const key='direct-radius:'+id;
  const token=await acquireCronLock(key,300000);
  if(!token)return reply({error:'هناك إعداد قيد التنفيذ لهذا الراوتر.'},409);
  const actorId=auth.userId;
  let claimed:string|undefined;
  let api:RouterOSAPI|undefined;
  try{
    const router=await prisma.router.findUnique({where:{id},include:{connection:true,remoteSites:{select:{id:true}}}});
    const c=router?.connection;
    // Existing standalone NAS can use its saved account over verified TLS.
    // Do not silently fall back to its historical plaintext management port.
    if(!router||router.id!==id||router.type!=='mikrotik'||!router.isActive||router.authMode!=='radius'||
        router.remoteSites.length||router.vpnClientId||!router.username||!router.password||router.ports!==1812||
        (c&&(!c.managed||router.port!==8729||!c.syncedAt||!['LAN_DIRECT','PRIVATE_ROUTED'].includes(c.method)||
          !['hotspot','ppp','both'].includes(c.service)||
          c.source!==router.nasname||c.backupIp||c.accountingPort!==1813)))
      return reply({error:'يلزم راوتر محلي نشط بحساب إدارة ووجهة راديوس واحدة ومنافذ الراديوس القياسية.'},409);
    const binding:LanBinding={routerId:id,source:router.nasname,server:c?.serverIp??radiusServerAddress(),
      host:router.ipAddress,...(c?.service==='ppp'||c?.service==='both'?{service:c.service}:{}),revision:c?.revision??0,stamp:router.updatedAt.toISOString()};
    const config=directConnection.safeParse({method:c?.method??'LAN_DIRECT',serverIp:binding.server,service:binding.service??'hotspot'});
    if(!config.success)return reply({error:'تعذّر اختيار عنوان الخدمة المحلي. راجع RADIUS_SERVER_IP.'},409);
    const issue=await pathIssue(config.data,binding.host,binding.source,router.coaPort);
    if(issue)return reply({error:issue},409);
    let expires=Date.now()+300000;
    const guard=async()=>{
      const grant=await permission();
      if(!grant.authorized||!grant.isGlobal||grant.userId!==actorId||Date.now()>=expires||
        !await prisma.router.findFirst({where:{id,updatedAt:router.updatedAt,isActive:true,authMode:'radius',
          connection:c?{is:{revision:c.revision}}:null,remoteSites:{none:{}},vpnClientId:null},select:{id:true}})||
        !await prisma.cronLock.findFirst({where:{jobKey:key,ownerToken:token,expiresAt:{gt:new Date(Date.now()+10000)}}}))
        throw new LanIssue('STALE');
    };
    const connect=async():Promise<Talk>=>{
      await guard();
      try{
        const client=new RouterOSAPI({host:binding.host,port:8729,user:router.username!,
          password:decryptSecret(router.password!),tls:{rejectUnauthorized:true},timeout:5});
        api=client;
        let broken=false;
        client.on('error',()=>{broken=true});
        await withRouterDeadline(client.connect());
        return async(path,args)=>{
          if(broken)throw new LanIssue('ACCESS');
          return withRouterDeadline(client.write(path,args),7500,()=>{broken=true});
        };
      }catch{throw new LanIssue('ACCESS')}
    };
    const owner={actorId,routerId:id,intent};
    if(request.action==='preview'){
      const talk=await connect();
      const before=await inspectLan(talk,binding);
      const [resource]=await talk('/system/resource/print',['=.proplist=version']).catch(()=>[]);
      const version=resource?.version?.match(/^\d+(?:\.\d+){1,3}\b/)?.[0]??null;
      const [incoming]=await talk('/radius/incoming/print',['=.proplist=accept,port']).catch(()=>[]);
      const port=Number(incoming?.port);
      const disconnect=Number.isInteger(port)&&port>0&&port<65536&&['yes','no','true','false'].includes(incoming.accept)?
        {port,enabled:['true','yes'].includes(incoming.accept),expected:router.coaPort}:null;
      await guard();
      // The per-router lock serializes retries. Only reuse an unchanged, still
      // valid preview belonging to this operator. Never extend its approval window.
      const previous=await prisma.routerProvision.findFirst({where:{...owner,state:'LAN_PREVIEW',
        expiresAt:{gt:new Date(Date.now()+30000)}},orderBy:{createdAt:'desc'}});
      const serialized=JSON.stringify(before);
      let operation=previous?.id;
      if(!previous?.snapshot||decryptSecret(previous.snapshot)!==serialized){
        operation=randomUUID();
        await prisma.routerProvision.create({data:{...owner,id:operation,state:'LAN_PREVIEW',
          snapshot:encryptSecret(serialized),expiresAt:new Date(expires)}});
      }
      return reply({operation,identity:before.identity,server:binding.server,source:binding.source,
        existing:!!before.entry,profiles:choices(before),ppp:before.ppp,version,disconnect});
    }
    const rollback=request.action==='rollback';
    const where={...owner,id:request.operation,state:rollback?'LAN_APPLIED':'LAN_PREVIEW',expiresAt:{gt:new Date()}};
    const record=await prisma.routerProvision.findFirst({where});
    if(!record?.snapshot)throw new LanIssue('STALE');
    expires=record.expiresAt.getTime();
    const snapshot=JSON.parse(decryptSecret(record.snapshot));
    const before:LanState=rollback?snapshot.after:snapshot;
    if(JSON.stringify(before.binding)!==JSON.stringify(binding))throw new LanIssue('STALE');
    await guard();
    let ingress:string|undefined;
    if(request.action==='apply'){
      if(Boolean(before.ppp)!==Boolean(request.confirmPpp))throw new LanIssue('PPP_SCOPE');
      checkSelection(before,request.selected);
      try{ingress=await prepareLanRadius(binding.source,binding.server)}
      catch{throw new LanIssue('SYNC')}
      if(ingress==='legacy')throw new LanIssue('LEGACY');
      if(ingress!=='verified'&&ingress!=='external')throw new LanIssue('PATH');
      if(ingress==='external'&&!request.externalConfirmed)
        return reply({state:'EXTERNAL',message:'لم تؤكد أداة الخادم قاعدة الجدار. فعّل ربط UFW الموثوق أو أكّد أن مسؤول الشبكة سمح لهذا المصدر وحده على UDP 1812 و1813.'});
    }
    const talk=await connect();
    const taken=await prisma.routerProvision.updateMany({where:{...where,expiresAt:{gt:new Date()}},data:{state:'LAN_RUNNING'}});
    if(taken.count!==1)throw new LanIssue('STALE');
    claimed=request.operation;
    if(request.action==='rollback'){
      await restoreLan(talk,snapshot as LanChange,guard);
      await prisma.routerProvision.update({where:{id:claimed},data:{state:'LAN_RESTORED',snapshot:null}});
      return reply({state:'LAN_RESTORED',message:'استعدنا إعدادات الخدمة والوجهة السابقة. بقي تسجيل الراوتر على الخادم.'});
    }
    const changed=await applyLan(talk,before,request.selected,()=>decryptSecret(router.secret),guard,async change=>{
      const kept=JSON.stringify(change.before)===JSON.stringify(change.after);
      await prisma.routerProvision.update({where:{id:request.operation},data:{
        state:kept?'LAN_KEPT':'LAN_APPLIED',snapshot:kept?null:encryptSecret(JSON.stringify(change)),
        expiresAt:new Date(Date.now()+86400000)}});
    });
    return reply({state:changed?'LAN_APPLIED':'LAN_KEPT',operation:request.operation,ingress,
      message:changed?'تأكد حفظ الوجهة وإعدادات الخدمة. جرّب دخولًا من الراوتر للتحقق من المصادقة والمحاسبة.':
        'إعداد الراوتر مطابق. لم نكرر الكتابة. جرّب دخولًا من الراوتر للتحقق من المصادقة والمحاسبة.'});
  }catch(err){
    const code=err instanceof LanIssue?err.message:claimed?'REVIEW':'READ';
    if(claimed)await prisma.routerProvision.updateMany({where:{id:claimed,state:'LAN_RUNNING'},
      data:{state:code==='RESTORED'?'LAN_RESTORED':'LAN_REVIEW'}}).catch(()=>{});
    return reply({error:errors[code]||errors.REVIEW},409);
  }finally{
    try{if(api)await withRouterDeadline(Promise.resolve(api.close()),1000)}catch{/* socket already closed */}
    await releaseCronLock(key,token);
  }
}
