import { stockAvailable } from './voucher-evidence';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { deny } from '../owners/authority';
import { attributes, unlinkedRows, voucherInputError } from './voucher-deletion';

type Tx = Prisma.TransactionClient;
type Stock = { code:string; updatedAt:Date };

// Mark document release, not physical printer success. Do not bump the
// voucher's updatedAt: queued print parts use it as a concurrency token.
export async function protectOutput(tx: Tx, rows: Stock[]) {
  if (!rows.length) throw voucherInputError('لا توجد كروت للطباعة.');
  const versions = new Map(rows.map(v=>[v.code,+v.updatedAt]));
  const live = await tx.$queryRaw<{id:string;code:string;updatedAt:Date}[]>`
    SELECT v.id,v.code,v.updatedAt FROM hotspot_vouchers v
    WHERE v.code IN (${Prisma.join([...versions.keys()])}) AND ${stockAvailable}
    ORDER BY id FOR UPDATE`;
  if(live.length!==rows.length || live.some(v=>versions.get(v.code)!==+v.updatedAt))
    throw voucherInputError('تغيّر المخزون أثناء تجهيز الطباعة. أعد المعاينة.','CONFLICT');
  await tx.voucherProtection.createMany({
    data:live.map(v=>({voucherId:v.id,kind:'OUTPUT'})),skipDuplicates:true,
  });
}

// When short-lived troubleshooting records expire, keep a minimal historical
// reference for the removal policy. No request contents or credentials.
export async function purgeAttempts(tx:Tx) {
  const expired=await tx.radiusAttempt.findMany({where:{createdAt:{lt:new Date(Date.now()-86400000)}},
    orderBy:{createdAt:'asc'},take:5000,select:{id:true,voucherId:true}});
  if(!expired.length)return;
  const ids=expired.flatMap(v=>v.voucherId?[v.voucherId]:[]);
  if(ids.length) {
    const cards=await tx.hotspotVoucher.findMany({where:{id:{in:ids}},select:{id:true}});
    if(cards.length)await tx.voucherProtection.createMany({data:cards.map(v=>({voucherId:v.id,kind:'ATTEMPT'})),skipDuplicates:true});
  }
  await tx.radiusAttempt.deleteMany({where:{id:{in:expired.map(r=>r.id)}}});
}

const hash = (s:string) => createHash('sha256').update(s).digest('hex');
const stale = () => voucherInputError('تغير المخزون. أعد المعاينة.', 'CONFLICT');
const distinct = (values: (string|null)[]) => [...new Set(values.filter((v): v is string => !!v))].sort();

