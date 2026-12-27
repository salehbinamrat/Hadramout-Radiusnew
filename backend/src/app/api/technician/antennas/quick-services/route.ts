import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { verifyTechnician } from '@/server/auth/technician-auth';
import { buildOperatorScope } from '@/server/auth/tenant-scope';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { getErrorMessage } from '@/lib/error-utils';
import {
  computeAntennaHealth,
  executeAntennaSshAction,
  type AntennaDeviceOs,
  type AntennaQuickAction,
} from '@/server/antennas/reboot-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = createLogger('api:technician:antennas:quick-services');
const headers = { 'Cache-Control': 'private, no-store' };

const techQuickActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('quick_check'),
    nodeId: z.string().trim().min(1).max(191),
    deviceOs: z.enum(['airos', 'routeros']).optional(),
  }),
  z.object({
    action: z.literal('reboot_now'),
    nodeId: z.string().trim().min(1).max(191),
    deviceOs: z.enum(['airos', 'routeros']).optional(),
    confirmed: z.literal(true),
  }),
  z.object({
    action: z.literal('wireless_reset'),
    nodeId: z.string().trim().min(1).max(191),
    deviceOs: z.enum(['airos', 'routeros']).optional(),
    confirmed: z.literal(true),
  }),
  z.object({
    action: z.literal('backup_config'),
    nodeId: z.string().trim().min(1).max(191),
    deviceOs: z.enum(['airos', 'routeros']).optional(),
  }),
]);

async function resolveTechnicianRouterIds(req: NextRequest): Promise<
  | { ok: true; techId: string; techName: string; routerIds: string[] | null }
  | { ok: false; response: NextResponse }
> {
  const tech = await verifyTechnician(req);
  if (!tech) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'انتهت الجلسة. سجّل الدخول مجدداً.' }, { status: 401, headers }),
    };
  }

  if (tech.isAdminUser) {
    const row = await prisma.adminUser.findUnique({
      where: { id: tech.id },
      select: {
        id: true,
        name: true,
        role: true,
        isActive: true,
        areaId: true,
        collectorRouterIds: true,
        area: { select: { isActive: true } },
      },
    });
    if (!row?.isActive || row.role !== 'TECHNICIAN') {
      return {
        ok: false,
        response: NextResponse.json({ error: 'صلاحية صيانة الانتينات غير متاحة.' }, { status: 403, headers }),
      };
    }
    const scope = buildOperatorScope(row);
    if (scope.isDenied || (row.areaId && !row.area?.isActive)) {
      return {
        ok: false,
        response: NextResponse.json({ error: 'اطلب ربط حساب الفني بمنطقة عمل أو راوتر نشط.' }, { status: 403, headers }),
      };
    }
    if (scope.allowedRouterIds?.length) {
      return { ok: true, techId: row.id, techName: row.name, routerIds: scope.allowedRouterIds };
    }
    if (scope.allowedAreaId) {
      const users = await prisma.pppoeUser.findMany({
        where: { areaId: scope.allowedAreaId, routerId: { not: null } },
        select: { routerId: true },
        distinct: ['routerId'],
      });
      return {
        ok: true,
        techId: row.id,
        techName: row.name,
        routerIds: users.map((u) => u.routerId).filter((id): id is string => Boolean(id)),
      };
    }
    return { ok: true, techId: row.id, techName: row.name, routerIds: null };
  }

  const areas = await prisma.technicianArea.findMany({
    where: { technicianId: tech.id, area: { isActive: true } },
    select: { areaId: true },
  });
  if (!areas.length) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'اطلب ربط حساب الفني بمنطقة عمل نشطة.' }, { status: 403, headers }),
    };
  }
  const users = await prisma.pppoeUser.findMany({
    where: { areaId: { in: areas.map((a) => a.areaId) }, routerId: { not: null } },
    select: { routerId: true },
    distinct: ['routerId'],
  });
  return {
    ok: true,
    techId: tech.id,
    techName: tech.name,
    routerIds: users.map((u) => u.routerId).filter((id): id is string => Boolean(id)),
  };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await resolveTechnicianRouterIds(request);
    if (!auth.ok) return auth.response;

    if (auth.routerIds !== null && auth.routerIds.length === 0) {
      return NextResponse.json({ items: [] }, { headers });
    }

    const nodes = await prisma.antennaNode.findMany({
      where: {
        state: { not: 'ARCHIVED' },
        ...(auth.routerIds !== null ? { routerId: { in: auth.routerIds } } : {}),
      },
      include: { rebootSchedule: true },
      orderBy: [{ name: 'asc' }],
    });

    const routerIds = [...new Set(nodes.map((n) => n.routerId))];
    const routers = routerIds.length
      ? await prisma.router.findMany({
          where: { id: { in: routerIds } },
          select: { id: true, name: true },
        })
      : [];
    const routerMap = new Map(routers.map((r) => [r.id, r.name]));

    const items = nodes.map((n) => {
      const latest = (n.latest ?? {}) as Record<string, unknown>;
      const sched = n.rebootSchedule;
      const deviceOs = (sched?.deviceOs === 'routeros' ? 'routeros' : 'airos') as AntennaDeviceOs;
      const signal = typeof latest.signal === 'number' ? latest.signal : null;
      const ccq = typeof latest.ccq === 'number' ? latest.ccq : null;
      const clientsCount = typeof latest.count === 'number' ? latest.count : null;
      const latencyMs = typeof latest.latency === 'number' ? latest.latency : null;
      const uptimeSec = typeof latest.uptime === 'number' ? latest.uptime : null;

      return {
        id: n.id,
        name: n.name,
        address: n.address,
        mac: n.mac,
        state: n.state,
        routerId: n.routerId,
        routerName: routerMap.get(n.routerId) ?? '—',
        lastSeen: n.lastSeen ? n.lastSeen.toISOString() : null,
        signal,
        ccq,
        clientsCount,
        latencyMs,
        uptimeSec,
        health: computeAntennaHealth({ state: n.state, signal, ccq, latencyMs }),
        schedule: {
          enabled: sched?.enabled ?? false,
          watchdogEnabled: sched?.watchdogEnabled ?? false,
          deviceOs,
          intervalDays: sched?.intervalDays ?? 7,
          preferredHour: sched?.preferredHour ?? 4,
          lastRebootStatus: sched?.lastRebootStatus ?? null,
        },
      };
    });

    return NextResponse.json({ items }, { headers });
  } catch (error) {
    log.error({ err: error }, 'Technician antennas quick-services GET failed');
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500, headers });
  }
}

