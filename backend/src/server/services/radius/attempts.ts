import { recentReceipt } from '../session-freshness.ts';
import { logWarn } from '@/server/logger';
import type { PrismaClient, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { type AccountingEvidence, disconnectEvidence, disconnectLabels, readAck, type StoredAck } from './accounting-evidence.ts';

export const outcomes: Record<string, string> = {
  OTHER_DEVICE:'جهاز آخر مؤكد',STALE_SESSION:'تعذّر تأكيد انتهاء الجلسة',FROZEN:'الكرت مجمّد',CANCELLED:'الكرت ملغى',
  NETWORK_DENIED:'شبكة أخرى',OTHER_ROUTER:'راوتر آخر',
  ACCEPT: 'قُبل الدخول',
  PENDING: 'لم يتأكد إتمام المصادقة',
  AUTH: 'رفض المصادقة بعد مراجعة السياسة',
  UNKNOWN: 'الحساب غير مسجل',
  POLICY: 'لم تستوفَ سياسة الدخول',
  CHANGED: 'تغيرت حالة الحساب أثناء الدخول',
  ADMIN_DISABLED: 'الكرت موقوف',
  ROUTER_SCOPE_DENIED: 'الشبكة غير مصرح بها للكرت',
  CALENDAR_EXPIRED: 'انتهت الصلاحية',
  DATA_QUOTA_EXCEEDED: 'نفد رصيد البيانات',
  USAGE_DURATION_EXCEEDED: 'نفد وقت الاستخدام',
  SIMULTANEOUS_LIMIT: 'اكتمل عدد الأجهزة المسموح',
  INVALID_CREDENTIAL_CONFIG: 'بيانات الدخول غير مكتملة',
  INVALID_VALIDITY_CONFIG: 'خلل في الصلاحية',
  INVALID_ACCOUNT_CONFIG: 'حالة الحساب غير صالحة',
  INVALID_QUOTA_CONFIG: 'راجع حدود الباقة',
};
export type Attempt = {
  id: string;
  routerId: string;
  source: string;
  declared: string | null;
  elapsed: number | null;
};
export function attempt(routerId: string, source: string, declared: unknown, start: unknown): Attempt {
  const elapsed = Date.now() - Number(start);
  return {
    id: randomBytes(16).toString('hex'),
    routerId,
    source,
    declared: typeof declared === 'string' && isIP(declared) ? declared : null,
    elapsed: Number.isInteger(elapsed) && elapsed >= 0 && elapsed < 60000 ? elapsed : null,
  };
}

async function save(db: Prisma.TransactionClient, a: Attempt, outcome: string, voucherId: string | null) {
  await db.$executeRaw`
    INSERT INTO radius_attempts
      (id,router_id,source_ip,declared_ip,elapsed_ms,created_at,outcome,voucher_id)
    VALUES (${a.id},${a.routerId},${a.source},${a.declared},${a.elapsed},UTC_TIMESTAMP(3),${outcome},${voucherId})`;
}

// The reject hook runs after failed PAP/CHAP as well as policy rejections.
// Never infer the owner from a username or from the NAS-IP-Address attribute.
export async function noteDecision(
  db: PrismaClient,
  source: string,
  body: Record<string, unknown>,
  acceptedRouter?: string,
) {
  if (!isIP(source)) return;
  try {
    if (acceptedRouter) {
      await save(db, attempt(acceptedRouter, source, body.declared, body.started), 'ACCEPT', null);
      return;
    }
    const rows = await db.router.findMany({
      where: { OR: [{ nasname: source }, { ipAddress: source, connection: null }] },
      take: 2,
      select: { id: true, isActive: true, authMode: true },
    });
    if (rows.length !== 1 || !rows[0].isActive || rows[0].authMode !== 'radius') return;
    const reason = String(body.reason || 'AUTH');
    const known = Object.hasOwn(outcomes, reason) && reason !== 'ACCEPT' && reason !== 'PENDING';
    await save(db, attempt(rows[0].id, source, body.declared, body.started), known ? reason : 'POLICY', null);
  } catch {
    logWarn('[RADIUS] تعذر تسجيل دليل المصادقة');
  }
}

export async function otherDevice(db:Pick<PrismaClient,'$queryRaw'>,code:string,mac:string){
  if(!/^[0-9a-f]{12}$/.test(mac)||/^0+$/.test(mac))return false;
  const rows=await db.$queryRaw<{station:string|null}[]>`
    SELECT LOWER(REPLACE(REPLACE(a.callingstationid,':',''),'-','')) AS station
    FROM radacct a JOIN nas n ON n.nasname=a.nasipaddress
    JOIN radius_attempts t ON t.router_id=n.id AND t.session_key=a.acctuniqueid AND t.outcome='ACCEPT'
    WHERE a.username=${code} AND n.isActive=1 AND n.authMode='radius' AND a.acctstoptime IS NULL
      AND ${recentReceipt(new Date())}
    LIMIT 2`;
  const station=rows[0]?.station||'';
  return rows.length===1&&/^[0-9a-f]{12}$/.test(station)&&!/^0+$/.test(station)&&station!==mac;
}

export async function uncertainSlot(db:Pick<PrismaClient,'$queryRaw'>,code:string){
  const [row]=await db.$queryRaw<{stale:bigint}[]>`SELECT EXISTS(SELECT 1 FROM radacct a
    WHERE a.username=${code} AND a.acctstoptime IS NULL AND (a.receivedAt IS NULL
    OR NOT ${recentReceipt(new Date())})) AS stale`;
  return Boolean(row.stale);
}

// A row lock serializes competing post-auth callbacks across application workers.
// The 15 s alert is diagnostic, not a lease. The installed HotSpot
// template requests 300 s. Protect a longer observed interval on the
// *first* NAS and its retransmit allowance. Open accounting always owns
// its seat even after a worker restart. A timeout never writes a Stop.
export async function reserveAdmission(
  db: PrismaClient,
  a: Attempt,
  card: { id: string; routerId: string | null },
  code: string,
) {
  return db.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<{ sharedUsers: number | null; limited: number | bigint }[]>`
      SELECT (SELECT p.sharedUsers FROM hotspot_profiles p WHERE p.id=v.profileId) AS sharedUsers,
        EXISTS (SELECT 1 FROM hotspot_profiles p WHERE p.id=v.profileId AND
          (p.usageQuota>0 OR p.usageDuration>0)) AS limited FROM hotspot_vouchers v
      WHERE v.id=${card.id} AND v.code=${code} AND v.routerId <=> ${card.routerId}
        AND v.pausedAt IS NULL AND v.cancelledAt IS NULL AND v.status IN ('ACTIVE','WAITING','SOLD')
        AND EXISTS (SELECT 1 FROM voucher_nas_access av WHERE av.voucherId=v.id AND av.routerId=${a.routerId})
      FOR UPDATE`;
      if (rows.length !== 1 || rows[0].sharedUsers === null) return 'CHANGED';
      const configured = Number(rows[0].sharedUsers);
      const max = rows[0].limited ? 1 : configured;
      if (!Number.isSafeInteger(configured) || configured < 0) return 'CHANGED';
      if (max > 0) {
        // One statement snapshot: Start may move a slot from pending to active
        // between separate reads even while we hold the voucher row lock.
        const [slots] = await tx.$queryRaw<{ n: bigint }[]>`
        SELECT
          (SELECT COUNT(*) FROM radacct WHERE username=${code} AND acctstoptime IS NULL) +
          (SELECT COUNT(*) FROM radius_attempts t
           LEFT JOIN radius_service_intervals i ON i.routerId=t.router_id AND i.service='hotspot'
           WHERE t.voucher_id=${card.id}
             AND TIMESTAMPADD(SECOND, GREATEST(300,COALESCE(i.seconds,300)) +
                  GREATEST(30,COALESCE(i.margin,0)), t.created_at) > UTC_TIMESTAMP(3)
             AND t.outcome IN ('PENDING','ACCEPT') AND t.accounted_at IS NULL) AS n`;
        if (Number(slots.n) >= max) return await uncertainSlot(tx,code)?'STALE_SESSION':'SIMULTANEOUS_LIMIT';
      }
      await save(tx, a, 'PENDING', card.id);
      return 'OK';
    },
    { isolationLevel: 'ReadCommitted', maxWait: 1000, timeout: 3000 },
  );
}

