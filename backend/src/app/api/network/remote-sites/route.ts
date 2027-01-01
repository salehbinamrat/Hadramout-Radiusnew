import {prefixIssue} from '@/server/services/network/site-prefix';
import { unpairPrefix, gateways, matches, publicKey, sameOrigin } from '@/server/services/network/gateway-registry';
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { createLogger } from '@/server/logger';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';
import { getErrorMessage } from '@/lib/error-utils';
import { logActivity } from '@/server/services/activity-log.service';
import { nasSecretInUse } from '@/server/services/network/nas-secret';
import { encryptSecret, encryptSecretIfConfigured } from '@/server/crypto/secret-vault';
import { invalidateKey, CACHE_KEYS } from '@/server/cache/redis';
import {
  generateRemoteSiteSnippets,
  suggestNextSlot,
  resolveRouterProfile,
  validateRemoteSitePlan,
  type RemoteSiteKind,
} from '@/server/services/network/remote-site-planner';
import {
  invokeRemoteSiteHelper,
  isRemoteSiteHelperInstalled,
} from '@/server/services/network/remote-site-helper';

import { radiusServerAddress } from '@/server/network/radius-endpoint';

const log = createLogger('api:network:remote-sites');

const createRemoteSiteSchema = z.object({
  nasKey:z.string().regex(/^[A-Za-z0-9_!@%+=.-]{16,96}$/).optional(),
  lanPrefix:z.string().trim().max(18).optional(),
  board:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 +_.-]{1,63}$/).optional(),
  featuresChecked:z.literal(true).optional(),
  gatewayId: z.string().regex(/^gw_[0-9a-f]{24}$/).optional(),
  name: z.string().trim().min(2).max(120),
  slot: z.coerce.number().int().min(3).max(999999),
  kind: z.enum(['v7', 'v6_l2tp', 'relay']).default('v7'),
  routerOsVersion: z.string().min(1).max(80).optional(),
  tunnelIp: z.string().trim().min(7).max(45),
  nasSourceIp: z.string().trim().min(7).max(45).optional(),
  wgPublicKey: z.string().trim().max(64).optional().nullable(),
  existingPeer: z.boolean().default(false),
  hubPublicIp: z.string().trim().min(7).max(45),
  hubTunnelIp: z.string().trim().min(7).max(45),
  awsOnly: z.boolean().default(false),
  dellTunnelIp: z.string().trim().max(45).optional(),
  wgInterface: z.string().trim().min(1).max(15).default('hrwg'),
  wgPort: z.coerce.number().int().min(1024).max(65535).default(51820),
  apiPort: z.coerce.number().int().min(1).max(65535).default(8728),
  coaPort: z.coerce.number().int().min(1).max(65535).default(3799),
  apiUsername: z.string().trim().max(120).optional().nullable(),
  apiPassword: z.string().max(191).optional().nullable(),
  registerRouter: z.boolean().default(true),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export async function GET() {
  const authCheck = await requireGlobalOperation(requirePermission('routers.view'));
  if (!authCheck.authorized) return authCheck.response;

  try {
    const awsOnly = ['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'');
    const [sites, preflight] = await Promise.all([
      prisma.remoteSite.findMany({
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
        orderBy: { slot: 'asc' },
      }),
      awsOnly ? Promise.resolve({ ok: false, code: 'AWS_STANDALONE', discovered: null, live: null }) : isRemoteSiteHelperInstalled()
        ? invokeRemoteSiteHelper({ action: 'preflight', iface: 'hrwg' }, false)
        : Promise.resolve({
            ok: false,
            code: 'HELPER_NOT_INSTALLED',
            discovered: null,
            live: null,
          }),
    ]);

    const usedSlots = sites.map((s) => s.slot);
    const nextSlot = suggestNextSlot(usedSlots);

    const enriched = sites.map((site) => {
      const {router,...meta}=site;
      const {username,...publicRouter}=router??{};
      const snippets = generateRemoteSiteSnippets({
        managementRequested: Boolean(username),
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
      return {
        ...meta, router:router?publicRouter:null,
        snippets: site.onboardingMode.startsWith('gw_') ? null : snippets,
      };
    });

    return NextResponse.json(
      {
        awsOnly,
        ...(awsOnly && {serviceIp:radiusServerAddress()||null}),
        helperInstalled: isRemoteSiteHelperInstalled(),
        preflight,
        nextSuggestedSlot: nextSlot,
        nextManagedSlot: suggestNextSlot(usedSlots,true),
        sites: enriched,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err: unknown) {
    log.error({ err: getErrorMessage(err) }, 'Failed to load remote sites');
    return NextResponse.json({ error: 'تعذّر تحميل قائمة المواقع البعيدة.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const limited = await rateLimit(req, RateLimitPresets.strict);
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });

  const authCheck = await requireGlobalOperation(requirePermission('routers.edit'));
  if (!authCheck.authorized) return authCheck.response;

  const parsed = await parseBody(req, createRemoteSiteSchema);
  if (parsed.error) return parsed.error;
  const input = parsed.data;
  if(process.env.RADIUSPLUS_DEPLOYMENT_MODE==='local')return NextResponse.json({error:'تشغيل محلي فقط. لا يمكن إنشاء موقع سحابي هنا.'},{status:409});
  if(input.apiPassword && (input.apiPassword.startsWith('enc:') || Buffer.byteLength(input.apiPassword)>96))
    return NextResponse.json({error:'كلمة مرور الإدارة غير صالحة.'},{status:400});
  if(input.kind==='v6_l2tp' && (input.wgPublicKey || input.existingPeer))
    return NextResponse.json({error:'بيانات نظير WireGuard لا تخص نفق L2TP. اختر وسيلة واحدة.'},{status:400});
  if(input.nasKey && (!input.registerRouter||(input.gatewayId&&input.kind!=='v6_l2tp')))
    return NextResponse.json({error:'سر الربط اليدوي مخصص للراوتر المسجّل خارج البوابة المدارة.'},{status:400});
  if (Boolean(input.apiUsername) !== Boolean(input.apiPassword) ||
      (!input.registerRouter && (input.apiUsername || input.apiPassword))) {
    return NextResponse.json({error:'سجّل الراوتر وأدخل بيانات API معًا أو اترك الحقلين فارغين.'},{status:400});
  }
  // Older rows retain distinct hub and service addresses.
  if (['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'') && !input.awsOnly)
    return NextResponse.json({error:'الخادم مضبوط للتشغيل المستقل على AWS فقط.'},{status:409});
  if (input.awsOnly && input.dellTunnelIp && input.dellTunnelIp !== input.hubTunnelIp)
    return NextResponse.json({error:'لا تضف عنوان خادم آخر عند اختيار AWS فقط.'},{status:400});
  const dellTunnelIp = input.awsOnly ? input.hubTunnelIp : (input.dellTunnelIp ?? '');
  const resolvedProfile = resolveRouterProfile(input.kind, input.routerOsVersion);
  if (input.gatewayId) {
    const allowed = await requireGlobalOperation(requirePermission('routers.manage'));
    if (!allowed.authorized) return allowed.response;
    if (!sameOrigin(req) || input.awsOnly || !input.registerRouter || !input.routerOsVersion || input.name.length>36 ||
        (input.apiPassword && !process.env.SECRETS_ENCRYPTION_KEY) ||
        (input.wgPublicKey && !publicKey.safeParse(input.wgPublicKey).success) ||
        (input.existingPeer && !input.wgPublicKey) || (input.kind==='v7' && !/^v?7(?:\.|$)/.test(resolvedProfile || '')))
      return NextResponse.json({error:'راجع ربط البوابة وإصدار الراوتر ومفتاح النظير القائم.'},{status:400});
  }
  const pinnedManual=input.awsOnly&&input.kind!=='v6_l2tp'&&!!input.nasKey&&!input.apiUsername&&!input.existingPeer;
  const onboardingMode = pinnedManual?'aws_pinned_manual':input.gatewayId ?? (input.awsOnly ? 'aws_management_only' : 'management_only');

  try {
    const existingSites = await prisma.remoteSite.findMany({
      select: { id: true, slot: true, tunnelIp: true, nasSourceIp: true, hubTunnelIp:true, dellTunnelIp:true,kind:true,onboardingMode:true,lanPrefix:true },
    });

    const nasSourceIp = input.kind === 'relay' ? (input.nasSourceIp || '').trim() : input.tunnelIp;
    const planned={...input,onboardingMode,dellTunnelIp,nasSourceIp};
    const overlap=prefixIssue(planned,existingSites);
    if(overlap)return NextResponse.json({error:overlap},{status:409});
    if (!resolvedProfile) {
      return NextResponse.json({ error: 'راجع إصدار RouterOS وطريقة الربط. يمكن اختيار وسيط Linux لأي إصدار.' }, { status: 400 });
    }
    const validationErrors = validateRemoteSitePlan(
      {
        name: input.name,
        slot: input.slot,
        kind: input.kind,
        routerOsVersion: resolvedProfile,
        tunnelIp: input.tunnelIp,
        nasSourceIp,
        wgPublicKey: input.wgPublicKey || null,
        existingPeer: input.existingPeer,
        hubPublicIp: input.hubPublicIp,
        hubTunnelIp: input.hubTunnelIp,
        awsOnly: input.awsOnly,
        dellTunnelIp,
        wgInterface: input.wgInterface,
        wgPort: input.wgPort,
        apiPort: input.apiPort,
        coaPort: input.coaPort,
        radiusEnabled: false, // Management-only onboarding is strictly the default
      },
      existingSites, undefined, Boolean(input.gatewayId),
    );

    if (validationErrors.length > 0) {
      return NextResponse.json({ error: validationErrors[0], errors: validationErrors }, { status: 400 });
    }

    // Check NAS IP conflict in routers table
    const endpoints = [...new Set([nasSourceIp, input.tunnelIp])];
    const existingNas = await prisma.router.findFirst({
      where: { OR: [{ nasname: { in: endpoints } }, { ipAddress: { in: endpoints } }] },
      select: { id: true, name: true },
    });
    if (existingNas) {
      return NextResponse.json(
        { error: `العنوان مستخدم مسبقاً في وحدة الراوترات/NAS للراوتر "${existingNas.name}". اختر عنواناً فريداً.` },
        { status: 409 },
      );
    }

    const ppp=input.gatewayId && input.kind==='v6_l2tp' ? await import('@/server/managed-links') : null;
    if(input.gatewayId && input.kind!=='v6_l2tp' && !input.existingPeer){
      const g=(await gateways()).find(row=>row.id===input.gatewayId);
      if(!g||!matches(g,{...input,dellTunnelIp}))return NextResponse.json({error:'راجع بيانات البوابة.'},{status:409});
      try {
        await (await import('@/server/managed-links')).checkVacancy(g,input.tunnelIp,input.slot);
      } catch {
        return NextResponse.json({error:'تعذّر إثبات خلوّ العنوان على الطرفين قبل الحجز. تحقق من امتداد البوابة الموحّدة.'},{status:409});
      }
    }
    if(ppp){
      const g=(await gateways()).find(row=>row.id===input.gatewayId);
      if(!g || !input.board || !input.featuresChecked || !process.env.SECRETS_ENCRYPTION_KEY ||
         !ppp.pppMatches(g,{...planned,routerOsVersion:resolvedProfile}))
        return NextResponse.json({error:'طابق طراز الجهاز وإصدار v6 الكامل ودعم IPsec وMSCHAPv2 وبيانات البوابة وتشفير الأسرار.'},{status:409});
      try {
        await ppp.pppCommand(g,'preview',{...planned,routerOsVersion:resolvedProfile,
          id:'c'+crypto.randomBytes(12).toString('hex'),radiusEnabled:false});
      } catch {
        return NextResponse.json({error:'تعذّر إثبات خلوّ العنوان على الطرفين. راجع تجهيز وكيل PPP والمسارات والحماية. لم يُحجز العنوان.'},{status:409});
      }
    }
    if(input.gatewayId){
      for(const permission of ['routers.edit','routers.manage'] as const){
        const grant=await requireGlobalOperation(requirePermission(permission));
        if(!grant.authorized||grant.userId!==authCheck.userId)return NextResponse.json({error:'انتهى التفويض.'},{status:403});
      }
    }
    // Generate a unique cryptographically strong RADIUS secret (management-only by default; FreeRADIUS reload is deferred until explicit enable_radius)
    const uniqueRadiusSecret = input.nasKey || crypto.randomBytes(24).toString('base64url');
    const routerId = input.registerRouter ? `remote-site-${input.slot}-${crypto.randomBytes(4).toString('hex')}` : null;

    const created = await prisma.$transaction(async (tx) => {
      const allocations=await tx.remoteSite.findMany({select:{tunnelIp:true,nasSourceIp:true,hubTunnelIp:true,dellTunnelIp:true,kind:true,onboardingMode:true,lanPrefix:true,wgPublicKey:true}});
      if(prefixIssue(planned,allocations)|| (input.wgPublicKey && allocations.some(s=>s.wgPublicKey===input.wgPublicKey)))return null;
      if(input.gatewayId) {
        const list=await gateways(tx);
        const g=list.find(item=>item.id===input.gatewayId);
        if(!g || await tx.appFlag.findUnique({where:{key:unpairPrefix+g.id}}) || !(ppp?ppp.pppMatches(g,{...planned,routerOsVersion:resolvedProfile}):matches(g,{...input,dellTunnelIp})) ||
           await tx.remoteSite.findFirst({where:{name:input.name}}) ||
           list.some(item=>endpoints.includes(item.hub)||endpoints.includes(item.dell)||item.public===input.wgPublicKey) ||
           (input.wgPublicKey && await tx.remoteSite.findFirst({where:{wgPublicKey:input.wgPublicKey}}))) return null;
      }
      const collision = await tx.remoteSite.findFirst({
        where: { OR: [{tunnelIp:{in:endpoints}}, {nasSourceIp:{in:endpoints}},
          {hubTunnelIp:{in:endpoints}}, {dellTunnelIp:{in:endpoints}},
          {tunnelIp:{in:[input.hubTunnelIp,dellTunnelIp]}}, {nasSourceIp:{in:[input.hubTunnelIp,dellTunnelIp]}}] },
        select:{id:true},
      });
      if (collision || await tx.router.findFirst({where:{OR:[{nasname:{in:endpoints}},{ipAddress:{in:endpoints}}]}, select:{id:true}}))
        return null;
      if (routerId) {
        if (input.nasKey && await nasSecretInUse(tx,input.nasKey)) return null;
        const shortname = `site${input.slot}`;
        await tx.router.create({
          data: {
            id: routerId,
            name: input.name,
            shortname,
            nasname: nasSourceIp,
            ipAddress: nasSourceIp,
            type: 'mikrotik',
            authMode: 'local', // Management-only default: never activates RADIUS until explicit authorization
            port: input.apiPort,
            coaPort: input.coaPort,
            ports: 1812,
            secret: input.nasKey ? encryptSecret(uniqueRadiusSecret) : encryptSecretIfConfigured(uniqueRadiusSecret)!,
            username: input.apiUsername || null,
            password: input.apiPassword ? encryptSecret(input.apiPassword) : null,
            description: `Remote Site #${input.slot} (RouterOS ${resolvedProfile})`,
            isActive: true,
          },
        });
      }

      return tx.remoteSite.create({
        data: {
          name: input.name,
          slot: input.slot,
          kind: input.kind,
          lanPrefix:input.lanPrefix||null,
          tunnelIp: input.tunnelIp,
          nasSourceIp,
          wgPublicKey: input.wgPublicKey?.trim() || null,
          existingPeer: input.existingPeer,
          hubPublicIp: input.hubPublicIp,
          hubTunnelIp: input.hubTunnelIp,
          dellTunnelIp,
          wgInterface: input.wgInterface,
          wgPort: input.wgPort,
          routerOsVersion: resolvedProfile,
          onboardingMode,
          radiusEnabled: false,
          apiPort: input.apiPort,
          coaPort: input.coaPort,
          routerId,
          status: input.gatewayId ? (input.wgPublicKey||ppp?'saved':'pending_bootstrap') : 'configured',
          notes: ppp?'board: '+input.board+'\n'+(input.notes||''):input.notes || null,
        },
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
    }, {isolationLevel:'Serializable'});
    if (!created) return NextResponse.json({error:'راجع تفرد عنوان الموقع ومفتاح النظير وسر NAS.'},{status:409});

    if (routerId) {
      await invalidateKey(CACHE_KEYS.routers).catch(() => undefined);
    }

    await logActivity({
      userId: authCheck.userId,
      username: authCheck.session?.user?.email || 'admin',
      action: 'REMOTE_SITE_CREATED',
      module: 'network',
      description: `إضافة موقع بعيد #${created.slot} (${created.name}) بوضع الإدارة فقط (${created.tunnelIp})`,
      metadata: {
        siteId: created.id,
        slot: created.slot,
        kind: created.kind,
        tunnelIp: created.tunnelIp,
        nasSourceIp: created.nasSourceIp,
        onboardingMode,
        existingPeer: created.existingPeer,
      },
    }).catch(() => undefined);

    const snippets = generateRemoteSiteSnippets({
      managementRequested: Boolean(input.apiUsername),
      name: created.name,
      slot: created.slot,
      kind: created.kind as RemoteSiteKind,
      routerOsVersion: created.routerOsVersion,
      tunnelIp: created.tunnelIp,
      nasSourceIp: created.nasSourceIp,
      wgPublicKey: created.wgPublicKey,
      existingPeer: created.existingPeer,
      hubPublicIp: created.hubPublicIp,
      hubTunnelIp: created.hubTunnelIp,
      awsOnly: input.awsOnly,
      dellTunnelIp: created.dellTunnelIp,
      wgInterface: created.wgInterface,
      wgPort: created.wgPort,
      apiPort: created.apiPort,
      coaPort: created.coaPort,
      radiusEnabled: false,
    });

    return NextResponse.json(
      {
        site: { ...created, snippets:input.gatewayId?null:snippets },
        message: ppp?'حُجز عنوان PPP للإدارة فقط. راجع الطرفين قبل التطبيق.':input.gatewayId?'حُجز العنوان للإدارة فقط. تابع تسجيل المفتاح العام وفحص الاتصال.':input.awsOnly ? 'حُفظ الموقع على AWS بوضع الإدارة فقط. تحقق من مسار العودة قبل تفعيل RADIUS.' : 'تم حفظ إعدادات الموقع البعيد بوضع الإدارة فقط. انتقل إلى معاينة خادم Dell ثم نسخ أوامر AWS والراوتر.',
      },
      { status: 201, headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err: unknown) {
    if(['P2002','P2034'].includes((err as {code?:string}).code||''))return NextResponse.json({error:'تعارض حجز الموقع. حدّث القائمة.'},{status:409});
    log.error({}, 'Failed to create remote site');
    return NextResponse.json({ error: 'تعذّر حفظ الموقع البعيد. تحقّق من عدم تكرار الرقم أو العنوان.' }, { status: 500 });
  }
}
