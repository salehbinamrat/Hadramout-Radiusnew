import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { requirePermission } from '@/server/middleware/api-auth';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { getErrorMessage } from '@/lib/error-utils';
import { scopeFilter } from '@/server/antennas/policy';
import {
  buildDeviceScheduleSnippet,
  computeAntennaHealth,
  computeNextRebootAt,
  executeAntennaSshAction,
  probeAntennaAutoDetect,
  type AntennaDeviceOs,
} from '@/server/antennas/reboot-service';

export const runtime = 'nodejs';
const log = createLogger('api:antennas:quick-services');
const headers = { 'Cache-Control': 'private, no-store' };

const quickServiceSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('set_reboot_schedule'),
    nodeId: z.string().trim().min(1).max(191),
    enabled: z.boolean(),
    watchdogEnabled: z.boolean().default(false),
    intervalDays: z.coerce.number().int().min(1).max(30).default(7),
    preferredHour: z.coerce.number().int().min(0).max(23).default(4),
    deviceOs: z.enum(['airos', 'routeros']).default('airos'),
  }),
  z.object({
    action: z.literal('reboot_now'),
    nodeId: z.string().trim().min(1).max(191),
    deviceOs: z.enum(['airos', 'routeros']).optional(),
    confirmed: z.literal(true),
  }),
  z.object({
    action: z.literal('quick_check'),
    nodeId: z.string().trim().min(1).max(191),
    deviceOs: z.enum(['airos', 'routeros']).optional(),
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
  z.object({
    action: z.literal('auto_detect'),
    host: z.string().trim().min(7).max(64),
    port: z.coerce.number().int().min(1).max(65535).default(22),
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(256),
  }),
]);

