import { Prisma } from '@prisma/client';
import type { OperatorScope } from '../auth/tenant-scope';
import { prisma } from '../db/client';
import { voucherInputError } from './voucher-deletion';

// Use a dedicated state namespace. The general purpose external task processor
// only leases PENDING tasks and must never send these disconnects.
type Tx = Prisma.TransactionClient;
const kind = { entityType:'retired_voucher', operation:'verify_disconnect' };
const key = (entityId:string) => ({entityType_entityId_operation:{...kind,entityId}});
type Target = {id:string; fingerprint:string; router:string|null};
type Detail = {targets:Target[]; first?:string; receipt?:string; overflow?:boolean};
type Evidence = Target & {voucherId:string; receipt:Date|null; ended:number; live:number};
const scopeOf = (row:Evidence):Target => ({id:row.id,fingerprint:row.fingerprint,router:row.router});
const limit = 5;
const lease = 120_000;
const conflict = () => voucherInputError('تغيّرت حالة طلب الفصل. حدّث القائمة.', 'CONFLICT');

// Identity is immutable across receipts. Never store codes, IP addresses or
// client identifiers in the task. A missing/ambiguous NAS is never proof of Stop.
async function evidence(tx:Tx,ids:string[],targets:Target[]=[]) {
  const history = targets.length ? Prisma.sql`OR a.radacctid IN (${Prisma.join(targets.map(t=>BigInt(t.id)))})` : Prisma.empty;
  return tx.$queryRaw<Evidence[]>`SELECT v.id AS voucherId, CAST(a.radacctid AS CHAR) AS id,
    SHA2(JSON_ARRAY(a.acctuniqueid,a.acctsessionid,a.nasipaddress,a.acctstarttime),256) AS fingerprint,
    a.receivedAt AS receipt, a.acctstoptime IS NULL AS live,
    (SELECT MIN(n.id) FROM nas n WHERE (n.nasname=a.nasipaddress OR n.ipAddress=a.nasipaddress)
      AND n.authMode='radius' AND n.isActive=1
      AND NOT EXISTS (SELECT 1 FROM nas d WHERE d.id<>n.id AND (d.nasname=a.nasipaddress OR d.ipAddress=a.nasipaddress))
      AND EXISTS (SELECT 1 FROM voucher_nas_access av WHERE av.voucherId=v.id AND av.routerId=n.id)) AS router,
    (BINARY a.username=BINARY v.code AND a.acctstarttime>=v.createdAt
     AND a.acctstoptime BETWEEN a.acctstarttime AND UTC_TIMESTAMP(3)
     AND a.acctstoptime>=TIMESTAMPADD(MICROSECOND,-MICROSECOND(v.retired_at),v.retired_at)
     AND (a.acctupdatetime IS NULL OR a.acctupdatetime BETWEEN a.acctstarttime AND a.acctstoptime)
     AND a.receivedAt IS NOT NULL AND a.acctuniqueid<>'' AND a.acctsessionid<>''
     AND a.acctsessionid NOT LIKE 'hs-sync-%' AND a.acctsessionid NOT LIKE 'mt-sync-%'
     AND a.acctterminatecause NOT IN ('','NAS-Reboot','NAS-Reboot-Cleanup','Stale-Session-Cleanup','Session-Timeout-Cron')
     AND NOT EXISTS (SELECT 1 FROM pppoe_users p WHERE p.username=v.code)) AS ended
    FROM hotspot_vouchers v JOIN radacct a ON a.username=v.code
    WHERE v.id IN (${Prisma.join(ids)}) AND v.retired_at IS NOT NULL AND (a.acctstoptime IS NULL ${history})
    ORDER BY v.id,a.radacctid`;
}

export async function enqueueRetirements(tx:Tx,ids:string[],now:Date) {
  if (!ids.length) return;
  const groups = new Map<string,Target[]>();
  for (const row of await evidence(tx,ids)) {
    const list = groups.get(row.voucherId) ?? [];
    if (list.length<=32) list.push(scopeOf(row));
    groups.set(row.voucherId,list);
  }
  await tx.externalTask.createMany({data:ids.map(entityId=>{
    const list=groups.get(entityId) ?? [];
    return {...kind,entityId,status:'DC_PENDING',nextRetryAt:now,maxRetries:limit,
      payload:{targets:list.slice(0,32),overflow:list.length>32}};
  })});
}

