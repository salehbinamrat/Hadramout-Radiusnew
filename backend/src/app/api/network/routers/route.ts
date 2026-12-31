import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { apiCredentials, trustedManagementOrigin } from '@/lib/router-api-management';
import { prepareLanRadius, reloadFreeRadius } from '@/server/services/radius/freeradius.service';
import { logActivity } from '@/server/services/activity-log.service';
import { requireAnyPermission, requirePermission } from '@/server/middleware/api-auth';
import { hasPermission, isSuperAdmin } from '@/server/auth/permissions';
import crypto from 'crypto';
import { radiusServerAddress } from '@/server/network/radius-endpoint';
import { isIP } from 'node:net';
import { createRouterFields, updateRouterFields, changedRouterFields, checkStoredRouterApi } from '@/server/services/router-settings';
import { prisma } from '@/server/db/client';
import { pathIssue, safeNasKey } from '@/server/services/network/direct-radius';
import { nasSecretInUse } from '@/server/services/network/nas-secret';
import { encryptSecret, encryptSecretIfConfigured, isEncryptedSecret } from '@/server/crypto/secret-vault';
import { cacheAside, invalidateKey, CACHE_KEYS, CACHE_TTL } from '@/server/cache/redis';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { canAccessRouter, intersectRouterScope } from '@/server/auth/tenant-scope';

async function applyNasChanges() {
  try {
    await reloadFreeRadius();
    return null;
  } catch {
    logError('[NAS] Saved router change but FreeRADIUS synchronization failed');
    return 'حُفظ التغيير في قاعدة البيانات وتعذّر تطبيقه على FreeRADIUS. تحقق من أداة مزامنة NAS ثم أعد التشغيل من صفحة FreeRADIUS دون تكرار الإضافة.';
  }
}