export async function POST(request: NextRequest) {
  try {
    const limited = await rateLimit(request, RateLimitPresets.strict);
    if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

    const auth = await resolveTechnicianRouterIds(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseBody(request, techQuickActionSchema);
    if (parsed.error) return parsed.error;
    const data = parsed.data;

    const node = await prisma.antennaNode.findUnique({
      where: { id: data.nodeId },
      include: { rebootSchedule: true },
    });
    if (!node || node.state === 'ARCHIVED') {
      return NextResponse.json({ error: 'لم يتم العثور على الانتينا.' }, { status: 404, headers });
    }
    if (auth.routerIds !== null && !auth.routerIds.includes(node.routerId)) {
      return NextResponse.json({ error: 'هذه الانتينا خارج نطاق عمل الفني.' }, { status: 403, headers });
    }

    const deviceOs: AntennaDeviceOs =
      data.deviceOs ?? (node.rebootSchedule?.deviceOs === 'routeros' ? 'routeros' : 'airos');

    let result: { ok: boolean; command: string; output: string };
    try {
      const sshAction: AntennaQuickAction = data.action === 'reboot_now' ? 'reboot' : data.action;
      result = await executeAntennaSshAction(node, deviceOs, sshAction);
    } catch (sshErr) {
      await prisma.activityLog.create({
        data: {
          userId: auth.techId,
          username: auth.techName,
          userRole: 'TECHNICIAN',
          module: 'antennas',
          action: `TECH_ANTENNA_${data.action.toUpperCase()}`,
          description: `فني (${auth.techName}) فشل في تنفيذ ${data.action} على الانتينا ${node.name} (${node.address})`,
          metadata: JSON.stringify({ nodeId: node.id, routerId: node.routerId, ok: false, error: getErrorMessage(sshErr) }),
        },
      }).catch(() => undefined);
      return NextResponse.json(
        { ok: false, error: getErrorMessage(sshErr) || 'تعذر تنفيذ الأمر على الانتينا.' },
        { status: 502, headers },
      );
    }

    await prisma.activityLog.create({
      data: {
        userId: auth.techId,
        username: auth.techName,
        userRole: 'TECHNICIAN',
        module: 'antennas',
        action: `TECH_ANTENNA_${data.action.toUpperCase()}`,
        description: `فني (${auth.techName}) نفّذ ${data.action} على الانتينا ${node.name} (${node.address})`,
        metadata: JSON.stringify({ nodeId: node.id, routerId: node.routerId, ok: result.ok }),
      },
    }).catch(() => undefined);

    const ext = deviceOs === 'routeros' ? 'rsc' : 'cfg';
    const safeName = (node.name || node.address).replace(/[^a-zA-Z0-9_-]+/g, '_');

    return NextResponse.json(
      {
        ok: result.ok,
        message: 'تم تنفيذ الأمر على الانتينا بنجاح.',
        command: result.command,
        output: result.output,
        ...(data.action === 'backup_config'
          ? { backupText: result.output, backupFilename: `${safeName}-backup.${ext}` }
          : {}),
      },
      { headers },
    );
  } catch (error) {
    log.error({ err: error }, 'Technician antennas quick-services POST failed');
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500, headers });
  }
}
