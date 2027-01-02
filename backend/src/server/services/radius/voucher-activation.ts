import { Prisma, type PrismaClient } from '@prisma/client';
import { voucherCalendarDeadlineMs } from '@/lib/voucher-calendar-validity';

export type RecoveryProof = {
  id: string; code: string; routerId: string | null; started: Date;
  rowId: bigint; source: string; nasId: string; sessionId: string; sessionKey: string;
};

// A legacy primary assignment can prove an open start. A secondary grant
// created without a dated scope cannot prove it existed at login time.
// An active transfer must still be covered by voucher_nas_access.
export function recoveryRows(now: Date) {
  return Prisma.sql`SELECT v.id, v.code, v.routerId, a.acctstarttime AS started,
    a.radacctid AS rowId, a.acctuniqueid AS sessionKey, a.acctsessionid AS sessionId,
    a.nasipaddress AS source, n.id AS nasId
    FROM radacct a JOIN hotspot_vouchers v ON v.code=a.username
    JOIN nas n ON (n.nasname=a.nasipaddress OR n.ipAddress=a.nasipaddress)
    LEFT JOIN router_connections c ON c.routerId=n.id
    JOIN voucher_nas_access av ON av.routerId=n.id AND av.voucherId=v.id
    LEFT JOIN voucher_usage_bindings b ON b.voucherId=v.id
    LEFT JOIN voucher_usage_scopes s ON s.batchCode=b.batchCode
    WHERE a.acctstoptime IS NULL AND a.acctstarttime BETWEEN v.createdAt AND ${now}
      AND BINARY a.username=BINARY v.code AND a.acctuniqueid<>'' AND a.acctsessionid<>''
      AND a.acctsessionid NOT LIKE 'hs-sync-%' AND a.acctsessionid NOT LIKE 'mt-sync-%'
      AND COALESCE(a.framedprotocol,'') NOT IN ('PPP','PPPoE','1')
      AND v.retired_at IS NULL AND v.pausedAt IS NULL AND v.cancelledAt IS NULL
      AND v.firstLoginAt IS NULL AND v.status IN ('WAITING','ACTIVE','SOLD')
      AND (v.expiresAt IS NULL OR a.acctstarttime<v.expiresAt)
      AND (c.routerId IS NULL OR n.nasname=a.nasipaddress)
      AND NOT EXISTS (SELECT 1 FROM nas other LEFT JOIN router_connections oc ON oc.routerId=other.id
        WHERE other.id<>n.id AND (other.nasname=a.nasipaddress OR (oc.routerId IS NULL AND other.ipAddress=a.nasipaddress)))
      AND NOT EXISTS (SELECT 1 FROM pppoe_users u WHERE u.username=v.code)
      AND ((b.voucherId IS NULL AND v.routerId=n.id) OR
        (s.approvedAt<=a.acctstarttime AND (s.kind='system' OR
           JSON_CONTAINS(s.snapshot,JSON_OBJECT('id',n.id)))))
      AND NOT EXISTS (SELECT 1 FROM radius_attempts t WHERE t.session_key=a.acctuniqueid
        AND (t.outcome<>'ACCEPT' OR NOT (t.voucher_id <=> v.id) OR t.router_id<>n.id OR t.source_ip<>a.nasipaddress))`;
}

/** The post-auth hook and the accounting synchronizer compete for one claim.
 * Only the winner writes the first-use timestamps and ledger entries. */
