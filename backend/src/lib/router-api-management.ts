import type { router, routerConnection } from '@prisma/client';
import { privateHost } from '@/server/services/network/direct-radius';
import { z } from 'zod';

type Binding = Pick<router, 'type' | 'isActive' | 'authMode' | 'nasname' | 'vpnClientId' | 'username' | 'password'> & {
  connection: Pick<routerConnection, 'source' | 'managed' | 'method' | 'syncedAt'> | null;
  remoteSites: { id: string }[];
};

// Management can be removed even if the API is down. Never adopt credentials
// belonging to a legacy device, a VPN client, or a cloud-managed site.
export function supportsLocalApiChange(router: Binding) {
  const c = router.connection;
  return !!(c && router.type === 'mikrotik' && router.isActive && router.authMode === 'radius'
    && c.source === router.nasname && ['LAN_DIRECT', 'PRIVATE_ROUTED'].includes(c.method)
    && !router.vpnClientId && router.remoteSites.length === 0
    && (c.managed || (c.syncedAt && !router.username && !router.password)));
}

const approval = z.object({
  approved: z.literal(true),
  revision: z.number().int().positive(),
  expectedUpdatedAt: z.string().datetime(),
}).strict();

export const apiCredentials = z.object({
  username: z.string().trim().min(1).max(191).regex(/^[^\r\n\0]+$/),
  password: z.string().min(1).max(96).refine(value => !!value.trim() && !value.startsWith('enc:')
    && !/[\r\n\0]/.test(value) && Buffer.byteLength(value) <= 96),
});

export const localApiChange = z.discriminatedUnion('action', [
  approval.extend({action: z.literal('enable-api'), ...apiCredentials.shape}),
  approval.extend({action: z.literal('replace-api'), ...apiCredentials.shape}),
  approval.extend({action: z.literal('disable-api')}),
]);

export function trustedManagementOrigin(request: Request) {
  const origin = new URL(process.env.NEXTAUTH_URL || request.url).origin;
  return origin.startsWith('https://') && request.headers.get('origin') === origin
    && [null, 'same-origin'].includes(request.headers.get('sec-fetch-site'));
}

// A missing (legacy or remote) binding keeps its existing management contract.
// A direct registration must never downgrade to the historical plaintext port.
export function localProbeBlock(router: Pick<router,'ipAddress'|'nasname'|'port'> & {
  connection: Pick<routerConnection,'managed'|'source'> | null;
}) {
  if (!router.connection) return null;
  if (!router.connection.managed) return 'الربط يدوي. لا يتطلب فحص الإدارة.';
  if (router.port !== 8729) return 'توقّف فحص الإدارة. يتطلب الربط المتكامل API-SSL على المنفذ 8729.';
  if (!privateHost(router.ipAddress) || router.connection.source !== router.nasname)
    return 'راجع عنوان الإدارة الخاص وهوية NAS المسجّلة قبل فحص الإدارة.';
  return null;
}
