import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { presencePlan } from '@/server/services/presence';
import { type Authority, deny, fingerprint, scoped } from './authority';

// Pull-only inbox. Reconstruct each incident from current evidence instead of
// delivering queued credentials, counts or a previously authorized payload.
export async function notifications(ctx: Authority, ids: string[], now: Date, open?: string) {
  scoped(ctx, 'notifications.receive', ids);
  const routers = await prisma.router.findMany({
    where: { id: { in: ids }, isActive: true, authMode: 'radius' },
    select: { id:true, name:true, authMode:true, isActive:true, nasname:true, ipAddress:true },
  });
  const sources = await presencePlan(prisma, routers, now);
  const records = await prisma.$queryRaw<Array<{routerId:string; first:Date; latest:Date}>>`
    SELECT t.router_id AS routerId, MIN(t.created_at) AS first, MAX(t.created_at) AS latest
    FROM radius_attempts t JOIN nas n ON n.id=t.router_id
    LEFT JOIN router_connections c ON c.routerId=n.id
    WHERE t.router_id IN (${Prisma.join(ids)}) AND t.created_at<=${now}
      AND t.created_at>TIMESTAMPADD(DAY,-1,${now})
      AND t.outcome='ACCEPT' AND t.accounted_at IS NULL AND t.voucher_id IS NOT NULL
      AND (t.source_ip=n.nasname OR (c.routerId IS NULL AND t.source_ip=n.ipAddress))
      AND NOT EXISTS (SELECT 1 FROM nas other WHERE other.id<>n.id
        AND (other.nasname=t.source_ip OR other.ipAddress=t.source_ip))
      AND NOT EXISTS (SELECT 1 FROM session_observations o WHERE o.router_id=n.id
        AND o.kind IN ('epoch','link-down','acct-insert','acct-update','acct-stop')
        AND o.read_at>=t.created_at AND o.read_at<=${now})
    GROUP BY t.router_id`;
  const accepts = new Map(records.map(r => [r.routerId, r]));
  const inbox = [];
  for (const src of sources) {
    const r = accepts.get(src.id);
    const down = src.state === 'disconnected';
    if (!src.addresses.length || src.state === 'waiting') continue;
    // A single Access-Accept can be lost. Report a gap only after a full
    // window and continuing successful logins, never as proven link loss.
    const windowMs = src.windows.hotspot * 1000;
    if (!down && (!src.services.includes('hotspot') || !r || src.state !== 'unavailable' ||
        +r.first + windowMs > +now || +r.latest <= +now - windowMs)) continue;
    const kind = down ? 'LINK_DOWN' : 'ACCOUNTING_GAP';
    const since = down ? src.cutoff : +r!.first;
    const key = fingerprint(JSON.stringify([ctx.sessionId, ctx.member.version, src.id, kind, since]));
    const canOpen = ctx.rights.get('notifications.view')?.includes(src.id) ?? false;
    const site = ctx.routers.find(v => v.id === src.id);
    if (!site) deny();
    inbox.push({
      key, canOpen, since: new Date(since).toISOString(),
      title: down ? 'انقطاع ربط موثّق' : 'استمرار قبول الكروت دون محاسبة حديثة',
      ...(open === key && canOpen ? { detail: {
        router: site.name, network: site.network, latestAccept: r?.latest ?? null,
        lastAccounting: src.lastSuccess, windowSeconds: src.windows.hotspot,
      } } : {}),
    });
  }
  if (open && !inbox.some(n => n.key === open && n.detail)) deny();
  return inbox.sort((a,b) => b.since.localeCompare(a.since));
}