// RFC 2865 §5.25. Preserve an existing Class. Only an echoed opaque tag, matching
// source, voucher and persisted SQL session can prove accounting for this login.
export async function linkAccounting(db: PrismaClient, body: Record<string, unknown>) {
  const username = body.username;
  if (typeof username !== 'string' || !username) return;
  const tag = String(body.tag || '').toLowerCase();
  const key = String(body.uniqueSessionId || '');
  const source = String(body.nasIp || '');
  if (!/^4852[0-9a-f]{32}$/.test(tag) || !isIP(source) || !/^[a-f0-9]{32}$/i.test(key)) return;
  const status = String(body.statusType || '').toLowerCase();
  if (!['start', 'interim-update', 'alive', 'stop'].includes(status)) return;
  try {
    await db.$executeRaw`
      UPDATE radius_attempts t JOIN hotspot_vouchers v ON v.id=t.voucher_id
      JOIN radacct r ON r.acctuniqueid=${key} AND BINARY r.username=BINARY v.code AND r.nasipaddress=t.source_ip
      SET t.session_key=r.acctuniqueid, t.accounted_at=COALESCE(t.accounted_at,UTC_TIMESTAMP(3)),
          t.stopped_at=CASE WHEN ${status}='stop'
            AND r.acctstoptime BETWEEN r.acctstarttime AND UTC_TIMESTAMP(3)
            AND (r.acctupdatetime IS NULL OR r.acctupdatetime BETWEEN r.acctstarttime AND r.acctstoptime)
            AND r.acctterminatecause NOT IN ('NAS-Reboot-Cleanup','Stale-Session-Cleanup','Session-Timeout-Cron')
            THEN COALESCE(t.stopped_at,r.acctstoptime) ELSE t.stopped_at END
      WHERE t.id=${tag.slice(4)} AND t.source_ip=${source} AND t.outcome='ACCEPT'
      AND BINARY v.code=BINARY ${username}
      AND r.acctstarttime BETWEEN TIMESTAMPADD(MICROSECOND,-MICROSECOND(t.created_at),t.created_at) AND UTC_TIMESTAMP(3)
      AND (t.session_key IS NULL OR t.session_key=r.acctuniqueid)
      AND t.created_at >= UTC_TIMESTAMP(3) - INTERVAL 24 HOUR`;
  } catch {
    logWarn('[RADIUS] تعذر ربط دليل الجلسة');
  }
}

