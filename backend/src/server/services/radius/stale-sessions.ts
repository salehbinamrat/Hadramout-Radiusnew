import 'server-only';
import { prisma } from '@/server/db/client';
import { listPppActiveStrict, listHotspotActiveStrict } from '@/server/services/mikrotik/active-sessions.service';
import { reconcileStaleSessions } from './pppoe-session-sync';

export function configuredGrace(value = process.env.RADIUS_STALE_SESSION_MINUTES) {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 15 && minutes <= 43200 ? minutes : 10080;
}

// Manual, global operation only. A timeout, missing source or partial list is
// never interpreted as an empty NAS. No RouterOS writes or synthetic Stops.
export function inspectStaleSessions(minutes = configuredGrace()) {
  return reconcileStaleSessions(prisma, id => listPppActiveStrict(id, false), listHotspotActiveStrict, minutes);
}

export async function cleanupStaleSessions(): Promise<number> {
  return (await inspectStaleSessions()).closed;
}