function invalidNas(address: string, secret: string) {
  if (!isIP(address) || /^(127\.|0\.0\.0\.0$|::1?$)|%/.test(address))
    return NextResponse.json({ error: 'أدخل عنوان IP الفعلي لمصدر حزم RADIUS من الراوتر. لا تستخدم عنوان الاسترجاع المحلي.' }, { status: 400 });
  if (!/^[ -~]{1,128}$/.test(secret) || /["\\{}\x60]/.test(secret))
    return NextResponse.json({ error: 'مفتاح RADIUS غير متوافق مع ملف العملاء. استخدم حتى 128 محرفًا إنجليزيًا دون علامات اقتباس أو أقواس معقوفة أو شرطة عكسية.' }, { status: 400 });
  return null;
}

// Plus has no routerConnection row. Keep the same vault boundary for new local keys.
function localNasSecret(value: string) {
  if (value.length < 6 || isEncryptedSecret(value)) return null;
  const sealed = encryptSecretIfConfigured(value);
  return sealed && sealed.length <= 191 ? sealed : null;
}
const localSecretError = () => NextResponse.json({
  error: 'راجع مفتاح RADIUS. استخدم مفتاحًا فريدًا من 16 إلى 96 حرفًا أو رقمًا.',
}, { status: 400 });

// GET - Load all routers
// Customer, voucher and hotspot pages need the router names for their
// filters and forms; those roles get the list without credentials (API
// password, RADIUS secret, VPN logins). The full list needs routers.view.
export async function GET(request: Request) {
  const authCheck = await requireAnyPermission(['routers.view', 'customers.view', 'vouchers.view', 'hotspot.view']);
  if (!authCheck.authorized) return authCheck.response;
  const operatorScope = await resolveSessionOperatorScope(authCheck.session);
  if (operatorScope.isDenied) {
    return NextResponse.json({ error: 'ليس لديك صلاحية عرض الراوترات.' }, { status: 403 });
  }
  try {
    if (new URL(request.url).searchParams.get('view') === 'picker') {
      const scope = intersectRouterScope(operatorScope, null, 'id');
      if (!scope.allowed) {
        return NextResponse.json({ error: 'لا توجد شبكة مصرّح بها.' }, { status: 403 });
      }
      const routers = await prisma.router.findMany({
        where: scope.where,
        select: { id: true, name: true, shortname: true, isActive: true, authMode: true },
        orderBy: { createdAt: 'desc' },
      });
      return NextResponse.json({ routers, canChooseAllRadius: operatorScope.isGlobal }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const fullAccess = (await isSuperAdmin(authCheck.userId)) || (await hasPermission(authCheck.userId, 'routers.view'));
    const radiusServerIp = radiusServerAddress();

    // Cache routers + vpnClients (static data, rarely changes)
    const cached = await cacheAside(
      CACHE_KEYS.routers,
      CACHE_TTL.static,
      async () => {
        const routers = await prisma.router.findMany({
          include: {
            connection: true,
            vpnClient: {
              select: {
                id: true,
                name: true,
                vpnIp: true,
              }
            }
          },
          orderBy: { createdAt: 'desc' },
        });

        const vpnClients = await prisma.vpnClient.findMany({
          select: {
            id: true,
            name: true,
            vpnIp: true,
            isRadiusServer: true,
            apiUsername: true,
            apiPassword: true,
          },
          orderBy: { name: 'asc' },
        });

        // Derive presence locally. Redis and list responses must not contain the credentials.
        const clientIds = vpnClients.map((c: { id: string }) => c.id)
        const nasEntries = clientIds.length > 0
          ? await prisma.router.findMany({
              where: { vpnClientId: { in: clientIds } },
              select: { vpnClientId: true, secret: true, username: true, password: true },
            })
          : []
        type NasEntry = { vpnClientId: string | null; secret: string; username: string | null; password: string | null }
        const nasMap = new Map(nasEntries.map((n: NasEntry) => [n.vpnClientId, n]))
        const clientSummaries = vpnClients.map((c: { id: string; name: string; vpnIp: string; isRadiusServer: boolean; apiUsername: string | null; apiPassword: string | null }) => {
          const nas = nasMap.get(c.id)
          return {
            ...c, apiPassword:undefined,
            hasNasSecret: Boolean(nas?.secret),
            resolvedUsername: c.apiUsername ?? nas?.username ?? null,
            hasApiPassword: Boolean(c.apiPassword || nas?.password),
          }
        })

        const routersWithServer = routers.map(router => ({
          ...router,secret:undefined,password:undefined,community:undefined,
          hasPassword:Boolean(router.password),hasSecret:Boolean(router.secret),
          ports: router.ports || 1812,
        }));

        return { routers: routersWithServer, vpnClients: clientSummaries };
      }
    );

    const scopedRouters = cached.routers.filter((r) => canAccessRouter(operatorScope, r.id));

    // Redact router credentials (RADIUS secret & MikroTik API password) from list responses (Order 02 — P0)
    const routersWithServerIp = scopedRouters.map(({ secret, password, ...router }) => ({
      ...router,
      community: undefined,
      hasSecret: router.hasSecret ?? Boolean(secret),
      hasPassword: router.hasPassword ?? Boolean(password),
      radiusServerIp: router.connection?.serverIp ?? radiusServerIp,
    }));

    if (!fullAccess) {
      const names = scopedRouters.map((r) => ({
        id: r.id,
        name: r.name,
        shortname: r.shortname,
        nasname: r.nasname,
        ipAddress: r.ipAddress,
        isActive: r.isActive,
        authMode: r.authMode,
      }));
      return NextResponse.json({ routers: names, vpnClients: [] }, { headers: { 'Cache-Control': 'private, no-store' } });
    }

    // Scope VPN clients strictly to authorized routers (global SUPER_ADMIN sees all) and redact passwords/secrets
    const allowedVpnIds = new Set(scopedRouters.map((r) => r.vpnClientId).filter(Boolean));
    const scopedVpnClients = cached.vpnClients
      .filter((c) => operatorScope.isGlobal || allowedVpnIds.has(c.id))
      .map((client) => {
        // Redact pre-upgrade cache entries until their original TTL expires.
        const {apiPassword,nasSecret,resolvedPassword,...safeClient}=client as typeof client & {
          nasSecret?: string; resolvedPassword?:string;
        };
        return {
        ...safeClient,
        hasApiPassword: safeClient.hasApiPassword ?? Boolean(apiPassword || resolvedPassword),
        hasNasSecret: safeClient.hasNasSecret ?? Boolean(nasSecret),
      }});

    return NextResponse.json({ routers: routersWithServerIp, vpnClients: scopedVpnClients, radiusServerIp },
      { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    logError('Load routers error');
    return NextResponse.json({ error: 'Failed to load routers' }, { status: 500 });
  }
}

function sanitizeRouterResponse<T extends Record<string, any>>(router: T) {
  const { secret, password, community: _community, ...safe } = router;
  return {
    ...safe,
    hasSecret: Boolean(secret),
    hasPassword: Boolean(password),
  };
}

// POST - Add new router
export async function POST(request: NextRequest) {
  const authCheck = await requirePermission('routers.manage');
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;
  const operatorScope = await resolveSessionOperatorScope(session);
  if (operatorScope.isDenied || !operatorScope.isGlobal) {
    return NextResponse.json({ error: 'إضافة راوتر NAS جديد متاحة للمدير العام فقط.' }, { status: 403 });
  }
  try {
    const parsed = createRouterFields.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'راجع بيانات الجهاز والعنوان والمنفذ والإحداثيات.' }, { status: 400 });
    const { name, ipAddress, nasIpAddress, username, password, port, secret, latitude, longitude,
      vpnClientId, connection, type = 'mikrotik', authMode, description } = parsed.data;
    if (connection) {
      if(!nasIpAddress&&!parsed.data.nasname)
        return NextResponse.json({error:'أكد عنوان مصدر حزم الراديوس من الراوتر.'},{status:400});
      const generate=['LAN_DIRECT','PRIVATE_ROUTED'].includes(connection.method) && connection.managed &&
        !connection.backupIp && connection.authPort===1812 && connection.accountingPort===1813 && !secret;
      if(type!=='mikrotik'||authMode==='local'||(!generate&&(!secret||!safeNasKey(secret))))
        return NextResponse.json({error:'أدخل سر NAS فريدًا من 16 إلى 96 محرفًا إنجليزيًا أو رقمًا أو _!@%+=.-'},{status:400});
      if(connection.managed && !trustedManagementOrigin(request))
        return NextResponse.json({error:'استخدم لوحة الإدارة نفسها عبر HTTPS موثوق لربط API-SSL.'},{status:403});
      if(connection.managed && (port && port!==8729 || !apiCredentials.safeParse({username,password}).success))
        return NextResponse.json({error:'استخدم API-SSL بشهادة موثوقة ومنفذ 8729 وكلمة مرور حتى 96 بايت.'},{status:400});
      const issue=await pathIssue(connection,ipAddress,nasIpAddress||parsed.data.nasname||ipAddress,parsed.data.coaPort??3799);
      if(issue) return NextResponse.json({error:issue},{status:400});
    }
    const isMikrotik = type === 'mikrotik';
    const needsApi = isMikrotik && (!connection || connection.managed);
    const binding = connection ? null : vpnClientId || null;
    if (needsApi && (!username || !password?.trim())) {
      return NextResponse.json({ error: 'اسم المستخدم وكلمة المرور مطلوبان لراوتر MikroTik.' }, { status: 400 });
    }
    const portInt = connection ? 8729 : isMikrotik ? port ?? 8728 : 8728;

    // Auto-generate secret if not provided; reject hardcoded default secret123
    const trimmedSecret = typeof secret === 'string' ? secret.trim() : '';
    if (trimmedSecret.toLowerCase() === 'secret123') {
      return NextResponse.json(
        { error: 'لا يُسمح باستخدام سر RADIUS الافتراضي الضعيف (secret123). أدخل سراً قوياً أو اتركه فارغاً لتوليده تلقائياً.' },
        { status: 400 },
      );
    }
    const finalSecret = trimmedSecret || crypto.randomBytes(16).toString('hex');

    // Generate shortname from name (remove spaces, lowercase)
    const shortname = name.toLowerCase().replace(/[^a-z0-9]/g, '') || crypto.randomUUID().slice(0, 12);
    
    // nasname = IP yang digunakan FreeRADIUS untuk autentikasi (IP publik/VPN source)
    // ipAddress = IP untuk koneksi API MikroTik
    // Jika nasIpAddress tidak diisi, gunakan ipAddress sebagai default
    const nasname = nasIpAddress || parsed.data.nasname || ipAddress;

    const invalid = invalidNas(nasname, finalSecret);
    if (invalid) return invalid;
    const localMikrotik = isMikrotik && !connection && !binding && authMode !== 'local';
    const storedNasSecret = localMikrotik ? localNasSecret(finalSecret) : connection ? encryptSecret(finalSecret) : finalSecret;
    if (!storedNasSecret) return localSecretError();
    const existingRouter = await prisma.router.findFirst({
      where: { OR: [{ nasname }, { ipAddress: nasname }, { nasname: ipAddress }, ...(connection || localMikrotik ? [{ipAddress}]:[])] }, select: { id: true },
    });

    if (existingRouter) {
      return NextResponse.json(
        { 
          error: localMikrotik ? 'عنوان الإدارة أو مصدر RADIUS مسجّل بالفعل. راجع الراوتر الموجود قبل إضافة جهاز آخر.' :
            'العنوان يتداخل مع عنوان مصدر راوتر آخر. راجع تعريفات NAS.',
        },
        { status: 409 }
      );
    }

    const storedPassword = needsApi ? connection ? encryptSecret(password!) : encryptSecretIfConfigured(password ?? null) : null;
    const testApi = needsApi && !binding;
    if (testApi) {
      const check = await checkStoredRouterApi({ ipAddress, username: username ?? null, password: storedPassword, port: portInt });
      if (!check.success) return NextResponse.json({
        error: connection ? 'تعذّر إثبات اتصال API-SSL. راجع 8729 وصلاحيات الحساب وثقة الخادم بالشهادة ومطابقة عنوان الإدارة لها.' : check.message,
      }, { status: 400 });
    }

    const data = {
        id: crypto.randomUUID(),
        name,
        nasname,           // IP untuk FreeRADIUS client (IP publik/VPN)
        shortname,
        type,
        authMode: isMikrotik ? authMode || 'radius' : 'radius',
        ipAddress,         // IP untuk koneksi API MikroTik
        username: needsApi ? username || null : null,
        password: storedPassword,
        port: portInt,
        coaPort: parsed.data.coaPort ?? 3799,
        secret: storedNasSecret,
        ports: connection?.authPort ?? 1812, // RADIUS auth port
        description: description || null,
        latitude: latitude ?? null,
        longitude: longitude ?? null,
        vpnClientId: binding,
        isActive: connection ? parsed.data.isActive ?? true : true,
      };
    const router = connection || localMikrotik ? await prisma.$transaction(async tx=>{
      const addresses=[nasname,ipAddress];
      if(await nasSecretInUse(tx,finalSecret) || await tx.router.findFirst({where:{OR:[{ipAddress:{in:addresses}},{nasname:{in:addresses}}]},select:{id:true}}) ||
         await tx.remoteSite.findFirst({where:{OR:[{tunnelIp:{in:addresses}},{nasSourceIp:{in:addresses}}]},select:{id:true}})) return null;
      if (!connection) return tx.router.create({data});
      const {authPort:_authPort,sharedBackupConfirmed:_sharedBackupConfirmed,...details}=connection;
      return tx.router.create({data:{...data,connection:{create:{...details,source:nasname}}}});
    },{isolationLevel:'Serializable'}) : await prisma.router.create({data});
    if(!router)return NextResponse.json({error:'تأكد من تفرد عنوان الراوتر ومصدره وسر NAS.'},{status:409});

    let ingress:string|undefined;
    let radiusWarning:string|null=null;
    if(data.isActive){
      if(connection&&!connection.managed&&connection.method!=='ADVANCED'&&!connection.backupIp&&
          connection.authPort===1812&&connection.accountingPort===1813){
        try{ingress=await prepareLanRadius(nasname,connection.serverIp)}
        catch{radiusWarning='حُفظ الراوتر وتعذّرت مزامنة FreeRADIUS. راجع المساعد وأعد المزامنة من الإعدادات دون تكرار الإضافة.'}
      }else radiusWarning=await applyNasChanges();
    }
    if(connection && data.isActive && !radiusWarning) await prisma.routerConnection.updateMany({where:{routerId:router.id,revision:1},data:{syncedAt:new Date()}});

    // Log activity
    try {
      await logActivity({
        userId: authCheck.userId,
        username: (session?.user as any)?.username || 'Admin',
        userRole: (session?.user as any)?.role,
        action: 'ADD_ROUTER',
        description: `Added new router: ${name}`,
        module: 'network',
        status: radiusWarning ? 'warning' : 'success',
        request,
        metadata: {
          routerId: router.id,
          routerName: name,
          ipAddress,
          nasIpAddress: nasname,
        },
      });
    } catch {
      logError('Activity log error');
    }

    await invalidateKey(CACHE_KEYS.routers);

    return NextResponse.json({
      success: !radiusWarning, radiusWarning, ingress,
      router: sanitizeRouterResponse(router),
      apiVerified: testApi,
      message: radiusWarning || (connection ? 'حُفظ التسجيل. يلزم اختبار مصادقة ومحاسبة من الراوتر.' : testApi ? 'تم تسجيل الراوتر والتحقق من الاتصال.' : 'تم تسجيل الجهاز.'),
    });
  } catch (error) {
    if(['P2002','P2034'].includes((error as {code?:string}).code||'')) return NextResponse.json({error:'تعارض تسجيل. حدّث قائمة الراوترات قبل إعادة المحاولة.'},{status:409});
    logError('Add router error');
    return NextResponse.json({ error: 'Failed to add router' }, { status: 500 });
  }
}

// PUT - Update router
export async function PUT(request: NextRequest) {
  const authCheck = await requirePermission('routers.manage');
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;
  const operatorScope = await resolveSessionOperatorScope(session);
  if (operatorScope.isDenied) {
    return NextResponse.json({ error: 'ليس لديك صلاحية تعديل الراوترات.' }, { status: 403 });
  }
  try {
    const parsed = updateRouterFields.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'راجع بيانات الجهاز والعنوان والمنفذ والإحداثيات.' }, { status: 400 });
    const { id, secret, expectedUpdatedAt } = parsed.data;
    if (!canAccessRouter(operatorScope, id)) {
      return NextResponse.json({ error: 'ليس لديك صلاحية تعديل هذا الراوتر.' }, { status: 403 });
    }
    if (typeof secret === 'string' && secret.trim().toLowerCase() === 'secret123') {
      return NextResponse.json(
        { error: 'لا يُسمح باستخدام سر RADIUS الافتراضي الضعيف (secret123).' },
        { status: 400 },
      );
    }

    const currentRouter = await prisma.router.findUnique({ where: { id }, include:{connection:true} });
    if (!currentRouter || currentRouter.id !== id) return NextResponse.json({ error: 'لم يُعثر على الراوتر.' }, { status: 404 });
    if (expectedUpdatedAt && Date.parse(expectedUpdatedAt) !== currentRouter.updatedAt.getTime()) {
      return NextResponse.json({ error: 'تغيّرت بيانات الراوتر. حدّث القائمة قبل الحفظ.' }, { status: 409 });
    }
    const data = changedRouterFields(currentRouter, parsed.data);
    // Never redirect an assigned router's saved credentials or RADIUS ownership
    // to another device via a partial edit, even when its old ID is in scope.
    if (!operatorScope.isGlobal && ['type', 'ipAddress', 'nasname', 'port', 'vpnClientId'].some(key => key in data)) {
      return NextResponse.json({ error: 'تغيير وجهة الراوتر أو ربط الشبكة متاح للمدير العام فقط.' }, { status: 403 });
    }
    if (!Object.keys(data).length) {
      return NextResponse.json({ success: true, router: sanitizeRouterResponse(currentRouter), changed: false });
    }
    // Linked sites own their RADIUS mode and endpoint. An ordinary router
    // form must not sidestep the site's routing checks or pending NAS sync.
    const changesBinding = ['type','ipAddress','nasname','port','coaPort','authMode','vpnClientId'].some(key => key in data);
    if(currentRouter.connection && (changesBinding || data.password || data.username))
      return NextResponse.json({error:'احفظ تعديلات العرض فقط. تغيير هوية الربط يحتاج مراجعة المصدر ومسار العودة.'},{status:409});
    if(currentRouter.connection && data.secret) {
      if(!operatorScope.isGlobal || !safeNasKey(data.secret))return NextResponse.json({error:'تدوير السر يتطلب المدير العام وسرًا صالحًا.'},{status:400});
      data.secret=encryptSecret(data.secret);
    }
    if (changesBinding && await prisma.remoteSite.findFirst({ where: { routerId:id }, select: { id:true } })) {
      return NextResponse.json({error:'هذا الراوتر مرتبط بموقع بعيد. عدّل وضع RADIUS من إدارة المواقع وراجع الربط قبل تغيير العنوان.'},{status:409});
    }
    const settings = { ...currentRouter, ...data };
    if (['nasname', 'secret', 'isActive', 'authMode'].some(key => key in data) && settings.isActive && settings.authMode === 'radius') {
      const invalid = invalidNas(settings.nasname, secret || 'unchanged');
      if (invalid) return invalid;
    }
    if (('nasname' in data || 'ipAddress' in data) && await prisma.router.findFirst({
      where: { id: { not: id }, OR: [{ nasname: settings.nasname }, { ipAddress: settings.nasname }, { nasname: settings.ipAddress ?? '' }] },
      select: { id: true },
    })) return NextResponse.json({ error: 'العنوان يتداخل مع راوتر آخر. راجع عنوان مصدر NAS.' }, { status: 409 });
    const isMikrotik = settings.type === 'mikrotik';
    const connectionChanged = ['type', 'ipAddress', 'username', 'password', 'port', 'vpnClientId'].some(key => key in data);
    if (isMikrotik && connectionChanged) {
      if (!settings.username || !settings.password) {
        return NextResponse.json({ error: 'أدخل بيانات اتصال MikroTik لإتمام التغيير.' }, { status: 400 });
      }
      if (!settings.vpnClientId) {
        const check = await checkStoredRouterApi(settings);
        if (!check.success) return NextResponse.json({ error: check.message + ' لم يُحفظ التعديل.' }, { status: 400 });
      }
    }

    const localKeyChange = data.secret && isMikrotik && !currentRouter.connection && !settings.vpnClientId &&
      settings.authMode === 'radius' && !(await prisma.remoteSite.findFirst({ where: {routerId:id}, select:{id:true} }));
    if (localKeyChange && data.secret) {
      if (!operatorScope.isGlobal) return NextResponse.json({error:'تغيير مفتاح RADIUS متاح للمدير العام فقط.'},{status:403});
      const sealed = localNasSecret(data.secret);
      if (!sealed) return localSecretError();
      data.secret = sealed;
    }

    const update = (db: Pick<typeof prisma,'router'>) => db.router.update({
      where: { id, updatedAt: currentRouter.updatedAt, ...(changesBinding && { remoteSites:{none:{}} }) },
      data: currentRouter.connection && (data.secret || 'isActive' in data) ?
        {...data,connection:{update:{syncedAt:null,revision:{increment:1}}}} : data,
    });
    const router = (currentRouter.connection || localKeyChange) && data.secret && secret
      ? await prisma.$transaction(async tx => await nasSecretInUse(tx,secret,id) ? null : update(tx),
          {isolationLevel:'Serializable'})
      : await update(prisma);
    if(!router) return NextResponse.json({error:'استخدم سر NAS فريدًا لكل راوتر.'},{status:409});
    const { name, ipAddress, nasname: nasIpAddress, authMode, isActive, vpnClientId } = data;

    // Changing the router mode cannot transfer account ownership or
    // authorize a bulk disconnect. Dedicated maintenance routes review
    // subscribers individually and report their actual outcomes.
    const authModeChanged = isMikrotik && authMode && currentRouter.authMode && authMode !== currentRouter.authMode;
    const migrationSummary = authModeChanged
      ? { triggered: false, mode: `${currentRouter.authMode}→${authMode}`, usersAffected: 0 }
      : null;

    // Display-only changes never require a RADIUS restart or router connection.
    const radiusWarning = ['nasname', 'secret', 'isActive', 'type', 'authMode', 'vpnClientId'].some(key => key in data)
      ? await applyNasChanges() : null;

    if(currentRouter.connection && router.isActive && !radiusWarning && (data.secret || 'isActive' in data))
      await prisma.routerConnection.updateMany({where:{routerId:id,revision:currentRouter.connection.revision+1},data:{syncedAt:new Date()}});
    try {
      await logActivity({
        userId: authCheck.userId,
        username: (session?.user as any)?.username || 'Admin',
        userRole: (session?.user as any)?.role,
        action: 'UPDATE_ROUTER',
        description: `Updated router: ${router.name}`,
        module: 'network',
        status: radiusWarning ? 'warning' : 'success',
        request,
        metadata: {
          routerId: router.id,
          routerName: router.name,
          changes: {
            name: name || undefined,
            ipAddress: ipAddress || undefined,
            nasIpAddress: nasIpAddress || undefined,
            isActive: isActive !== undefined ? isActive : undefined,
            authModeChanged: authModeChanged || undefined,
            authModeMigration: migrationSummary || undefined,
          },
        },
      });
    } catch {
      logError('Activity log error');
    }

    // Return updated router with vpnClient included for frontend RADIUS script refresh
    const updatedRouter = await prisma.router.findUnique({
      where: { id },
      include: { vpnClient: { select: { id: true, name: true, vpnIp: true } } },
    });
    await invalidateKey(CACHE_KEYS.routers);
    return NextResponse.json({
      success: !radiusWarning, radiusWarning,
      router: sanitizeRouterResponse((updatedRouter ?? router) as Record<string, any>),
      vpnClientChanged: vpnClientId !== undefined,
      authModeMigration: migrationSummary,
    });
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2025') {
      return NextResponse.json({ error: 'تغيّرت بيانات الراوتر. حدّث القائمة قبل الحفظ.' }, { status: 409 });
    }
    logError('Update router error');
    return NextResponse.json({ error: 'Failed to update router' }, { status: 500 });
  }
}

// DELETE - Remove router
export async function DELETE(request: NextRequest) {
  const authCheck = await requirePermission('routers.manage');
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;
  const operatorScope = await resolveSessionOperatorScope(session);
  if (operatorScope.isDenied) {
    return NextResponse.json({ error: 'ليس لديك صلاحية حذف الراوترات.' }, { status: 403 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Router ID is required' }, { status: 400 });
    }
    if (!canAccessRouter(operatorScope, id)) {
      return NextResponse.json({ error: 'ليس لديك صلاحية حذف هذا الراوتر.' }, { status: 403 });
    }

    const router = await prisma.router.findUnique({
      where: { id },
      select: { id: true, name: true, ipAddress: true },
    });

    if (!router) {
      return NextResponse.json({ error: 'Router not found' }, { status: 404 });
    }

    // The historical FK sets routerId to NULL on deletion, which would
    // silently turn restricted stock into vouchers valid on every NAS.
    const removed=await prisma.$transaction(async tx=>{
      const locked=await tx.$queryRaw<{id:string}[]>`SELECT id FROM nas WHERE id=${id} FOR UPDATE`;
      if (locked.length!==1 || await tx.voucherRadiusGrant.count({where:{routerId:id}}) || await tx.radiusMember.count({where:{routerId:id}}) || await tx.hotspotVoucher.findFirst({where:{routerId:id},select:{id:true}}) ||
          await tx.pppoeUser.findFirst({where:{routerId:id},select:{id:true}}) ||
          await tx.remoteSite.findFirst({where:{routerId:id},select:{id:true}})) return false;
      await tx.router.delete({where:{id}});
      return true;
    },{isolationLevel:'Serializable'});
    if(!removed)return NextResponse.json({error:'راجع ارتباط الموقع والكروت والمشتركين قبل حذف الراوتر. يمكنك إيقافه مع حفظ نطاقهم.'},{status:409});

    const radiusWarning = await applyNasChanges();

    // Log activity
    try {
      await logActivity({
        userId: authCheck.userId,
        username: (session?.user as any)?.username || 'Admin',
        userRole: (session?.user as any)?.role,
        action: 'DELETE_ROUTER',
        description: `Deleted router: ${router.name}`,
        module: 'network',
        status: radiusWarning ? 'warning' : 'success',
        request,
        metadata: {
          routerId: router.id,
          routerName: router.name,
          ipAddress: router.ipAddress,
        },
      });
    } catch {
      logError('Activity log error');
    }

    await invalidateKey(CACHE_KEYS.routers);
    return NextResponse.json({ success: !radiusWarning, radiusWarning, message: radiusWarning || 'Router deleted successfully' });
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2003') {
      return NextResponse.json({ error: 'للراوتر أجهزة أو صحون ستارلينك أو سجلات مرتبطة. راجع الارتباطات قبل حذفه.' }, { status: 409 });
    }
    logError('Delete router error');
    return NextResponse.json({ error: 'Failed to delete router' }, { status: 500 });
  }
}
