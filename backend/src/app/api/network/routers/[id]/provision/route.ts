import {randomUUID} from 'node:crypto';
import type {NextRequest} from 'next/server';
import {z} from 'zod';
import {prisma} from '@/server/db/client';
import {requirePermission} from '@/server/middleware/api-auth';
import {requireRouterOperation} from '@/server/middleware/operation-access';
import {rateLimit,RateLimitPresets} from '@/server/middleware/rate-limit';
import {encryptSecret,decryptSecret} from '@/server/crypto/secret-vault';
import {provisionDirect,type DeviceSnapshot} from '@/server/services/mikrotik/direct-provision';
import {directConnection,pathIssue} from '@/server/services/network/direct-radius';
import {acquireCronLock,releaseCronLock} from '@/server/services/cron-lock.service';
import {reloadFreeRadius} from '@/server/services/radius/freeradius.service';
import {CACHE_KEYS,invalidateKey} from '@/server/cache/redis';

const schema=z.object({action:z.enum(['preview','apply','rollback','cancel','sync']),
  operation:z.string().uuid().optional(),approved:z.boolean().optional()}).strict();
function reply(data:object,status=200){
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
}
export async function POST(req:NextRequest,{params}:{params:Promise<{id:string}>}){
  const check=()=>requireRouterOperation(requirePermission('routers.manage'),params);
  const auth=await check();
  if(!auth.authorized)return auth.response;
  if(!auth.isGlobal || req.headers.get('origin')!==new URL(process.env.NEXTAUTH_URL||req.url).origin ||
      !['same-origin',null].includes(req.headers.get('sec-fetch-site')))
    return reply({error:'يلزم تفويض المدير العام من لوحة النظام نفسها.'},403);
  if(await rateLimit(req,RateLimitPresets.strict))return reply({error:'انتظر قبل إعادة المحاولة.'},429);
  const parsed=schema.safeParse(await req.json().catch(()=>null));
  if(!parsed.success)return reply({error:'راجع العملية.'},400);
  const {action,operation,approved}=parsed.data;
  if((action!=='preview'&&action!=='cancel'&&!approved) ||
    (action!=='preview'&&action!=='sync'&&!operation))return reply({error:'اعتمد المعاينة المحددة أولاً.'},400);
  const {id}=await params;
  if(!/^[a-f0-9-]{36}$/.test(id))return reply({error:'يلزم سجل ربط مباشر.'},409);
  const key='direct-radius:'+id;
  const token=await acquireCronLock(key,120000);
  if(!token)return reply({error:'انتظر انتهاء العملية الحالية.'},409);
  const actorId=auth.userId;
  let claimed:string|undefined;
  try{
    const current=await prisma.router.findUnique({where:{id},include:{connection:true}});
    const c=current?.connection;
    if(!current||!c||c.source!==current.nasname||!current.isActive||current.authMode!=='radius')
      return reply({error:'راجع هوية الراوتر وتفعيل RADIUS.'},409);
    const authorize=async()=>{
      const grant=await check();
      if(!grant.authorized||!grant.isGlobal||grant.userId!==actorId||
        !await prisma.router.findFirst({where:{id,updatedAt:current.updatedAt,connection:{is:{revision:c.revision}},remoteSites:{none:{}}},select:{id:true}})||
        !await prisma.cronLock.findFirst({where:{jobKey:key,ownerToken:token,expiresAt:{gt:new Date(Date.now()+10000)}}}))
        throw Error('STALE');
    };
    const where={id:operation,routerId:id,actorId,expiresAt:{gt:new Date()},state:action==='rollback'?'APPLIED':'PREVIEW'};
    if(action==='cancel'){
      const cancelled=await prisma.routerProvision.updateMany({where,data:{state:'CANCELLED',snapshot:null}});
      return cancelled.count?reply({message:'أُلغيت المعاينة دون كتابة.'}):reply({error:'انتهت صلاحية المعاينة.'},409);
    }
    const config=directConnection.parse({method:c.method,service:c.service,serverIp:c.serverIp,
      authPort:current.ports,accountingPort:c.accountingPort,backupIp:c.backupIp||undefined,sharedBackupConfirmed:true});
    const issue=await pathIssue(config,current.ipAddress,current.nasname,current.coaPort);
    if(issue)return reply({error:issue},409);
    const prior=operation?await prisma.routerProvision.findFirst({where}):null;
    if(action!=='preview'&&action!=='sync'&&!prior?.snapshot)
      return reply({error:'المعاينة منتهية أو استُخدمت. افحص الحالة من جديد.'},409);
    await authorize();
    const operationId=randomUUID();
    const expiresAt=new Date(Date.now()+300000);
    if(prior && (action==='apply'||action==='rollback')){
      const taken=await prisma.routerProvision.updateMany({where,data:{state:'CLAIMED'}});
      if(taken.count!==1)return reply({error:'تغيرت العملية.'},409);
    }
    await prisma.routerProvision.create({data:{id:operationId,routerId:id,actorId,intent:action,state:'RUNNING',expiresAt}});
    claimed=operationId;
    if(action==='sync'){
      if(c.syncedAt)throw Error('SYNCED');
      await authorize();
      await reloadFreeRadius();
      await prisma.routerConnection.update({where:{routerId:id,revision:c.revision},data:{syncedAt:new Date()}});
      await prisma.routerProvision.update({where:{id:operationId},data:{state:'SYNCED'}});
      await invalidateKey(CACHE_KEYS.routers);
      return reply({message:'اكتملت مزامنة ملف العملاء. اختبر كرتًا للتحقق من المصادقة.'});
    }
    const expected:DeviceSnapshot|null=prior?.snapshot?JSON.parse(decryptSecret(prior.snapshot)):null;
    const snapshot=await provisionDirect({...current,connection:c},action,expected,async()=>{
      if(!prior || prior.expiresAt<=new Date())throw Error('EXPIRED');
      await authorize();
    });
    const keep=action==='preview'&&!!snapshot.entry;
    const state=keep?'KEPT':action==='preview'?'PREVIEW':action==='apply'?'APPLIED':'RESTORED';
    await prisma.routerProvision.update({where:{id:operationId},data:{
      state,snapshot:encryptSecret(JSON.stringify(snapshot)),
      expiresAt:action==='apply'?new Date(Date.now()+86400000):expiresAt,
    }});
    return reply({operation:operationId,state,source:c.source,server:c.serverIp,service:c.service,
      message:keep?'الوجهة المدارة موجودة. احتفظنا بها دون كتابة. لم نختبر تطابق السر.':
        action==='preview'?'لا توجد وجهة متعارضة. ستضاف وجهة RADIUS واحدة. لا يتغير إعداد ملفات الخدمة أو الجدار أو المسارات.':
        action==='apply'?'تأكد وجود الوجهة. راجع استخدام الراديوس بملف الخدمة واختبر كرتًا قبل اعتماد الربط.':
        'تأكدت إزالة الوجهة التي أنشأتها هذه العملية فقط.'});
  }catch{
    if(claimed)await prisma.routerProvision.updateMany({where:{id:claimed,state:'RUNNING'},data:{state:'REVIEW'}}).catch(()=>{});
    return reply({error:'تعذر تأكيد العملية. راجع الشهادة والمدخلات المتعارضة وحالة الجهاز قبل المحاولة. لا تكرر الكتابة دون فحص.'},409);
  }finally{await releaseCronLock(key,token)}
}