// Check the persisted target again after acquiring both transport leases.
// A replaced router, reused row id or changed session must never inherit a retry.
export async function retirementTargetMatches(id:string, rowId:bigint, routerId:string) {
  const task=await prisma.externalTask.findUnique({where:key(id),select:{status:true,payload:true}});
  if(!task || !['DC_PENDING','DC_CLAIMED','DC_WAIT_STOP','DC_RETRY'].includes(task.status)) return false;
  const payload=task.payload as unknown as Detail;
  const target=payload.targets.find(t=>t.id===String(rowId) && t.router===routerId);
  if(!target || payload.overflow) return false;
  const rows=await evidence(prisma,[id],[target]);
  return rows.some(r=>r.id===target.id && Number(r.live) && r.router===target.router &&
    r.fingerprint===target.fingerprint);
}

type Action = 'observe'|'claim'|'finish'|'manual'|'failed';
export async function advanceRetirement(tx:Tx,id:string,action:Action,expected?:Date) {
  await tx.$queryRaw`SELECT id FROM hotspot_vouchers WHERE id=${id} FOR UPDATE`;
  const v=await tx.hotspotVoucher.findUniqueOrThrow({where:{id}});
  if(!v.retiredAt || !v.pausedAt) throw conflict();
  const now=new Date();
  if(v.pauseLeaseUntil && +v.pauseLeaseUntil>+now) return false;
  if(expected && v.retirementRetryAt?.getTime()!==+expected) return false;
  const prior=await tx.externalTask.findUnique({where:key(id)});
  const data:Detail=prior ? prior.payload as unknown as Detail : {targets:[]};
  const rows=await evidence(tx,[id],data.targets);
  const open=rows.filter(x=>Number(x.live));
  const fresh=open.filter(x=>!data.targets.some(t=>t.id===x.id));
  if(!prior && !open.length && !expected && action==='observe') return false;
  const targets=[...data.targets,...fresh.map(scopeOf)];
  const overflow=data.overflow || targets.length>32;
  const confirmed=!overflow && !open.length && targets.length>0 && targets.every(t=>
    t.router && rows.some(x=>x.id===t.id && x.fingerprint===t.fingerprint && x.router===t.router && Number(x.ended)));
  if(action==='observe' && prior && !fresh.length && !confirmed) return false;
  if(confirmed && prior?.status==='DC_CONFIRMED') return false;
  if(action==='failed' && prior?.status!=='DC_CLAIMED') return false;
  if(action==='manual' && (!prior || prior.status!=='DC_REVIEW' || confirmed)) throw conflict();
  let attempts=action==='manual' || fresh.length ? 0 : prior?.retryCount ?? 0;
  const mismatch=open.some(row=>data.targets.some(target=>target.id===row.id &&
    (target.fingerprint!==row.fingerprint || (row.router && target.router!==row.router))));
  const claim=action==='claim' && attempts<limit && !confirmed && !overflow && !mismatch;
  if(claim) attempts++;
  const review=!confirmed && (mismatch || overflow || (!claim && attempts>=limit));
  const waiting=v.disconnectState==='awaiting_stop' && !fresh.length;
  const status=confirmed?'DC_CONFIRMED':review?'DC_REVIEW':claim?'DC_CLAIMED':waiting?'DC_WAIT_STOP':attempts?'DC_RETRY':'DC_PENDING';
  const delay=claim?lease:action==='manual'||action==='observe'?0:
    Math.min(30,2**Math.max(0,attempts-1))*(waiting?120_000:60_000);
  const nextRetryAt=review||confirmed?null:new Date(+now+delay);
  const receipt=rows.reduce((ms,x)=>Math.max(ms,x.receipt?.getTime()??0),0);
  const state={status,retryCount:attempts,nextRetryAt,
    payload:{...data,targets:targets.slice(0,32),overflow:Boolean(overflow),
      ...(claim&&!data.first?{first:now.toISOString()}:{}),...(receipt?{receipt:new Date(receipt).toISOString()}:{})},
    ...(claim?{lastAttemptAt:now}:{}),completedAt:confirmed?now:null,failedAt:review?now:null,
    result:confirmed?'ACCOUNTING_STOP':waiting?'ACK':null,
    lastError:confirmed||claim?null:mismatch?'TARGET_CHANGED':overflow?'SESSION_LIMIT':action==='failed'?'DISPATCH_ERROR':
      !open.length?'NO_VERIFIED_STOP':waiting?'WAIT_STOP':'UNCONFIRMED'};
  await tx.externalTask.upsert({where:key(id),create:{...kind,entityId:id,...state},update:state});
  await tx.hotspotVoucher.update({where:{id},data:{retirementRetryAt:nextRetryAt,
    disconnectState:confirmed?'confirmed':review?'manual_review':waiting?'awaiting_stop':'pending',
    ...(action==='failed'||(v.pauseLeaseUntil && v.pauseLeaseUntil<=now)?{pauseLeaseUntil:null,pauseAttempt:null}:{})}});
  if(review||confirmed) await tx.activityLog.create({data:{userId:'system',username:'RADIUS',userRole:'SYSTEM',
    module:'voucher',action:status,description:confirmed?'تأكيد محاسبي للفصل':'مراجعة فصل كرت مسحوب',
    metadata:JSON.stringify({voucherId:id,attempts,reason:state.lastError})}});
  return claim;
}