export async function activateVoucher(db: PrismaClient, code: string, login: Date, now = login, expected?:{id:string;routerId:string|null;source?:string;nasId?:string}, proof?: RecoveryProof) {
  const v = await db.hotspotVoucher.findUnique({
    where: { code },
    include: { profile: { select: { name: true, validityUnit: true, validityValue: true, updatedAt: true } } },
  });
  if (!v) return expected?'changed':'other';
  if (v.retiredAt || v.pausedAt || v.cancelledAt || !['ACTIVE','WAITING','SOLD','EXPIRED'].includes(v.status)) return 'changed';
  if(expected&&(v.id!==expected.id||v.routerId!==expected.routerId))return 'changed';
  const condition = {
    id: v.id, pausedAt: null, routerId:v.routerId, status: v.status, updatedAt: v.updatedAt,
    profile: { updatedAt: v.profile.updatedAt },
  };
  if (v.status === 'EXPIRED') return v.expiresAt && v.expiresAt <= now ? 'expired' : 'changed';
  if (v.expiresAt && v.expiresAt <= now) {
    const expired = await db.hotspotVoucher.updateMany({ where: condition, data: { status: 'EXPIRED' } });
    return expired.count ? 'expired' : 'changed';
  }
  if (v.firstLoginAt) return 'active';
  const expiresAt = new Date(voucherCalendarDeadlineMs(
    login.getTime(), null, v.expiresAt?.getTime() ?? null, v.profile.validityValue, v.profile.validityUnit,
  ));
  const elapsed = expiresAt <= now;
  return db.$transaction(async tx => {
    if (proof) {
      const match = await tx.$queryRaw<RecoveryProof[]>`${recoveryRows(now)}
        AND v.id=${v.id} AND a.radacctid=${proof.rowId}
        AND BINARY a.acctuniqueid=BINARY ${proof.sessionKey} AND BINARY a.acctsessionid=BINARY ${proof.sessionId}
        AND n.id=${proof.nasId} AND a.nasipaddress=${proof.source} AND a.acctstarttime=${login}
        FOR UPDATE`;
      if (match.length!==1) return 'changed';
    } else if (expected?.source) {
      const { loginPolicy } = await import('./login-policy');
      const evidence: {nasId?:string} = {};
      const policy = await loginPolicy(tx, code, expected.source, evidence);
      if (policy.kind!=='voucher' || policy.voucher.id!==v.id ||
          policy.voucher.routerId!==v.routerId || evidence.nasId!==expected.nasId) return 'changed';
    }
    const claimed = await tx.hotspotVoucher.updateMany({
      where: { ...condition, firstLoginAt: null },
      data: { status: elapsed ? 'EXPIRED' : 'ACTIVE', firstLoginAt: login, expiresAt },
    });
    if (claimed.count !== 1) {
      const current = await tx.hotspotVoucher.findUnique({ where: { id: v.id }, select: { pausedAt:true,cancelledAt:true,expiresAt:true,routerId:true,firstLoginAt: true, status: true } });
      if(!current || current.pausedAt || current.cancelledAt || current.routerId!==v.routerId)return 'changed';
      if (current.expiresAt && current.expiresAt <= now) return 'expired';
      return current.status === 'ACTIVE' && current.firstLoginAt ? 'active' : 'changed';
    }
    if (v.settlementPoint && !v.settledAt) {
      const {accrueVoucher} = await import('../../finance/agent-accrual');
      await accrueVoucher(tx,v,'ACTIVATION',login);
      if (v.soldAt && v.settlementPoint==='ACTIVATION' && v.snapshotResellerFee) {
        await tx.transaction.create({data:{
          id:'cash-'+v.id+'-EXPENSE',reference:'cash-'+v.id,type:'EXPENSE',categoryId:'cat-expense-komisi',
          amount:v.snapshotResellerFee,description:'عمولة عند تفعيل كرت مباع',date:login,
        }});
      }
    }
    if (!v.orderId && !v.soldAt) {
      const entries = [
        { type: 'INCOME' as const, categoryId: 'cat-income-hotspot', amount: v.snapshotSellingPrice,
          reference: 'VOUCHER-' + code, description: 'بيع كرت ' + v.profile.name },
        { type: 'EXPENSE' as const, categoryId: 'cat-expense-komisi',
          amount: v.agentId && v.snapshotResellerFee ? v.snapshotResellerFee : null,
          reference: 'COMMISSION-' + code, description: 'عمولة بيع كرت ' + v.profile.name },
      ];
      for (const entry of entries) {
        if (entry.amount === null) continue;
        const booked = await tx.transaction.findFirst({ where: { reference: entry.reference }, select: { id: true } });
        if (!booked) await tx.transaction.create({
          data: { ...entry, id: crypto.randomUUID(), amount: entry.amount, date: login },
        });
      }
    }
    return elapsed ? 'expired' : 'activated';
  });
}
