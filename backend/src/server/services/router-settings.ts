import { directConnection } from './network/direct-radius';
import { withRouterDeadline } from './mikrotik/transport';
import { z } from 'zod';
import type { router } from '@prisma/client';
import { RouterOSAPI } from 'node-routeros';
import { decryptSecretSafe, encryptSecretIfConfigured } from '@/server/crypto/secret-vault';

const text = z.string().trim().max(191);
const numeric = z.union([z.number(), z.string().trim().min(1)]).transform(value => Number(value)).pipe(z.number().finite());
const coordinate = (limit: number) => z.union([
  z.null(), z.literal('').transform(() => null), numeric.pipe(z.number().min(-limit).max(limit)),
]);

// Legacy clients send the whole form, including empty redacted credentials.
// Only an explicitly supplied, non-blank replacement changes a credential.
export const routerFields = z.object({
  name: text.min(1),
  type: z.enum(['mikrotik', 'gateway', 'other']),
  ipAddress: text.min(1),
  nasIpAddress: text,
  nasname: text,
  authMode: z.enum(['radius', 'local']),
  port: numeric.pipe(z.number().int().min(1).max(65535)),
  coaPort: numeric.pipe(z.number().int().min(1).max(65535)),
  username: text.nullable(),
  password: z.string().max(191).nullable(),
  secret: text.nullable(),
  latitude: coordinate(90),
  longitude: coordinate(180),
  description: text.nullable(),
  vpnClientId: text.nullable(),
  isActive: z.boolean(),
}).partial();

export const createRouterFields = routerFields.required({ name: true, ipAddress: true }).extend({connection: directConnection.optional()});
export const updateRouterFields = routerFields.extend({
  id: text.min(1), expectedUpdatedAt: z.string().datetime().optional(),
});

type Editable = Pick<router, 'name' | 'type' | 'authMode' | 'ipAddress' | 'nasname' | 'port' | 'coaPort' | 'username'
  | 'password' | 'secret' | 'latitude' | 'longitude' | 'description' | 'vpnClientId' | 'isActive'>;

export function changedRouterFields(current: router, values: z.infer<typeof updateRouterFields>) {
  const data: Partial<Editable> = {};
  function change<K extends keyof Editable>(key: K, value: Editable[K] | undefined) {
    if (value !== undefined && value !== current[key]) data[key] = value;
  }
  change('name', values.name);
  change('type', values.type);
  change('ipAddress', values.ipAddress);
  // A router's API host and its RADIUS source address can be different.
  change('nasname', values.nasIpAddress || values.nasname || undefined);
  change('isActive', values.isActive);
  change('description', values.description === '' ? null : values.description);
  change('latitude', values.latitude);
  change('longitude', values.longitude);
  change('vpnClientId', values.vpnClientId === '' ? null : values.vpnClientId);
  change('secret', values.secret || undefined);
  change('coaPort', values.coaPort);
  if ((data.type ?? current.type) === 'mikrotik') {
    change('authMode', values.authMode);
    change('port', values.port);
    change('username', values.username || undefined);
    if (values.password?.trim()) data.password = encryptSecretIfConfigured(values.password);
  }
  return data;
}

type ApiSettings = Pick<Editable, 'ipAddress' | 'username' | 'port' | 'password'>

function probeFailure(diagnosis: string, message: string) {
  return {success: false as const, diagnosis, message}
}

// Classify internally. RouterOS, socket and TLS errors may contain sensitive values.
function connectionFailure(error: unknown, port: number) {
  const reason = error instanceof Error ? error.message : String(error)
  if (/wrong password|cannot log in|invalid user|login fail|not logged in|authentication failed/i.test(reason))
    return probeFailure('auth_failed', 'رفض MikroTik تسجيل الدخول. راجع الحساب وكلمة المرور وصلاحية API.')
  if (/not enough permissions|not permitted|permission denied/i.test(reason))
    return probeFailure('permission', 'راجع صلاحية قراءة هوية الراوتر لحساب API في MikroTik.')
  if (/ECONNREFUSED/i.test(reason))
    return probeFailure('port_refused', 'رفض الراوتر الاتصال. راجع تفعيل الخدمة ورقم المنفذ في IP → Services.')
  if (port === 8729 && /cert|TLS|SSL|issuer|self.signed/i.test(reason))
    return probeFailure('tls', 'تعذّر التحقق من API-SSL. راجع صلاحية الشهادة وثقة الخادم بها ومطابقتها لعنوان الراوتر.')
  if (/timeout|timed ?out|unreachable|EHOSTUNREACH|ENETUNREACH|ENOTFOUND/i.test(reason))
    return probeFailure('unreachable', 'تعذّر الوصول من الخادم. راجع عنوان الإدارة والمنفذ والسماح لعنوان الخادم في MikroTik.')
  return probeFailure('unknown', 'تعذّر التحقق من اتصال MikroTik. راجع عنوان الإدارة ومنفذ API وبيانات الحساب.')
}

// The form and the final save must both prove the same read-only operation.
export async function probeRouterApi(settings: ApiSettings, expectedPeer?: string) {
  if (!settings.username || !settings.password)
    return probeFailure('credentials', 'أدخل اسم المستخدم وكلمة مرور حساب MikroTik.')
  let client: RouterOSAPI | undefined
  try {
    client = new RouterOSAPI({
      host: settings.ipAddress, user: settings.username, password: settings.password,
      port: settings.port, timeout: 5,
      ...(settings.port === 8729 && {tls: {rejectUnauthorized: true, minVersion: 'TLSv1.2' as const}}),
    })
    client.on('error', () => {})
    await withRouterDeadline(client.connect())
    const identity = await withRouterDeadline(client.write('/system/identity/print'))
    const name = identity?.[0]?.name
    if (typeof name !== 'string' || !name.trim())
      return probeFailure('identity', 'لم يرسل MikroTik اسم الجهاز. راجع System → Identity وصلاحية القراءة.')
    if (expectedPeer) {
      const interfaces = await withRouterDeadline(client.write('/interface/wireguard/print',['=.proplist=public-key,disabled']))
      if (interfaces.filter(r => r['public-key'] === expectedPeer && ['false','no'].includes(String(r.disabled))).length !== 1)
        return probeFailure('peer', 'تعذّر التحقق من هوية النظير.')
    }
    return {success: true as const, identity: name, usedPort: settings.port, message: 'نجح اتصال الإدارة وقراءة هوية الراوتر.'}
  } catch (error) {
    return connectionFailure(error, settings.port)
  } finally {
    try { if (client) await withRouterDeadline(Promise.resolve(client.close()), 1000) } catch { /* already closed */ }
  }
}

export async function checkStoredRouterApi(settings: ApiSettings, expectedPeer?: string) {
  try {
    const password = settings.password && decryptSecretSafe(settings.password)
    return await probeRouterApi({...settings, password}, expectedPeer)
  } catch {
    return probeFailure('credentials', 'تعذّرت قراءة بيانات الإدارة. أعد إدخال كلمة مرور الراوتر.')
  }
}

export async function verifyRouterApi(settings: ApiSettings, expectedPeer?: string) {
  return (await checkStoredRouterApi(settings, expectedPeer)).success
}