export async function observeRetirement(id:string) {
  return prisma.$transaction(tx=>advanceRetirement(tx,id,'observe'));
}

export async function retirementDashboard(actor:OperatorScope,retry?:unknown) {
  return prisma.$transaction(async tx=>{
    const admin=await tx.adminUser.findUnique({where:{id:actor.userId},select:{role:true,isActive:true,username:true}});
    if(!actor.isGlobal || actor.isDenied || actor.role!=='SUPER_ADMIN' || !admin?.isActive || admin.role!=='SUPER_ADMIN')
      throw voucherInputError('غير مصرح بعرض طابور الفصل.', 'FORBIDDEN');
    if(retry!==undefined) {
      if(typeof retry!=='string' || !retry || retry.length>191) throw conflict();
      const task=await tx.externalTask.findFirst({where:{...kind,id:retry,status:'DC_REVIEW'}});
      if(!task) throw conflict();
      await advanceRetirement(tx,task.entityId,'manual');
      const updated=await tx.externalTask.findUniqueOrThrow({where:{id:retry}});
      if(updated.status!=='DC_PENDING') throw conflict();
      await tx.activityLog.create({data:{userId:actor.userId,username:admin.username,userRole:admin.role,
        module:'voucher',action:'DC_REQUEUE',description:'إعادة محاولة الفصل يدويًا',metadata:JSON.stringify({task:retry})}});
    }
    const counts=await tx.externalTask.groupBy({by:['status'],where:kind,_count:true,_min:{createdAt:true}});
    const tasks=await tx.externalTask.findMany({where:{...kind,status:{not:'DC_CONFIRMED'}},
      orderBy:[{createdAt:'asc'},{id:'asc'}],take:100});
    const now=Date.now();
    const oldestOpenAgeSeconds=counts.reduce((age,c)=>c.status==='DC_CONFIRMED' || !c._min.createdAt
      ? age : Math.max(age,Math.floor((now-c._min.createdAt.getTime())/1000)),0);
    const alerts = new Map<string,number>();
    for(const task of tasks) {
      if(task.retryCount<2 || !task.lastError) continue;
      const routers=new Set((task.payload as unknown as Detail).targets.map(t=>t.router));
      for(const id of routers) if(id) alerts.set(id,1+(alerts.get(id)??0));
    }
    return {oldestOpenAgeSeconds,recurringRouters:[...alerts].sort((a,b)=>b[1]-a[1]).map(([router,count])=>({router,count})),
      counts:counts.map(c=>({state:c.status,count:c._count,oldest:c._min.createdAt})),
      tasks:tasks.map(t=>({id:t.id,state:t.status,attempts:t.retryCount,last:t.lastAttemptAt,next:t.nextRetryAt,
        reason:t.lastError,routers:[...new Set((t.payload as unknown as Detail).targets.map(s=>s.router).filter(Boolean))]}))};
  },{isolationLevel:'Serializable'});
}
