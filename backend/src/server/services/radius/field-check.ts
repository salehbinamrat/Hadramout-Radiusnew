import type { PrismaClient } from '@prisma/client';
import { isIP } from 'node:net';
import { fallbackSeconds } from '../session-freshness.ts';
import { outcomes } from './attempts.ts';
import { accountingState, type AccountingEvidence, disconnectEvidence, disconnectLabels, readAck, type StoredAck } from './accounting-evidence.ts';

type FieldRow = AccountingEvidence & {
  id: string;
  source: string;
  declared: string | null;
  outcome: string;
  card: bigint | number;
  ack: StoredAck;
};
const labels = {
  pending: 'لم يتأكد قرار الدخول',
  rejected: 'رفض موثّق',
  other: 'قبول حساب غير مرتبط بكرت',
  waiting: 'بانتظار المحاسبة',
  missing: 'قبول بلا محاسبة مرتبطة',
  reboot: 'إغلاق مرتبط بإعادة تشغيل الراوتر دون وصول محاسبة النهاية',
  mismatch: 'تحتاج مطابقة الجلسة إلى مراجعة',
  stale: 'تأخرت قراءة الجلسة',
  active: 'جلسة مفتوحة بقراءة حديثة',
  ended: 'وصلت محاسبة النهاية',
};
const maxRows = 30;

function state(row: FieldRow, now: Date, duplicate: boolean): keyof typeof labels {
  if (row.outcome === 'PENDING') return 'pending';
  if (row.outcome !== 'ACCEPT') return Object.hasOwn(outcomes, row.outcome) ? 'rejected' : 'pending';
  if (!row.card) return 'other';
  return accountingState(row, now, duplicate);
}

// Read-only, bounded by the router/time index. Match persisted evidence before
// returning counters. The session ID, full Class and voucher code stay on the server.
export async function fieldCheck(
  db: Pick<PrismaClient, '$queryRaw'>,
  routerId: string,
  addresses: string[],
  since: number | null,
) {
  const [primary, secondary = primary] = addresses;
  if (!primary || addresses.length > 2 || !addresses.every((ip) => isIP(ip) === 4))
    throw Error('NAS address');
  const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT UTC_TIMESTAMP(3) AS now`;
  if (since !== null && (!Number.isSafeInteger(since) || since > +now || since < +now - 86_400_000))
    return null;
  const start = since === null ? now : new Date(since);
  const rows =
    since === null
      ? []
      : await db.$queryRaw<FieldRow[]>`
    SELECT t.id,t.source_ip AS source,t.declared_ip AS declared,t.created_at AS time,t.outcome,
      t.voucher_id IS NOT NULL AS card,t.accounted_at AS accounted,t.stopped_at AS stopped,
      t.disconnect_ack AS ack,t.session_key AS sessionKey,
      r.acctstarttime AS started,r.acctupdatetime AS updated,r.acctstoptime AS closed,r.acctterminatecause AS cause,
      r.acctinputoctets AS inputBytes,r.acctoutputoctets AS outputBytes,
      r.receivedAt,w.windowSeconds,
      EXISTS(SELECT 1 FROM session_observations cut WHERE cut.router_id=t.router_id
        AND cut.kind IN ('epoch','link-down') AND cut.read_at>=r.receivedAt) AS interrupted,
    EXISTS(SELECT 1 FROM radius_attempts other
      WHERE other.voucher_id=t.voucher_id AND other.source_ip=t.source_ip
        AND other.session_key=t.session_key AND other.id<>t.id
        AND other.created_at>=UTC_TIMESTAMP(3) - INTERVAL 24 HOUR) AS duplicateLink
    FROM (
      SELECT id,router_id,source_ip,declared_ip,created_at,outcome,voucher_id,accounted_at,stopped_at,disconnect_ack,session_key
      FROM radius_attempts WHERE router_id=${routerId} AND source_ip IN (${primary},${secondary})
        AND created_at > ${start} AND created_at <= ${now}
      ORDER BY created_at,id LIMIT 31
    ) t
    LEFT JOIN radius_windows w ON w.routerId=t.router_id AND w.service='hotspot' AND w.verifiedAt<=UTC_TIMESTAMP(3)
    LEFT JOIN hotspot_vouchers v ON v.id=t.voucher_id
    LEFT JOIN radacct r ON r.acctuniqueid=t.session_key AND r.nasipaddress=t.source_ip
      AND BINARY r.username=BINARY v.code
    ORDER BY t.created_at,t.id`;
  const scoped = rows.filter((r) => addresses.includes(r.source));
  const samples = scoped.slice(0, maxRows).map((row) => {
    const duplicate =
      !!row.sessionKey && scoped.some((other) => other !== row && other.sessionKey === row.sessionKey);
    const windowSeconds = Number(row.windowSeconds ?? fallbackSeconds);
    const status = state({...row,windowSeconds}, now, duplicate);
    const ack = readAck(row.ack);
    const evidence = status === 'ended' && ack ? disconnectEvidence(row, ack, now, duplicate) : null;
    const linked = status === 'active' || status === 'ended' || status === 'stale';
    return {
      ref: row.id.slice(-8),
      time: row.time,
      source: row.source,
      differentAddress: row.declared ? row.declared !== row.source : null,
      decision: Object.hasOwn(outcomes, row.outcome) ? outcomes[row.outcome] : labels.pending,
      status,
      label: evidence ? disconnectLabels[evidence] : labels[status],
      ack,
      inputBytes: linked ? (row.inputBytes?.toString() ?? null) : null,
      outputBytes: linked ? (row.outputBytes?.toString() ?? null) : null,
      lastReading: linked ? (row.receivedAt ?? null) : null,
      clockSource: 'radacct.receivedAt',
      windowSeconds,
      windowVerified: row.windowSeconds != null,
    };
  });
  return { start, checkedAt: now, truncated: scoped.length > maxRows, samples };
}
