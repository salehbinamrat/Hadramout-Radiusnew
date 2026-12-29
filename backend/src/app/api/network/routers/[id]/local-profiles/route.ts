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
import {pathIssue,directConnection,safeNasKey} from '@/server/services/network/direct-radius';
import {radiusServerAddress} from '@/server/network/radius-endpoint';
import {prepareLanRadius} from '@/server/services/radius/freeradius.service';
import {withRouterDeadline} from '@/server/services/mikrotik/transport';
import {applyLan,assertCurrent,checkSelection,choices,inspectLan,restoreLan,reviewLan,LanIssue,
  type LanBinding,type LanChange,type LanState,type Talk} from '@/server/services/mikrotik/local-hotspot';

const schema=z.discriminatedUnion('action',[
  z.object({action:z.literal('preview')}).strict(),
  z.object({action:z.literal('apply'),operation:z.string().uuid(),approved:z.literal(true),
    externalConfirmed:z.literal(true).optional(),confirmPpp:z.literal(true).optional(),
    selected:z.array(z.string().regex(/^\*[A-Fa-f0-9]{1,16}$/)).max(32)}).strict(),
  z.object({action:z.literal('review'),operation:z.string().uuid()}).strict(),
  z.object({action:z.literal('rollback'),operation:z.string().uuid(),approved:z.literal(true)}).strict(),
]);
const errors:Record<string,string>={
  ACCESS:'تعذّر التحقق من API-SSL على 8729. راجع الشهادة وحساب الإدارة وصلاحياته.',
  PPP_READ:'تعذّرت قراءة إعدادات PPP AAA. لم نعتمد أي إعداد افتراضي.',
  PPP_SCOPE:'يلزم تأكيد الأثر العام على كل خدمات PPP قبل التطبيق.',
  LOCAL_SERVER:'راجع وجهة الراديوس المحلية واحتمال استخدام User Manager. لن نعطّلها.',
  READ:'تعذّرت قراءة إعدادات الخدمة كاملة. راجع صلاحية القراءة وإصدار RouterOS.',
  SOURCE:'يجب أن يظهر مصدر NAS مرة واحدة على عنوان صالح ومفعّل في الراوتر. راجع العنوان قبل الربط.',
  EMPTY:'لا يوجد بروفايل مرتبط بخادم Hotspot على هذا الراوتر.',
  CONFLICT:'توجد وجهة راديوس متعارضة. راجعها في WinBox. لم نستبدل إعدادك.',
  SELECTION:'اختر من البروفايلات المعروضة فقط، بحد أقصى 32 بروفايلًا.',
  SCOPE:'توجد بروفايلات تستخدم الراديوس خارج اختيارك. راجعها قبل إضافة أول وجهة.',
  SECRET:'راجع سر NAS المشترك في إعدادات الراوتر قبل التفعيل.',
  STALE:'تغيّرت الإعدادات أو انتهت المعاينة. أعد قراءة البروفايلات.',
  SYNC:'لم تتأكد مزامنة FreeRADIUS. راجع أداة المزامنة ثم أعد المحاولة.',
  LEGACY:'حدّث أداة مزامنة NAS على الخادم لدعم التحقق من الجدار قبل التفعيل.',
  PATH:'مسار الراوتر غير معتمد في جدار الخادم. راجع الواجهة ومصدر NAS وعنوان الخدمة.',
  PENDING:'توجد عملية ربط لم يتأكد اكتمالها. على منفّذها مراجعتها أولًا من صفحة الراوتر.',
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
  let sealed:string|undefined;
  let api:RouterOSAPI|undefined;
  const closeRouter=async()=>{
    const client=api;
    api=undefined;
    try{if(client)await withRouterDeadline(Promise.resolve(client.close()),1000)}catch{/* socket already closed */}
  };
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
        // A database timeout can follow a committed final update. Never undo
        // that result if the operation is no longer ours to complete.
        (claimed&&!await prisma.routerProvision.findFirst({where:{id:claimed,routerId:id,intent,actorId,state:'LAN_RUNNING'},
          select:{id:true}}))||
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
    const operation=request.operation;
    const states=request.action==='apply'?['LAN_PREVIEW']:
      request.action==='review'?['LAN_REVIEW','LAN_RUNNING']:['LAN_APPLIED','LAN_RECOVERABLE'];
    const where={...owner,id:operation,state:{in:states},expiresAt:{gt:new Date()}};
    const record=await prisma.routerProvision.findFirst({where});
    if(!record?.snapshot)throw new LanIssue('STALE');
    expires=record.expiresAt.getTime();
    const snapshot=JSON.parse(decryptSecret(record.snapshot));
    // A pre-checkpoint interruption can only be closed if it still matches
    // the original preview. It cannot grant permission to remove anything.
    const saved:LanChange=snapshot.binding?{before:snapshot,after:snapshot,selected:[]}:snapshot;
    const before:LanState=saved.before;
    if([before,saved.after].some(state=>JSON.stringify(state?.binding)!==JSON.stringify(binding)))
      throw new LanIssue('STALE');
    const match={...where,state:record.state,snapshot:record.snapshot};
    if(request.action==='review'){
      const state=await reviewLan(await connect(),saved);
      await guard();
      const reviewed=await prisma.routerProvision.updateMany({where:{...match,expiresAt:{gt:new Date()}},
        data:{state,...(state==='LAN_RESTORED'&&{snapshot:null})}});
      if(reviewed.count!==1)throw new LanIssue('STALE');
      return reply({state,operation,message:state==='LAN_RESTORED'?
        'طابقت الإعدادات الحالة الأصلية. أُغلقت المراجعة دون كتابة على الراوتر.':
        'طابقت الإعدادات آخر خطوة مؤكدة. يمكنك استعادة الحالة الأصلية بعد التأكيد. لم نغيّر الراوتر.'});
    }
    let ingress:string|undefined;
    if(request.action==='apply'){
      if(Boolean(before.ppp)!==Boolean(request.confirmPpp))throw new LanIssue('PPP_SCOPE');
      checkSelection(before,request.selected);
      if(!before.entry&&!safeNasKey(decryptSecret(router.secret)))throw new LanIssue('SECRET');
    }
    // Do not stack changes over an unresolved operation, even from a second
    // administrator. Reviews and restoration never provision a NAS or firewall.
    const pending=await prisma.routerProvision.findFirst({where:{routerId:id,intent,
      state:{in:['LAN_RUNNING','LAN_REVIEW','LAN_RECOVERABLE']},expiresAt:{gt:new Date()}},
      orderBy:{updatedAt:'desc'},select:{id:true}});
    if(pending&&pending.id!==operation)throw new LanIssue('PENDING');
    if(request.action==='apply'){
      // The NAS helper can outlive a RouterOS idle timeout. Release the
      // inspection socket and establish fresh trusted TLS after sync.
      await assertCurrent(await connect(),before);
      await closeRouter();
      await guard();
      try{ingress=await prepareLanRadius(binding.source,binding.server)}
      catch{throw new LanIssue('SYNC')}
      if(ingress==='legacy')throw new LanIssue('LEGACY');
      if(ingress!=='verified'&&ingress!=='external')throw new LanIssue('PATH');
      if(ingress==='external'&&!request.externalConfirmed)
        return reply({state:'EXTERNAL',message:'لم تؤكد أداة الخادم قاعدة الجدار. فعّل ربط UFW الموثوق أو أكّد أن مسؤول الشبكة سمح لهذا المصدر وحده على UDP 1812 و1813.'});
    }
    const talk=await connect();
    await assertCurrent(talk,saved.after);
    // The original, short approval expiry remains in guard(). Only the
    // encrypted recovery record survives for a day. Undo never renews it.
    sealed=request.action==='apply'?encryptSecret(JSON.stringify({...saved,selected:request.selected})):record.snapshot;
    await guard();
    const taken=await prisma.routerProvision.updateMany({where:{...match,expiresAt:{gt:new Date()}},
      data:{state:'LAN_RUNNING',snapshot:sealed,...(request.action==='apply'&&{expiresAt:new Date(Date.now()+86400000)})}});
    if(taken.count!==1)throw new LanIssue('STALE');
    claimed=operation;
    const persist=async(state:string,change?:LanChange)=>{
      const next=change?encryptSecret(JSON.stringify(change)):null;
      await guard();
      const result=await prisma.routerProvision.updateMany({
        where:{...owner,id:operation,state:'LAN_RUNNING',snapshot:sealed,expiresAt:{gt:new Date()}},
        data:{state,snapshot:next}});
      if(result.count!==1)throw new LanIssue('STALE');
      sealed=next??undefined;
    };
    const checkpoint=(change:LanChange)=>persist('LAN_RUNNING',change);
    if(request.action==='rollback'){
      await restoreLan(talk,saved,guard,checkpoint);
      await persist('LAN_RESTORED');
      return reply({state:'LAN_RESTORED',message:'استعدنا إعدادات الخدمة والوجهة السابقة. بقي تسجيل الراوتر على الخادم.'});
    }
    const changed=await applyLan(talk,before,request.selected,()=>decryptSecret(router.secret),guard,async change=>{
      const kept=change.before===change.after;
      await persist(kept?'LAN_KEPT':'LAN_APPLIED',kept?undefined:change);
    },checkpoint);
    return reply({state:changed?'LAN_APPLIED':'LAN_KEPT',operation:request.operation,ingress,
      message:changed?'تأكد حفظ الوجهة وإعدادات الخدمة. جرّب دخولًا من الراوتر للتحقق من المصادقة والمحاسبة.':
        'إعداد الراوتر مطابق. لم نكرر الكتابة. جرّب دخولًا من الراوتر للتحقق من المصادقة والمحاسبة.'});
  }catch(err){
    const code=err instanceof LanIssue?err.message:claimed?'REVIEW':'READ';
    if(claimed)await prisma.routerProvision.updateMany({where:{id:claimed,actorId,routerId:id,intent,state:'LAN_RUNNING',snapshot:sealed},
      data:code==='RESTORED'?{state:'LAN_RESTORED',snapshot:null}:{state:'LAN_REVIEW'}}).catch(()=>{});
    return reply({error:errors[code]||errors.REVIEW},409);
  }finally{
    await closeRouter();
    await releaseCronLock(key,token);
  }
}