export async function recentAttempts(db: PrismaClient, routerId: string, addresses: string[]) {
  const [primary, secondary = primary] = addresses;
  if (!primary || addresses.length > 2 || !addresses.every((ip) => isIP(ip))) return [];
  type RecentRow = AccountingEvidence & {
    id: string;
    source: string;
    declared: string | null;
    elapsed: number | null;
    outcome: string;
    disconnectAck: StoredAck;
    observedAt: Date;
    card: number | bigint;
  };
  // Scope before limiting. Only look up the accounting ledger for disconnect
  // attempts, after selecting at most 30 recent rows from the router index.
  const rows = await db.$queryRaw<RecentRow[]>`SELECT
    t.id,t.source_ip AS source,t.declared_ip AS declared,t.elapsed_ms AS elapsed,t.outcome,
    t.disconnect_ack AS disconnectAck,t.created_at AS time,t.accounted_at AS accounted,
    t.stopped_at AS stopped,t.voucher_id IS NOT NULL AS card,t.session_key AS sessionKey,
    UTC_TIMESTAMP(3) AS observedAt,r.acctstarttime AS started,r.acctupdatetime AS updated,
    r.acctstoptime AS closed,r.acctterminatecause AS cause,
    r.acctinputoctets AS inputBytes,r.acctoutputoctets AS outputBytes,
    EXISTS(SELECT 1 FROM radius_attempts other
      WHERE other.voucher_id=t.voucher_id AND other.source_ip=t.source_ip
        AND other.session_key=t.session_key AND other.id<>t.id
        AND other.created_at>=UTC_TIMESTAMP(3) - INTERVAL 24 HOUR) AS duplicateLink
    FROM (
      SELECT id,source_ip,declared_ip,elapsed_ms,outcome,disconnect_ack,created_at,accounted_at,
        stopped_at,voucher_id,session_key
      FROM radius_attempts WHERE router_id=${routerId} AND source_ip IN (${primary},${secondary})
        AND created_at BETWEEN UTC_TIMESTAMP(3) - INTERVAL 24 HOUR AND UTC_TIMESTAMP(3)
      ORDER BY created_at DESC,id DESC LIMIT 30
    ) t
    LEFT JOIN hotspot_vouchers v ON t.disconnect_ack IS NOT NULL AND v.id=t.voucher_id
    LEFT JOIN radacct r ON r.acctuniqueid=t.session_key AND r.nasipaddress=t.source_ip
      AND BINARY r.username=BINARY v.code
    ORDER BY t.created_at DESC,t.id DESC`;
  const scoped = rows.filter((r) => addresses.includes(r.source));
  return scoped.map((r) => {
    const ack = readAck(r.disconnectAck);
    const duplicate = !!r.sessionKey && scoped.some((other) => other !== r && other.sessionKey === r.sessionKey);
    const evidence = disconnectEvidence(r, ack, r.observedAt, duplicate);
    return {
      disconnectAck: ack,
      disconnectEvidence: evidence,
      disconnectLabel: evidence && disconnectLabels[evidence],
      ref: r.id.slice(-8),
      time: r.time,
      source: r.source,
      declared: r.declared,
      elapsed: r.elapsed === null ? null : Number(r.elapsed),
      accepted: r.outcome === 'ACCEPT',
      pending: r.outcome === 'PENDING',
      label: Object.hasOwn(outcomes, r.outcome) ? outcomes[r.outcome] : outcomes.POLICY,
      card: Boolean(r.card),
      accounted: r.accounted,
      stopped: r.stopped,
    };
  });
}
