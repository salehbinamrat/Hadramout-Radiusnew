import { Prisma } from '@prisma/client';
import { voucherInputError } from './voucher-deletion';

type Tx = Prisma.TransactionClient;
type Stock = { code:string; updatedAt:Date };

// Mark document release, not physical printer success. Do not bump the
// voucher's updatedAt: queued print parts use it as a concurrency token.
export async function protectOutput(tx: Tx, rows: Stock[]) {
  if (!rows.length) throw voucherInputError('لا توجد كروت للطباعة.');
  const versions = new Map(rows.map(v=>[v.code,+v.updatedAt]));
  const live = await tx.$queryRaw<{id:string;code:string;updatedAt:Date}[]>`
    SELECT id,code,updatedAt FROM hotspot_vouchers
    WHERE code IN (${Prisma.join([...versions.keys()])}) AND retired_at IS NULL
      AND pausedAt IS NULL AND cancelledAt IS NULL AND status='WAITING'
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