// The same database evidence governs manager controls, preview and commit.
export async function protectionPlan(tx:Tx, selection:Prisma.Sql, requestedIds:string[]|undefined,
  delegated:boolean, retain:boolean, display=false) {
  // Bounded, indexed probes retain only existence, never the usage or password history.
  const evidence = await tx.$queryRaw<Array<{
    id:string; proof:number; ppp:number; attempted:number; authLog:number; openSession:number; admitting:number;
  }>>`SELECT v.id,
    (SELECT COUNT(*) FROM radacct_archive a WHERE a.username=v.code) AS detailCount,
    (SELECT MAX(a.radacctid) FROM radacct_archive a WHERE a.username=v.code) AS lastDetail,
    (SELECT archived_total_bytes FROM radacct_usage_archive a WHERE a.username=v.code) AS archiveBytes,
    (SELECT COUNT(*) FROM radius_attempts t WHERE t.voucher_id=v.id) AS attempts,
    (SELECT COUNT(*) FROM radacct ac WHERE ac.username=v.code) AS historyCount,
    (SELECT CAST(BIT_XOR(CAST(CONV(LEFT(SHA2(JSON_ARRAY(ac.radacctid,ac.acctuniqueid,ac.nasipaddress,
      ac.acctstoptime,ac.receivedAt,ac.acctinputoctets,ac.acctoutputoctets,ac.acctsessiontime),256),16),16,10) AS UNSIGNED)) AS CHAR)
        FROM radacct ac WHERE ac.username=v.code) AS historyRevision,
    (EXISTS (SELECT 1 FROM voucher_protection pr WHERE pr.voucher_id=v.id)
     OR EXISTS (SELECT 1 FROM voucher_transfer_rights tr WHERE tr.voucherId=v.id)) AS proof,
    EXISTS (SELECT 1 FROM pppoe_users u WHERE u.username=v.code) AS ppp,
    EXISTS (SELECT 1 FROM radius_attempts t WHERE t.voucher_id=v.id) AS attempted,
    EXISTS (SELECT 1 FROM radpostauth l WHERE l.username=v.code) AS authLog,
    EXISTS (SELECT 1 FROM radacct ac WHERE ac.username=v.code AND ac.acctstoptime IS NULL) AS openSession,
    EXISTS (SELECT 1 FROM radius_attempts t WHERE t.voucher_id=v.id AND t.outcome IN ('PENDING','ACCEPT')
      AND t.stopped_at IS NULL AND TIMESTAMPADD(SECOND, COALESCE((
        SELECT GREATEST(300,i.seconds)+GREATEST(30,i.margin) FROM radius_service_intervals i
        WHERE i.routerId=t.router_id AND i.service='hotspot'),330), t.created_at)>UTC_TIMESTAMP(3)) AS admitting
    ${selection} ORDER BY v.id LIMIT 2001`;
  if (evidence.length > 2000) throw voucherInputError('تجاوز النطاق 2000 كرت. ضيّق الفلاتر أو استخدم الصفحات.');
  if (!evidence.length) throw voucherInputError('لا توجد كروت مطابقة في المخزون.', 'CONFLICT');
  const ids = evidence.map(v => v.id);
  if (requestedIds) {
    const requested=new Set(requestedIds);
    if (requested.size!==ids.length || ids.some(id=>!requested.has(id))) throw stale();
  }
  const rows = await tx.hotspotVoucher.findMany({ where:{id:{in:ids},retiredAt:null}, orderBy:{id:'asc'},
    select:{...attributes, pauseRevision:true, pauseLeaseUntil:true, agentPrintCount:true, fundingSource:true, settlementPoint:true,
      expiresAt:true, disconnectState:true} });
  if (rows.length !== ids.length) throw stale();
  const batches = distinct(rows.map(v=>v.batchCode));
  const batchInfo = await tx.voucherIssueBatch.findMany({where:{batchCode:{in:batches}},orderBy:{batchCode:'asc'},
    select:{batchCode:true,issued:true,total:true,printCount:true,lastPdfAt:true,updatedAt:true}});
  const byBatch = new Map(batchInfo.map(b=>[b.batchCode,b]));
  if (delegated && (batchInfo.length !== 1 || batchInfo[0].issued !== batchInfo[0].total)) deny();
  const byId = new Map(evidence.map(e=>[e.id,e]));
  const transferred = new Set<string>();
  for (let i=0;i<ids.length;i+=200) {
    const prefixes=ids.slice(i,i+200).map(id=>'transfer-'+hash(id)+'-');
    const events=await tx.activityLog.findMany({where:{action:'VOUCHER_STOCK_TRANSFER',
      OR:prefixes.map(startsWith=>({id:{startsWith}}))},select:{id:true}});
    for(const event of events)transferred.add(event.id.slice(0,74));
  }
  if (delegated && transferred.size && !display) deny();
  const eligible = new Set((await unlinkedRows(tx, rows.filter(v => {
    const e = byId.get(v.id)!;
    const b = byBatch.get(v.batchCode ?? '');
    return !transferred.has("transfer-"+hash(v.id)+"-") && !v.agentId && !v.agentPrintCount && !v.fundingSource && !v.settlementPoint && !v.pauseRevision &&
      !e.proof && !e.ppp && !e.authLog && !e.attempted && !e.openSession && !b?.printCount && !b?.lastPdfAt;
  }))).map(v=>v.id));
  const hard = retain ? [] : rows.filter(v=>eligible.has(v.id));
  const keep = retain ? rows : rows.filter(v=>!eligible.has(v.id));
  const active = keep.filter(v=>v.status==='ACTIVE' || byId.get(v.id)!.openSession || byId.get(v.id)!.admitting);
  const blocked = rows.filter(v=>{
    const b = byBatch.get(v.batchCode ?? '');
    return (b && b.issued !== b.total) || (v.pauseLeaseUntil && v.pauseLeaseUntil > new Date());
  });
  return {ids,rows,batches,hard,keep,active,blocked,byId,evidence,batchInfo,
    transferred: new Set(ids.filter(id=>transferred.has('transfer-'+hash(id)+'-')))};
}
