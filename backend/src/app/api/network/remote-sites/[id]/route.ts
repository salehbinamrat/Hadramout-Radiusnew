import { gateways, command, exclusive, freshManagement, inspectSite, matchesGatewayTarget, retiredPrefix, sameOrigin } from '@/server/services/network/gateway-registry';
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
import { radiusServerAddress } from '@/server/network/radius-endpoint';
import { pinnedPath } from '@/server/services/network/standalone-path';
import { invokeRemoteSiteHelper } from '@/server/services/network/remote-site-helper';

const log = createLogger('api:network:remote-sites:id');

const gatewayTarget = {
  gatewayId:z.string().optional(),revision:z.string().optional(),routerRevision:z.string().nullable().optional(),
};
const patchSchema = z.object({
  ...gatewayTarget,
  action: z.enum([
    'update_meta',
    'preview_dell',
    'apply_dell',
    'rollback_dell',
    'enable_radius',
    'disable_radius',
    'retry_radius',
    'reconnect',
  ]),
  authorized: z.boolean().optional(),
  wgPublicKey: z.string().trim().max(64).optional().nullable(),
  existingPeer: z.boolean().optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

const deleteSchema = z.object({
  ...gatewayTarget,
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
          username: true,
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

  const snippets = site.onboardingMode.startsWith('gw_') ? null : generateRemoteSiteSnippets({
    managementRequested:Boolean(site.router?.username),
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

  const {router,...meta}=site;
  const {username,...publicRouter}=router??{};
  return NextResponse.json({ site: { ...meta,router:router?publicRouter:null,snippets } }, { headers: { 'Cache-Control': 'private, no-store' } });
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
    include: { router: { select: { id:true, name:true, authMode:true, isActive:true, nasname:true, ipAddress:true, port:true, username:true, updatedAt:true } } },
  });
  if (!site) {
    return NextResponse.json({ error: 'الموقع البعيد غير موجود.' }, { status: 404 });
  }

  const body = parsed.data;
  const managed = site.onboardingMode.startsWith('gw_');
  if (managed) {
    const allowed = await requireGlobalOperation(requirePermission('routers.manage'));
    if(!allowed.authorized) return allowed.response;
    if(allowed.userId!==authCheck.userId)return NextResponse.json({error:'انتهى التفويض.'},{status:403});
    if (!matchesGatewayTarget(body,site))
      return NextResponse.json({error:'تغيّر هدف طلب RADIUS. حدّث الموقع وأعد الفحص.'},{status:409});
    if (!sameOrigin(req) || !body.action.endsWith('_radius') || site.existingPeer || !site.dellApplied || ['recovering','isolating','isolated','stopping'].includes(site.status))
      return NextResponse.json({error:'استخدم إدارة البوابات السحابية لإتمام الربط الموثّق أولاً.'},{status:409});
  }
  const standalone = site.onboardingMode.startsWith('aws_');
  const restricted = standalone || ['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'');
  if (restricted && (body.action.endsWith('_dell') || body.action === 'reconnect' ||
      (!standalone && site.dellApplied && body.action.endsWith('_radius')))) {
    return NextResponse.json({error:'لا يُسمح بإجراء تغييرات على خادم محلي في التشغيل المستقل.'},{status:409});
  }

  if (site.status === 'radius_pending' && body.action !== 'retry_radius' && body.action !== 'disable_radius') {
    return NextResponse.json({error:'أكمل مزامنة RADIUS المعلّقة أولًا.'},{status:409});
  }
  const perform = async () => {
    switch (body.action) {
      case 'update_meta': {
        if (site.kind==='v6_l2tp' && (body.wgPublicKey || body.existingPeer))
          return NextResponse.json({error:'لا يستخدم L2TP مفتاح WireGuard.'},{status:400});
        if (body.wgPublicKey && !isValidWgPublicKey(body.wgPublicKey)) {
          return NextResponse.json({ error: 'صيغة المفتاح العام لـ WireGuard غير صالحة.' }, { status: 400 });
        }
        const changingKey=body.wgPublicKey!==undefined && (body.wgPublicKey||null)!==site.wgPublicKey;
        if(changingKey){
          const grant=await requireGlobalOperation(requirePermission('routers.manage'));
          if(!body.authorized||!grant.authorized||grant.userId!==authCheck.userId)
            return NextResponse.json({error:'يلزم اعتماد المدير لتغيير مفتاح النظير.'},{status:403});
        }
        if(changingKey && (site.radiusEnabled||site.dellApplied||site.existingPeer))
          return NextResponse.json({error:'اعزل النظير النشط وراجع إلغاء المفتاح قبل استبداله.'},{status:409});
        const updated = await prisma.$transaction(async tx=>{
          if(changingKey && body.wgPublicKey && await tx.remoteSite.findFirst({where:{id:{not:id},wgPublicKey:body.wgPublicKey}}))return null;
          return tx.remoteSite.update({
          where: { id, updatedAt: site.updatedAt },
          data: {
            ...(body.wgPublicKey !== undefined || body.existingPeer !== undefined ? {
              lastVerifiedAt: null, lastReturnRouteOk: false, lastApiReachable: false,
              lastHandshakeAgeSec: null, lastRadiusValidated: false, status: 'configured',
            } : {}),
            wgPublicKey: body.wgPublicKey !== undefined ? (body.wgPublicKey || null) : site.wgPublicKey,
            existingPeer: body.existingPeer !== undefined ? body.existingPeer : site.existingPeer,
            notes: body.notes !== undefined ? body.notes : site.notes,
          },
        });
        },{isolationLevel:'Serializable'});
        if(!updated)return NextResponse.json({error:'المفتاح العام محجوز لنظير آخر.'},{status:409});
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
          where: { id, updatedAt: site.updatedAt },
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
          where: { id, updatedAt: site.updatedAt },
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

      case 'retry_radius':
      case 'enable_radius':
      case 'disable_radius': {
        if (body.authorized !== true) {
          return NextResponse.json(
            { error: 'تفعيل أو إيقاف مصادقة RADIUS يتطلب تفويضاً صريحاً ومستقلاً.' },
            { status: 403 },
          );
        }
        const retry = body.action === 'retry_radius';
        const enabling = retry ? site.radiusEnabled : body.action === 'enable_radius';
        const router = site.router;
        if (retry && site.status !== 'radius_pending') {
          return NextResponse.json({ error: 'لا توجد مزامنة معلّقة.' }, { status: 409 });
        }
        if ((enabling && !router) || (router && (router.id !== site.routerId ||
            router.nasname !== site.nasSourceIp || (enabling && (!router.isActive ||
            router.ipAddress !== site.nasSourceIp || router.port !== site.apiPort)) ||
            (retry && router.authMode !== (enabling ? 'radius' : 'local'))))) {
          return NextResponse.json({error:'تحقق من ربط الراوتر وعنوانه ووضع المصادقة ثم أعد الفحص.'},{status:409});
        }
        const pinned=site.onboardingMode==='aws_pinned_manual';
        if (enabling && !retry && !pinned && (standalone || managed) && (!site.lastReturnRouteOk || !site.lastApiReachable || !site.lastVerifiedAt ||
            +site.lastVerifiedAt > Date.now() || Date.now()- +site.lastVerifiedAt > 300000 ||
            (router && router.updatedAt > site.lastVerifiedAt))) {
          return NextResponse.json({error:'تحقق من مسار العودة واتصال API بعد آخر تعديل وخلال آخر خمس دقائق.'},{status:409});
        }
        if (managed && (!enabling || !site.radiusEnabled) && await prisma.appFlag.findUnique({where:{key:'links.radius.'+site.id}}))
          return NextResponse.json({error:'أزل مدخل RADIUS المُدار من الراوتر أولًا.'},{status:409});
        if (managed && enabling && !retry && (!freshManagement(site) || !(await (site.kind==='v6_l2tp'?(await import('@/server/managed-links')).inspectPpp(site):inspectSite(site))).ready || !freshManagement(site)))
          return NextResponse.json({error:'تغيّر اتصال الموقع. أعد التحقق من الطرفين.'},{status:409});
        // Inspection and lock acquisition can outlive the original grants.
        const allowed=async()=>{
          for(const permission of ['routers.edit','routers.manage'] as const){
            const grant=await requireGlobalOperation(requirePermission(permission));
            if(!grant.authorized || grant.userId!==authCheck.userId)return false;
          }
          return true;
        };
        if(pinned && enabling){
          if(!site.wgPublicKey||site.existingPeer||site.kind==='v6_l2tp'||radiusServerAddress()!==site.hubTunnelIp||
             site.hubTunnelIp!==site.dellTunnelIp || !await allowed())
            return NextResponse.json({error:'راجع المفتاح العام المعتمد وعنوان خدمة الراديوس المقيد بواجهة AWS والتفويض.'},{status:409});
          const targets=[...new Set([site.tunnelIp,site.nasSourceIp])];
          const observation=await invokeRemoteSiteHelper({action:'status',iface:site.wgInterface,
            expectedPeer:site.wgPublicKey,siteIps:targets},false);
          if(!pinnedPath(observation,site.hubTunnelIp,targets))
            return NextResponse.json({error:'لم نثبت هوية النظير والمصافحة ومسارات العودة. لم تُفعّل المصادقة.'},{status:409});
        }
        if((managed||pinned) && !await allowed())
          return NextResponse.json({error:'انتهى تفويض تغيير RADIUS. لم يُحفظ الطلب.'},{status:403});
        if (!managed && !retry && !standalone && site.dellApplied) {
          const helperRes = await invokeRemoteSiteHelper(
            {
              action: 'apply_site',
              authorized: true,
              iface: site.wgInterface,
              tunnelIp: site.tunnelIp,
              nasSourceIp: site.nasSourceIp,
              enableRadius: enabling,
              revokeRadius: !enabling,
            },
            true,
          );
          if (!helperRes.ok) {
            return NextResponse.json(
              { error: helperRes.error || 'تعذّر تحديث قواعد جدار الحماية لـ RADIUS على خادم Dell.' },
              { status: 400 },
            );
          }
        }

        // Commit the pending state before the privileged helper reads its locked
        // NAS snapshot. A timeout or worker restart must leave a visible retry.
        const pending = await prisma.$transaction(async (tx) => {
          if (router) {
            if (enabling && await tx.router.findFirst({
              where: { id: { not: router.id }, OR: [{ nasname: site.nasSourceIp }, { ipAddress: site.nasSourceIp }] },
              select: { id: true },
            })) return null;
            if (!retry) await tx.router.update({
              where: { id: router.id, updatedAt: router.updatedAt },
              data: { authMode: enabling ? 'radius' : 'local' },
            });
          }
          return tx.remoteSite.update({
            where: { id, updatedAt: site.updatedAt, routerId: site.routerId,
              ...(managed && retry && router && {router:{is:{updatedAt:router.updatedAt}}}) },
            data: {
              status: 'radius_pending',
              radiusEnabled: enabling,
              onboardingMode: (managed||pinned) ? site.onboardingMode : (standalone ? 'aws_' : '') + (enabling ? 'radius_enabled' : 'management_only'),
              lastRadiusValidated: false, lastVerifiedAt: null, lastApiReachable: false,
              lastReturnRouteOk: false, lastHandshakeAgeSec: null,
            },
            include: { router: { select: { id:true, name:true, authMode:true, updatedAt:true } } },
          });
        }, { isolationLevel: 'Serializable' });
        if (!pending) return NextResponse.json({error:'عنوان المصدر مرتبط براوتر آخر.'},{status:409});

        await invalidateKey(CACHE_KEYS.routers).catch(() => undefined);
        let radiusSyncWarning: string | null = null;
        let updated = pending;
        try {
          if(managed){
            const g=(await gateways()).find(g=>g.id===site.onboardingMode);
            if(!g) throw Error('MISSING_GATEWAY');
            // Each external step may outlive the grant or NAS snapshot. Leave the
            // existing pending intent visible if either changes between steps.
            const checkPending=async()=>{
              if(!await allowed() || !await prisma.remoteSite.findFirst({
                where:{id,updatedAt:pending.updatedAt,status:'radius_pending',onboardingMode:g.id,
                  routerId:pending.routerId,router:pending.router?{is:{updatedAt:pending.router.updatedAt}}:null},
                select:{id:true},
              }))throw Error('SYNC_REVIEW_REQUIRED');
            };
            await checkPending();
            if(site.kind==='v6_l2tp')await (await import('@/server/managed-links')).pppCommand(g,'apply',pending);
            else await command(g,'apply',pending);
            await checkPending();
          }
          await reloadFreeRadius();
          // Commit the receipt boundary with the successful reload, never with the pending intent.
          updated = await prisma.$transaction(async tx => {
            const synced = await tx.remoteSite.update({
              where: {
                id, updatedAt: pending.updatedAt, status: 'radius_pending', radiusEnabled: enabling,
                routerId: site.routerId,
                ...(pending.router && { router: { is: {
                  updatedAt: pending.router.updatedAt, nasname: site.nasSourceIp,
                  authMode: enabling ? 'radius' : 'local', ...(enabling && { isActive: true }),
                } } }),
              },
              data: { status: 'configured' },
              include: { router: { select: { id:true, name:true, authMode:true, updatedAt:true } } },
            });
            if (managed) {
              const key='links.accounting.'+site.id;
              if (enabling) {
                const data={createdAt:synced.updatedAt,value:site.routerId};
                await tx.appFlag.upsert({where:{key},create:{key,...data},update:data});
              } else await tx.appFlag.deleteMany({where:{key}});
            }
            return synced;
          });
        } catch {
          radiusSyncWarning = 'حُفظ الطلب ولم تتأكد مزامنة تعريفات NAS. حدّث القائمة وأعد المزامنة قبل الاعتماد على التغيير.';
        }

        await logActivity({
          userId: authCheck.userId,
          username: authCheck.session?.user?.email || 'admin',
          status: radiusSyncWarning ? 'warning' : 'success',
          action: radiusSyncWarning ? 'REMOTE_SITE_RADIUS_PENDING' : enabling ? 'REMOTE_SITE_RADIUS_ENABLED' : 'REMOTE_SITE_RADIUS_DISABLED',
          module: 'network',
          description: `${enabling ? 'تفعيل' : 'إيقاف'} مصادقة RADIUS للموقع #${site.slot} (${site.nasSourceIp})`,
          metadata: { siteId: site.id, nasSourceIp: site.nasSourceIp, enabling, retry },
        }).catch(() => undefined);

        const snippets = generateRemoteSiteSnippets({
          managementRequested:Boolean(site.router?.username),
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
          site: { ...updated, router: updated.router ? { id: updated.router.id, name: updated.router.name, authMode: updated.router.authMode } : null, snippets:managed?null:snippets },
          warning: radiusSyncWarning,
          syncPending: Boolean(radiusSyncWarning),
          message: radiusSyncWarning ?? (managed && enabling ? 'جهُز طرف الخادم. أعد فحص الاتصال قبل تجهيز مدخل الراوتر.' : enabling
            ? 'تم تفعيل وضع RADIUS لهذا الموقع فقط. أدخل السر عبر قناة التجهيز المصرّح بها فقط. لا تعرض اللوحة السر.'
            : 'تمت إعادة الموقع إلى وضع الإدارة فقط (Management-Only).'),
        }, { status: radiusSyncWarning ? 202 : 200 });
      }
    }
  };
  try {
    return await (managed ? exclusive(site.onboardingMode,perform) : perform());
  } catch (err: unknown) {
    if (['P2025','P2034'].includes((err as {code?:string})?.code ?? '')) {
      return NextResponse.json({error:'تغيّرت بيانات الموقع أو الراوتر. راجع حالة المسار وحدّث القائمة.'},{status:409});
    }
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
  const site = await prisma.remoteSite.findUnique({ where: { id }, include: { router: { select: { authMode: true, updatedAt:true } } } });
  if (!site) {
    return NextResponse.json({ error: 'الموقع البعيد غير موجود.' }, { status: 404 });
  }

  const parsed = deleteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !parsed.data.authorized)
    return NextResponse.json({error:'أكّد تفويض حذف الموقع.'},{status:403});
  const opts = parsed.data;
  if(site.onboardingMode.startsWith('gw_')){
    const allowed = await requireGlobalOperation(requirePermission('routers.manage'));
    if(!allowed.authorized) return allowed.response;
    if(allowed.userId!==authCheck.userId)return NextResponse.json({error:'انتهى التفويض.'},{status:403});
    if(!matchesGatewayTarget(opts,site))
      return NextResponse.json({error:'تغيّرت بيانات الموقع أو الراوتر. راجع السجل قبل الحذف.'},{status:409});
    if(site.kind==='v6_l2tp'&&site.status==='suspended')
      return NextResponse.json({error:'اسحب عنوان PPP وبياناته بالتراجع قبل حذف السجل.'},{status:409});
    if(!sameOrigin(req)||opts.removeFromDell||site.dellApplied||
      !['saved','revoked','pending_bootstrap','suspended'].includes(site.status) ||
      await prisma.appFlag.findUnique({where:{key:'links.radius.'+site.id}}))
      return NextResponse.json({error:'اسحب ربط الموقع من البوابة أولاً.'},{status:409});
  }
  if (opts.removeFromDell && (site.onboardingMode.startsWith('aws_') || ['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'')))
    return NextResponse.json({error:'التشغيل المستقل لا يعدّل خادمًا محليًا.'},{status:409});

  if (site.radiusEnabled || site.router?.authMode === 'radius' || site.status === 'radius_pending') {
    return NextResponse.json({ error: 'أوقف RADIUS وأكمل المزامنة قبل حذف الموقع.' }, { status: 409 });
  }
  if (opts.removeRouterRecord) {
    const manage = await requireGlobalOperation(requirePermission('routers.manage'));
    if (!manage.authorized) return manage.response;
  }
  if (opts.removeFromDell && opts.removeRouterRecord) {
    return NextResponse.json({ error: 'افصل إزالة المسار عن حذف الراوتر.' }, { status: 409 });
  }
  let helperResult = null;
  try {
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
      if (!helperResult.ok) {
        return NextResponse.json({ error: helperResult.error || 'تعذّرت إزالة الموقع من خادم Dell.' }, { status: 400 });
      }
    }

    const removed = await prisma.$transaction(async (tx) => {
      const routerId = site.routerId;
      if (routerId) {
        const locked = await tx.$queryRaw<{authMode:string}[]>`SELECT authMode FROM nas WHERE id=${routerId} FOR UPDATE`;
        if (locked.length !== 1 || locked[0].authMode === 'radius') return false;
        // SET NULL on a voucher would silently expand its allowed NAS scope.
        if (opts.removeRouterRecord && (
          await tx.hotspotVoucher.findFirst({ where: { routerId }, select: { id: true } }) ||
          await tx.pppoeUser.findFirst({ where: { routerId }, select: { id: true } }) ||
          await tx.remoteSite.findFirst({ where: { routerId, id: { not: id } }, select: { id: true } })
        )) return false;
      }
      if (site.onboardingMode.startsWith('gw_')) await tx.appFlag.deleteMany({where:{OR:[
        {key:{in:['links.join.'+id,'links.preview.'+id,'links.accounting.'+id,'links.isolation.'+id]}},{key:{startsWith:retiredPrefix(id)}},
      ]}});
      await tx.remoteSite.delete({ where: { id, updatedAt: site.updatedAt, routerId,
        ...(site.onboardingMode.startsWith('gw_') && site.router && {router:{is:{updatedAt:site.router.updatedAt}}}) } });
      if (opts.removeRouterRecord && routerId) await tx.router.delete({ where: { id: routerId } });
      return true;
    }, { isolationLevel: 'Serializable' });
    if (!removed) return NextResponse.json({ error: helperResult ?
      'أزيل المسار وبقي السجل. راجع وضع الراوتر.' : 'راجع ارتباطات الراوتر والكروت والمشتركين قبل الحذف.' }, { status: 409 });

    await invalidateKey(CACHE_KEYS.routers).catch(() => undefined);
    await logActivity({
      userId: authCheck.userId,
      username: authCheck.session?.user?.email || 'admin',
      action: 'REMOTE_SITE_REMOVED',
      module: 'network',
      description: `إزالة الموقع البعيد #${site.slot} (${site.name} - ${site.tunnelIp}) دون المساس بنفق AWS–Dell أو المواقع الأخرى`,
      metadata: { siteId: site.id, tunnelIp: site.tunnelIp, removeFromDell: opts.removeFromDell, removeRouterRecord: opts.removeRouterRecord },
    }).catch(() => undefined);

    return NextResponse.json({
      success: true,
      helper: helperResult,
      message: opts.removeRouterRecord ? 'حُذف سجل الموقع والراوتر دون تعديل النفق.' :
        helperResult ? 'أزيل المسار وسجل الموقع. بقي سجل الراوتر.' : 'حُذف سجل الموقع فقط. لم تتغير إعدادات النفق أو سجل الراوتر.',
    });
  } catch (err: unknown) {
    log.error({ siteId: id, err: getErrorMessage(err) }, 'Remote site DELETE error');
    const conflict = ['P2003','P2025','P2034'].includes((err as {code?:string})?.code ?? '');
    return NextResponse.json({ error: helperResult ? 'أزيل المسار وتعذّر تأكيد حذف السجل. راجع حالة الموقع.' :
      'تعذّر حذف السجلات معًا. حدّث القائمة وراجع الارتباطات.', routeRemoved: Boolean(helperResult) },
      { status: conflict ? 409 : 500 });
  }
}