export async function GET() {
  try {
    const auth = await requirePermission('antennas.view');
    if (!auth.authorized) return auth.response;

    const scope = await resolveSessionOperatorScope(auth.session);
    const filter = scopeFilter(scope);

    const nodes = await prisma.antennaNode.findMany({
      where: { ...filter, state: { not: 'ARCHIVED' } },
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
      const intervalDays = sched?.intervalDays ?? 7;
      const preferredHour = sched?.preferredHour ?? 4;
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
          intervalDays,
          preferredHour,
          nextRebootAt: sched?.nextRebootAt ? sched.nextRebootAt.toISOString() : null,
          lastRebootAt: sched?.lastRebootAt ? sched.lastRebootAt.toISOString() : null,
          lastRebootStatus: sched?.lastRebootStatus ?? null,
          lastRebootError: sched?.lastRebootError ?? null,
          lastRebootTrigger: sched?.lastRebootTrigger ?? null,
          lastWatchdogRebootAt: sched?.lastWatchdogRebootAt ? sched.lastWatchdogRebootAt.toISOString() : null,
          rebootCount: sched?.rebootCount ?? 0,
          snippet: buildDeviceScheduleSnippet({
            deviceOs,
            intervalDays,
            preferredHour,
            address: n.address,
          }),
        },
      };
    });

    return NextResponse.json({ success: true, items }, { headers });
  } catch (error) {
    log.error({ err: getErrorMessage(error) }, 'Failed to load antenna quick services');
    return NextResponse.json(
      { success: false, error: 'تعذّر تحميل خدمات الأنتينات السريعة.' },
      { status: 500, headers }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.moderate);
    if (rl) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

    const parsed = await parseBody(request, quickServiceSchema);
    if (parsed.error) return parsed.error;
    const body = parsed.data;

    // 1. One-click Auto-Detect for onboarding a new antenna (requires antennas.create)
    if (body.action === 'auto_detect') {
      const auth = await requirePermission('antennas.create');
      if (!auth.authorized) return auth.response;

      const detected = await probeAntennaAutoDetect({
        host: body.host,
        port: body.port,
        username: body.username,
        password: body.password,
      });
      return NextResponse.json({ success: true, detected }, { headers });
    }

    const auth = await requirePermission('antennas.reboot');
    if (!auth.authorized) return auth.response;

    const scope = await resolveSessionOperatorScope(auth.session);
    const filter = scopeFilter(scope);

    const node = await prisma.antennaNode.findFirst({
      where: { ...filter, id: body.nodeId, state: { not: 'ARCHIVED' } },
      include: { rebootSchedule: true },
    });

    if (!node) {
      return NextResponse.json(
        { success: false, error: 'الأنتينا غير موجودة أو خارج صلاحية حسابك.' },
        { status: 404, headers }
      );
    }

    if (body.action === 'set_reboot_schedule') {
      const nextRebootAt = body.enabled
        ? computeNextRebootAt(body.intervalDays, body.preferredHour)
        : null;

      const saved = await prisma.antennaRebootSchedule.upsert({
        where: { nodeId: node.id },
        create: {
          nodeId: node.id,
          deviceOs: body.deviceOs,
          enabled: body.enabled,
          watchdogEnabled: body.watchdogEnabled,
          intervalDays: body.intervalDays,
          preferredHour: body.preferredHour,
          nextRebootAt,
          createdBy: auth.userId,
        },
        update: {
          deviceOs: body.deviceOs,
          enabled: body.enabled,
          watchdogEnabled: body.watchdogEnabled,
          intervalDays: body.intervalDays,
          preferredHour: body.preferredHour,
          nextRebootAt,
        },
      });

      await prisma.activityLog.create({
        data: {
          userId: auth.userId,
          username: scope.username,
          userRole: scope.role,
          module: 'antennas',
          action: body.enabled ? 'ANTENNA_REBOOT_TIMER_ENABLED' : 'ANTENNA_REBOOT_TIMER_DISABLED',
          description: body.enabled
            ? `تفعيل مؤقت إعادة تشغيل الأنتينا ${node.name} كل ${body.intervalDays} يوم الساعة ${body.preferredHour}:00 بتوقيت عدن${body.watchdogEnabled ? ' + حارس التجمّد الذكي' : ''}`
            : `تحديث إعدادات مؤقت الأنتينا ${node.name}${body.watchdogEnabled ? ' (حارس التجمّد مفعّل)' : ''}`,
          metadata: JSON.stringify({
            nodeId: node.id,
            deviceOs: body.deviceOs,
            intervalDays: body.intervalDays,
            preferredHour: body.preferredHour,
            watchdogEnabled: body.watchdogEnabled,
            nextRebootAt: nextRebootAt?.toISOString() ?? null,
          }),
        },
      });

      return NextResponse.json(
        {
          success: true,
          schedule: {
            enabled: saved.enabled,
            watchdogEnabled: saved.watchdogEnabled,
            deviceOs: saved.deviceOs,
            intervalDays: saved.intervalDays,
            preferredHour: saved.preferredHour,
            nextRebootAt: saved.nextRebootAt ? saved.nextRebootAt.toISOString() : null,
            snippet: buildDeviceScheduleSnippet({
              deviceOs: body.deviceOs,
              intervalDays: body.intervalDays,
              preferredHour: body.preferredHour,
              address: node.address,
            }),
          },
        },
        { headers }
      );
    }

    const deviceOs = (body.deviceOs ??
      (node.rebootSchedule?.deviceOs === 'routeros' ? 'routeros' : 'airos')) as AntennaDeviceOs;

    if (body.action === 'backup_config') {
      const result = await executeAntennaSshAction(node, deviceOs, 'backup_config');
      const safeName = node.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'antenna';
      const stamp = new Date().toISOString().slice(0, 10);
      const ext = deviceOs === 'routeros' ? 'rsc' : 'cfg';
      const filename = `${safeName}-${node.address}-${stamp}.${ext}`;

      await prisma.activityLog.create({
        data: {
          userId: auth.userId,
          username: scope.username,
          userRole: scope.role,
          module: 'antennas',
          action: 'ANTENNA_CONFIG_BACKUP',
          description: `تنزيل نسخة احتياطية لإعدادات الأنتينا ${node.name} (${filename})`,
          metadata: JSON.stringify({ nodeId: node.id, deviceOs, filename, sizeBytes: result.output.length }),
        },
      });

      return NextResponse.json(
        {
          success: true,
          command: result.command,
          filename,
          content: result.output,
          sizeBytes: Buffer.byteLength(result.output, 'utf8'),
        },
        { headers }
      );
    }

    if (body.action === 'quick_check') {
      const result = await executeAntennaSshAction(node, deviceOs, 'quick_check');
      return NextResponse.json(
        {
          success: true,
          command: result.command,
          output: result.output,
          checkedAt: new Date().toISOString(),
        },
        { headers }
      );
    }

    if (body.action === 'wireless_reset') {
      const result = await executeAntennaSshAction(node, deviceOs, 'wireless_reset');
      await prisma.activityLog.create({
        data: {
          userId: auth.userId,
          username: scope.username,
          userRole: scope.role,
          module: 'antennas',
          action: 'ANTENNA_WIRELESS_RESET',
          description: `إعادة تهيئة البث اللاسلكي للأنتينا ${node.name} (${node.address})`,
          metadata: JSON.stringify({ nodeId: node.id, deviceOs, command: result.command }),
        },
      });
      return NextResponse.json(
        { success: true, command: result.command, output: result.output },
        { headers }
      );
    }

    // action === 'reboot_now'
    try {
      const result = await executeAntennaSshAction(node, deviceOs, 'reboot');
      const now = new Date();
      await prisma.antennaRebootSchedule.upsert({
        where: { nodeId: node.id },
        create: {
          nodeId: node.id,
          deviceOs,
          enabled: false,
          intervalDays: 7,
          preferredHour: 4,
          lastRebootAt: now,
          lastRebootStatus: 'SUCCESS',
          lastRebootError: null,
          lastRebootTrigger: 'MANUAL',
          rebootCount: 1,
          createdBy: auth.userId,
        },
        update: {
          lastRebootAt: now,
          lastRebootStatus: 'SUCCESS',
          lastRebootError: null,
          lastRebootTrigger: 'MANUAL',
          rebootCount: { increment: 1 },
        },
      });
      await prisma.activityLog.create({
        data: {
          userId: auth.userId,
          username: scope.username,
          userRole: scope.role,
          module: 'antennas',
          action: 'ANTENNA_MANUAL_REBOOT',
          description: `إعادة تشغيل فورية عبر SSH للأنتينا ${node.name} (${node.address})`,
          metadata: JSON.stringify({ nodeId: node.id, deviceOs, command: result.command }),
        },
      });
      return NextResponse.json(
        { success: true, command: result.command, output: result.output, rebootedAt: now.toISOString() },
        { headers }
      );
    } catch (err) {
      const msg = getErrorMessage(err);
      await prisma.antennaRebootSchedule.upsert({
        where: { nodeId: node.id },
        create: {
          nodeId: node.id,
          deviceOs,
          enabled: false,
          intervalDays: 7,
          preferredHour: 4,
          lastRebootAt: new Date(),
          lastRebootStatus: 'FAILED',
          lastRebootError: msg.slice(0, 250),
          lastRebootTrigger: 'MANUAL',
          createdBy: auth.userId,
        },
        update: {
          lastRebootAt: new Date(),
          lastRebootStatus: 'FAILED',
          lastRebootError: msg.slice(0, 250),
          lastRebootTrigger: 'MANUAL',
        },
      });
      return NextResponse.json({ success: false, error: msg }, { status: 502, headers });
    }
  } catch (error) {
    log.error({ err: getErrorMessage(error) }, 'Antenna quick service action failed');
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) || 'تعذّر تنفيذ أمر الأنتينا.' },
      { status: 500, headers }
    );
  }
}
