import { NextRequest, NextResponse } from 'next/server';
import { RouterOSAPI } from 'node-routeros';
import { requirePermission } from '@/server/middleware/api-auth';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { canAccessRouter } from '@/server/auth/tenant-scope';
import { prisma } from '@/server/db/client';
import { decryptSecretSafe } from '@/server/crypto/secret-vault';
import { localProbeBlock } from '@/lib/router-api-management';
import { redactSensitiveSecrets } from '@/lib/radius-security-policy';
import { AlertCooldownTracker, evaluateNodeHealth, runBoundedConcurrency } from '@/server/network/health-evaluator';
import { freshness, freshnessMs, probeHistory, saveProbes, type RouterState } from '@/server/network/router-observations';

const routerAlertTracker = new AlertCooldownTracker(10 * 60 * 1000);

async function within<T>(operation: Promise<T>, ms = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readField(conn: RouterOSAPI, path: string, field: string) {
  try {
    const rows = await within(conn.write(path,['=.proplist='+field]));
    const value = Array.isArray(rows) ? rows[0]?.[field] : null;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

type Target = { id: string; name: string; isActive: boolean; type: string; ipAddress: string;
  nasname: string; connection: {managed:boolean;source:string}|null;
  port: number; username: string | null; password: string | null };

async function probe(router: Target, previous: string | null) {
  let conn: RouterOSAPI | undefined;
  let reachable: boolean | null = null;
  let latencyMs: number | null = null;
  let identity: string | null = null;
  let uptime: string | null = null;
  let state: RouterState;
  const reasons: string[] = [];
  const checkedAt = new Date().toISOString();
  const blocked = localProbeBlock(router);
  if (!router.isActive) {
    state = 'disabled';
    reasons.push('السجل معطّل. لم يجرِ فحص الجهاز.');
  } else if (router.type !== 'mikrotik') {
    state = 'unsupported';
    reasons.push('فحص RouterOS لا ينطبق على نوع هذا الجهاز.');
  } else if (blocked) {
    state = 'unsupported';
    reasons.push(blocked);
  } else if (!router.ipAddress || !router.username || !router.password) {
    state = 'failed';
    reasons.push('بيانات الاتصال بواجهة RouterOS غير مكتملة.');
  } else {
    let socketFailed = false;
    try {
      const password=decryptSecretSafe(router.password);
      conn = new RouterOSAPI({ host: router.ipAddress, user: router.username,
        password, port: router.port || 8728, timeout: 5,...(router.port===8729&&{tls:{rejectUnauthorized:true}}) });
      conn.on('error', () => { socketFailed = true; });
      const started = performance.now();
      await within(conn.connect());
      reachable = true;
      latencyMs = Math.round(performance.now() - started);
      const name = await readField(conn, '/system/identity/print', 'name');
      const duration = await readField(conn, '/system/resource/print', 'uptime');
      identity = name && redactSensitiveSecrets(name,[password]).slice(0,191);
      uptime = duration && redactSensitiveSecrets(duration,[password]).slice(0,64);
      if (!identity) reasons.push('تعذّرت قراءة هوية الراوتر.');
      if (!uptime) reasons.push('تعذّرت قراءة موارد الراوتر ووقت التشغيل.');
      if (socketFailed) reasons.push('انقطع الاتصال أثناء الفحص.');
      state = socketFailed || (!identity && !uptime) ? 'failed' : identity && uptime ? 'ready' : 'partial';
    } catch (error) {
      const code = error instanceof Error ? String('code' in error ? error.code : '') + ' ' + error.message : '';
      if (reachable === null && /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(code)) {
        reachable = false;
        state = 'unreachable';
        reasons.push('تعذّر الوصول إلى منفذ RouterOS.');
      } else {
        state = 'failed';
        reasons.push(/CERT_|SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(code)
          ? 'تعذّر التحقق من شهادة الإدارة. راجع مدة الصلاحية والثقة ومطابقة عنوان الإدارة للشهادة.'
          : /CANTLOGIN|cannot log in|invalid user name|permission denied/i.test(code)
          ? 'تعذّر دخول الإدارة. راجع حساب RouterOS وصلاحياته.'
          : /timeout|ETIMEDOUT/i.test(code) ? 'انتهت مهلة فحص الإدارة. لم يتأكد انقطاع الراوتر.'
          : 'تعذّر إنشاء جلسة RouterOS. راجع إعدادات الاتصال وصلاحيات الحساب.');
      }
    } finally {
      try { if (conn) await within(Promise.resolve(conn.close()), 1000); } catch { /* connection already closed */ }
    }
  }
  const lastSuccessfulAt = state === 'ready' ? checkedAt : blocked ? null : previous;
  const measured = reachable === true
    ? evaluateNodeHealth({ id: router.id, name: router.name, reachable, latencyMs, packetLossPct: null })
    : null;
  const severity = state === 'unreachable' ? 'unreachable' : measured?.severity === 'critical'
    ? 'critical' : state === 'ready' ? measured!.severity : 'degraded';
  return {
    id: router.id, source: 'RouterOS', state, isActive: router.isActive,
    online: state === 'ready' ? true : state === 'unreachable' ? false : null,
    reachable, identity, uptime, latencyMs, packetLossPct: null,
    checkedAt, lastSuccessfulAt, ...freshness(lastSuccessfulAt, Date.now()), ttlMs: freshnessMs,
    health: { severity, reasons: [...reasons, ...(measured?.reasons ?? [])] },
    alertAction: state === 'disabled' || state === 'unsupported' ? 'suppress'
      : routerAlertTracker.shouldNotify(router.id, severity),
  };
}

export async function POST(request: NextRequest) {
  const auth = await requirePermission('routers.view');
  if (!auth.authorized) return auth.response;
  const scope = await resolveSessionOperatorScope(auth.session);
  if (scope.isDenied) return NextResponse.json({ error: 'غير مصرح.' }, { status: 403 });
  const routerIds: unknown = (await request.json().catch(() => null))?.routerIds;
  if (!Array.isArray(routerIds) || routerIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 191)) {
    return NextResponse.json({ error: 'مصفوفة معرفات الراوترات مطلوبة.' }, { status: 400 });
  }
  const ids = [...new Set<string>(routerIds)];
  if (ids.some(id => !canAccessRouter(scope, id))) {
    return NextResponse.json({ error: 'الراوتر خارج النطاق المسموح.' }, { status: 403 });
  }
  try {
    const rows = await prisma.router.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, ipAddress: true, type: true, isActive: true,
        username: true, password: true, port: true, updatedAt: true, nasname:true,
        connection:{select:{managed:true,source:true}} },
      orderBy: { id: 'asc' },
    });
    const routers = rows.filter(r => canAccessRouter(scope, r.id));
    const history = await probeHistory(prisma, routers).catch(() => null);
    const samples = await runBoundedConcurrency(routers, 6, r => probe(r, history?.get(r.id)?.lastSuccessfulAt ?? null));
    const stored = await saveProbes(prisma, samples).then(() => true, () => false);
    const statusMap = Object.fromEntries(samples.map(sample => {
      if (!history || !stored) sample.health.reasons.push('تعذّر تحديث سجل القياسات.');
      return [sample.id, { ...sample, ...freshness(sample.lastSuccessfulAt, Date.now()) }];
    }));
    return NextResponse.json({ statusMap }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'تعذّر فحص حالة الراوترات.' }, { status: 500 });
  }
}
