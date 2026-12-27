import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { getErrorMessage } from '@/lib/error-utils';
import { logActivity } from '@/server/services/activity-log.service';
import { reloadFreeRadius } from '@/server/services/radius/freeradius.service';
import { invalidateKey, CACHE_KEYS } from '@/server/cache/redis';
import {
  generateRemoteSiteSnippets,
  isValidWgPublicKey,
  type RemoteSiteKind,
} from '@/server/services/network/remote-site-planner';
import { invokeRemoteSiteHelper } from '@/server/services/network/remote-site-helper';

const log = createLogger('api:network:remote-sites:id');

const patchSchema = z.object({
  action: z.enum([
    'update_meta',
    'preview_dell',
    'apply_dell',
    'rollback_dell',
    'enable_radius',
    'disable_radius',
    'reconnect',
  ]),
  authorized: z.boolean().optional(),
  wgPublicKey: z.string().trim().max(64).optional().nullable(),
  existingPeer: z.boolean().optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

const deleteSchema = z.object({
  removeFromDell: z.boolean().default(false),
  removeRouterRecord: z.boolean().default(false),
  authorized: z.boolean().default(false),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const authCheck = await requireGlobalOperation(requirePermission('routers.view'));
  if (!authCheck.authorized) return authCheck.response;

  const { id } = await context.params;
  const site = await prisma.remoteSite.findUnique({
    where: { id },
    include: {
      router: {
        select: {
          id: true,
          name: true,
          shortname: true,
          nasname: true,
          ipAddress: true,
          port: true,
          authMode: true,
          isActive: true,
        },
      },
    },
  });

  if (!site) {
    return NextResponse.json({ error: 'الموقع البعيد غير موجود.' }, { status: 404 });
  }

  const snippets = generateRemoteSiteSnippets({
    name: site.name,
    slot: site.slot,
    kind: (site.kind === 'relay' ? 'relay' : site.kind === 'v6_l2tp' ? 'v6_l2tp' : 'v7') as RemoteSiteKind,
    routerOsVersion: site.routerOsVersion,
    tunnelIp: site.tunnelIp,
    nasSourceIp: site.nasSourceIp,
    wgPublicKey: site.wgPublicKey,
    existingPeer: site.existingPeer,
    hubPublicIp: site.hubPublicIp,
    hubTunnelIp: site.hubTunnelIp,
    awsOnly: site.onboardingMode.startsWith('aws_'),
    dellTunnelIp: site.dellTunnelIp,
    wgInterface: site.wgInterface,
    wgPort: site.wgPort,
    apiPort: site.apiPort,
    coaPort: site.coaPort,
    radiusEnabled: site.radiusEnabled,
  });

  return NextResponse.json({ site: { ...site, snippets } }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const limited = await rateLimit(req, RateLimitPresets.strict);
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

  const authCheck = await requireGlobalOperation(requirePermission('routers.edit'));
  if (!authCheck.authorized) return authCheck.response;

  const parsed = await parseBody(req, patchSchema);
  if (parsed.error) return parsed.error;

  const { id } = await context.params;
  const site = await prisma.remoteSite.findUnique({
    where: { id },
    include: { router: { select:{id:true,name:true,authMode:true} } },
  });
  if (!site) {
    return NextResponse.json({ error: 'الموقع البعيد غير موجود.' }, { status: 404 });
  }

  const body = parsed.data;
  const standalone = site.onboardingMode.startsWith('aws_');
  const restricted = standalone || process.env.RADIUSPLUS_DEPLOYMENT_MODE === 'aws';
  if (restricted && (body.action.endsWith('_dell') || body.action === 'reconnect' ||
      (!standalone && site.dellApplied && body.action.endsWith('_radius')))) {
    return NextResponse.json({error:'لا يُسمح بإجراء تغييرات على خادم محلي في التشغيل المستقل.'},{status:409});
  }

  try {
    switch (body.action) {
      case 'update_meta': {
        if (body.wgPublicKey && !isValidWgPublicKey(body.wgPublicKey)) {
          return NextResponse.json({ error: 'صيغة المفتاح العام لـ WireGuard غير صالحة.' }, { status: 400 });
        }
        const updated = await prisma.remoteSite.update({
          where: { id },
          data: {
            wgPublicKey: body.wgPublicKey !== undefined ? (body.wgPublicKey || null) : site.wgPublicKey,
            existingPeer: body.existingPeer !== undefined ? body.existingPeer : site.existingPeer,
            notes: body.notes !== undefined ? body.notes : site.notes,
          },
        });
        return NextResponse.json({ site: updated, message: 'تم تحديث بيانات الموقع.' });
      }

      case 'preview_dell': {
        const preview = await invokeRemoteSiteHelper(
          {
            action: 'preview',
            iface: site.wgInterface,
            tunnelIp: site.tunnelIp,
            nasSourceIp: site.nasSourceIp,
            enableRadius: site.radiusEnabled,
            ...(site.wgPublicKey ? { wgPublicKey: site.wgPublicKey } : {}),
          },
          false,
        );
        return NextResponse.json({ preview }, { status: preview.ok ? 200 : 400 });
      }

      case 'apply_dell':
      case 'reconnect': {
        if (body.authorized !== true) {
          return NextResponse.json(
            { error: 'يلزم تأكيد التفويض الصريح قبل تعديل إعدادات خادم Dell.' },
            { status: 403 },
          );
        }
        const res = await invokeRemoteSiteHelper(
          {
            action: 'apply_site',
            authorized: true,
            iface: site.wgInterface,
            tunnelIp: site.tunnelIp,
            nasSourceIp: site.nasSourceIp,
            enableRadius: site.radiusEnabled,
            ...(site.wgPublicKey ? { wgPublicKey: site.wgPublicKey } : {}),
          },
          true,
        );
        if (!res.ok) {
          const statusCode = res.code === 'LOCK_BUSY' ? 409 : res.code === 'HELPER_NOT_INSTALLED' ? 503 : 400;
          return NextResponse.json({ error: res.error || 'تعذّر تطبيق التعديل على خادم Dell.', helper: res }, { status: statusCode });
        }

        const updated = await prisma.remoteSite.update({
          where: { id },
          data: {
            dellApplied: true,
            dellAppliedAt: new Date(),
            lastBackupPath: typeof res.backupPath === 'string' ? res.backupPath : site.lastBackupPath,
            lastReturnRouteOk: true,
            status: 'dell_applied',
            lastVerifiedAt: null, lastHandshakeAgeSec: null, lastApiReachable: false, lastRadiusValidated: false,
          },
        });

        await logActivity({
          userId: authCheck.userId,
          username: authCheck.session?.user?.email || 'admin',
          action: body.action === 'reconnect' ? 'REMOTE_SITE_RECONNECTED' : 'REMOTE_SITE_DELL_APPLIED',
          module: 'network',
          description: `تطبيق مسار ونظير الموقع #${site.slot} (${site.tunnelIp}) على خادم Dell مع نسخة احتياطية`,
          metadata: { siteId: site.id, tunnelIp: site.tunnelIp, backupPath: res.backupPath },
        }).catch(() => undefined);

        return NextResponse.json({
          site: updated,
          helper: res,
          message: 'تم تطبيق التعديل على خادم Dell والتحقق من مسار العودة بنجاح دون مقاطعة نفق AWS–Dell.',
        });
      }

      case 'rollback_dell': {
        if (body.authorized !== true) {
          return NextResponse.json({ error: 'يلزم تأكيد التفويض الصريح لتنفيذ التراجع على خادم Dell.' }, { status: 403 });
        }
        const res = await invokeRemoteSiteHelper(
          { action: 'rollback', authorized: true, iface: site.wgInterface },
          true,
        );
        if (!res.ok) {
          return NextResponse.json({ error: res.error || 'تعذّر التراجع على خادم Dell.', helper: res }, { status: 400 });
        }
        const updated = await prisma.remoteSite.update({
          where: { id },
          data: { dellApplied: false, lastReturnRouteOk: false, lastVerifiedAt: null, lastHandshakeAgeSec: null, lastApiReachable: false, lastRadiusValidated: false, status: 'configured' },
        });
        await logActivity({
          userId: authCheck.userId,
          username: authCheck.session?.user?.email || 'admin',
          action: 'REMOTE_SITE_DELL_ROLLBACK',
          module: 'network',
          description: `استعادة آخر نسخة احتياطية لواجهة ${site.wgInterface} على خادم Dell`,
          metadata: { siteId: site.id, restoredFrom: res.restoredFrom },
        }).catch(() => undefined);

        return NextResponse.json({ site: updated, helper: res, message: 'تمت استعادة النسخة الاحتياطية على خادم Dell.' });
      }

      case 'enable_radius':
      case 'disable_radius': {
        if (body.authorized !== true) {
          return NextResponse.json(
            { error: 'تفعيل أو إيقاف مصادقة RADIUS يتطلب تفويضاً صريحاً ومستقلاً.' },
            { status: 403 },
          );
        }
        const enabling = body.action === 'enable_radius';

        if (enabling && !site.routerId) return NextResponse.json({error:'سجّل الراوتر أولًا.'},{status:409});
        if (enabling && standalone && (!site.lastReturnRouteOk || !site.lastApiReachable || !site.lastVerifiedAt ||
            +site.lastVerifiedAt > Date.now() || Date.now()- +site.lastVerifiedAt > 300000)) {
          return NextResponse.json({error:'تحقق من مسار العودة والاتصال بالراوتر خلال آخر خمس دقائق.'},{status:409});
        }
        if (!standalone && site.dellApplied) {
          const helperRes = await invokeRemoteSiteHelper(
            {
              action: 'apply_site',
              authorized: true,
              iface: site.wgInterface,
              tunnelIp: site.tunnelIp,
              nasSourceIp: site.nasSourceIp,
              enableRadius: enabling,
            },
            true,
          );
          if (!helperRes.ok && (enabling || helperRes.code !== 'HELPER_NOT_INSTALLED')) {
            return NextResponse.json(
              { error: helperRes.error || 'تعذّر تحديث قواعد جدار الحماية لـ RADIUS على خادم Dell.' },
              { status: 400 },
            );
          }
        }

        const updated = await prisma.$transaction(async (tx) => {
          if (site.routerId) {
            await tx.router.update({
              where: { id: site.routerId },
              data: { authMode: enabling ? 'radius' : 'local' },
            });
          }
          return tx.remoteSite.update({
            where: { id },
            data: {
              radiusEnabled: enabling,
              onboardingMode: (standalone ? 'aws_' : '') + (enabling ? 'radius_enabled' : 'management_only'),
              lastRadiusValidated: false,
            },
            include: { router: { select:{id:true,name:true,authMode:true} } },
          });
        });

        await invalidateKey(CACHE_KEYS.routers).catch(() => undefined);
        let radiusSyncWarning: string | null = null;
        if (enabling) {
          try {
            await reloadFreeRadius();
          } catch {
            radiusSyncWarning = 'تم تفعيل RADIUS للموقع لكن تعذّرت إعادة تحميل FreeRADIUS تلقائياً؛ أعد التحميل من صفحة FreeRADIUS.';
          }
        }

        await logActivity({
          userId: authCheck.userId,
          username: authCheck.session?.user?.email || 'admin',
          action: enabling ? 'REMOTE_SITE_RADIUS_ENABLED' : 'REMOTE_SITE_RADIUS_DISABLED',
          module: 'network',
          description: `${enabling ? 'تفعيل' : 'إيقاف'} مصادقة RADIUS للموقع #${site.slot} (${site.nasSourceIp})`,
          metadata: { siteId: site.id, nasSourceIp: site.nasSourceIp, enabling },
        }).catch(() => undefined);

        const snippets = generateRemoteSiteSnippets({
          name: updated.name,
          slot: updated.slot,
          kind: (updated.kind === 'relay' ? 'relay' : updated.kind === 'v6_l2tp' ? 'v6_l2tp' : 'v7') as RemoteSiteKind,
          routerOsVersion: updated.routerOsVersion,
          tunnelIp: updated.tunnelIp,
          nasSourceIp: updated.nasSourceIp,
          wgPublicKey: updated.wgPublicKey,
          existingPeer: updated.existingPeer,
          hubPublicIp: updated.hubPublicIp,
          hubTunnelIp: updated.hubTunnelIp,
          dellTunnelIp: updated.dellTunnelIp,
          wgInterface: updated.wgInterface,
          wgPort: updated.wgPort,
          apiPort: updated.apiPort,
          coaPort: updated.coaPort,
          radiusEnabled: enabling,
          awsOnly: standalone,
        });

        return NextResponse.json({
          site: { ...updated, router: updated.router ? { id: updated.router.id, name: updated.router.name, authMode: updated.router.authMode } : null, snippets },
          warning: radiusSyncWarning,
          message: enabling
            ? 'تم تفعيل وضع RADIUS لهذا الموقع فقط. أدخل السر عبر قناة التجهيز المصرّح بها فقط. لا تعرض اللوحة السر.'
            : 'تمت إعادة الموقع إلى وضع الإدارة فقط (Management-Only).',
        });
      }
    }
  } catch (err: unknown) {
    log.error({ siteId: id, action: body.action, err: getErrorMessage(err) }, 'Remote site PATCH error');
    return NextResponse.json({ error: 'تعذّر إتمام العملية على الموقع البعيد.' }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const limited = await rateLimit(req, RateLimitPresets.strict);
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

  const authCheck = await requireGlobalOperation(requirePermission('routers.delete'));
  if (!authCheck.authorized) return authCheck.response;

  const { id } = await context.params;
  const site = await prisma.remoteSite.findUnique({ where: { id } });
  if (!site) {
    return NextResponse.json({ error: 'الموقع البعيد غير موجود.' }, { status: 404 });
  }

  const parsed = deleteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !parsed.data.authorized)
    return NextResponse.json({error:'أكّد تفويض حذف الموقع.'},{status:403});
  const opts = parsed.data;
  if (opts.removeFromDell && (site.onboardingMode.startsWith('aws_') || process.env.RADIUSPLUS_DEPLOYMENT_MODE === 'aws'))
    return NextResponse.json({error:'التشغيل المستقل لا يعدّل خادمًا محليًا.'},{status:409});

  try {
    let helperResult = null;
    if (opts.removeFromDell) {
      if (!opts.authorized) {
        return NextResponse.json({ error: 'يلزم تأكيد التفويض لإزالة مسارات الموقع من خادم Dell.' }, { status: 403 });
      }
      helperResult = await invokeRemoteSiteHelper(
        {
          action: 'remove_site',
          authorized: true,
          iface: site.wgInterface,
          tunnelIp: site.tunnelIp,
          nasSourceIp: site.nasSourceIp,
        },
        true,
      );
      if (!helperResult.ok && helperResult.code !== 'HELPER_NOT_INSTALLED') {
        return NextResponse.json({ error: helperResult.error || 'تعذّرت إزالة الموقع من خادم Dell.' }, { status: 400 });
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.remoteSite.delete({ where: { id } });
      if (opts.removeRouterRecord && site.routerId) {
        await tx.router.delete({ where: { id: site.routerId } }).catch(() => undefined);
      }
    });

    await invalidateKey(CACHE_KEYS.routers).catch(() => undefined);
    await logActivity({
      userId: authCheck.userId,
      username: authCheck.session?.user?.email || 'admin',
      action: 'REMOTE_SITE_REMOVED',
      module: 'network',
      description: `إزالة الموقع البعيد #${site.slot} (${site.name} - ${site.tunnelIp}) دون المساس بنفق AWS–Dell أو المواقع الأخرى`,
      metadata: { siteId: site.id, tunnelIp: site.tunnelIp, removeFromDell: opts.removeFromDell },
    }).catch(() => undefined);

    return NextResponse.json({
      success: true,
      helper: helperResult,
      message: 'تمت إزالة الموقع المحدد بأمان دون التأثير على نفق AWS–Dell أو بقية المواقع.',
    });
  } catch (err: unknown) {
    log.error({ siteId: id, err: getErrorMessage(err) }, 'Remote site DELETE error');
    return NextResponse.json({ error: 'تعذّرت إزالة الموقع البعيد.' }, { status: 500 });
  }
}
