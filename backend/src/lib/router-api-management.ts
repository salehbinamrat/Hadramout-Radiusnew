import type { router, routerConnection } from '@prisma/client';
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

export const localApiChange = z.discriminatedUnion('action', [
  approval.extend({
    action: z.literal('enable-api'),
    username: z.string().trim().min(1).max(191).regex(/^[^\r\n\0]+$/),
    password: z.string().min(1).max(96).refine(value => !!value.trim() && !value.startsWith('enc:')
      && !/[\r\n\0]/.test(value) && Buffer.byteLength(value) <= 96),
  }),
  approval.extend({action: z.literal('disable-api')}),
]);
