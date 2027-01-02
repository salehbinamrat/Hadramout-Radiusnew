import type { OperatorScope } from '@/server/auth/tenant-scope';
import { buildPppoeScopeWhere } from '@/server/auth/tenant-scope';
import { prisma } from '@/server/db/client';

type Target = { id: string; authMode: string; nasname: string; ipAddress: string | null };

/** Never guess a NAS from the number of routers in the operator's list. */
export function radiusTargets<T extends Target>(routers: readonly T[]) {
  const result = new Map<string,T>();
  const ambiguous = new Set<string>();
  for (const router of routers) {
    if (router.authMode !== 'radius') continue;
    for (const ip of [router.nasname,router.ipAddress]) {
      if (!ip || ambiguous.has(ip)) continue;
      if (result.has(ip) && result.get(ip)?.id !== router.id) {
        ambiguous.add(ip);
        result.delete(ip);
      } else result.set(ip,router);
    }
  }
  return result;
}

export async function sessionOwner(scope:OperatorScope, routerId:string, username:string) {
  const customers = buildPppoeScopeWhere(scope,routerId);
  if (!customers.allowed) return null;
  const ppp = await prisma.pppoeUser.findFirst({ where:{...customers.where,username},select:{id:true} });
  if (ppp) {
    // An overlapping card must never be disconnected via the PPPoE write path.
    if (await prisma.hotspotVoucher.findUnique({where:{code:username},select:{id:true}})) return null;
    return 'pppoe';
  }
  const card = await prisma.hotspotVoucher.findFirst({ where:{code:username,routerId},select:{id:true} });
  return card ? 'hotspot' : null;
}

// The serving NAS can be authorized to count a roaming session without being
// the owner of its credentials. This read-only hint never authorizes a write.
// The POST handler rechecks the live session and its identity before CoA.
type Issuer = { routerId:string|null; createdAt:Date };
export function sessionDisconnectReason(
  control:boolean, unique:boolean, routerId:string,
  row:{username:string;acctsessionid:string;acctuniqueid:string;acctstarttime:Date|null},
  subscriber:Issuer|undefined, voucher:Issuer|undefined,
):string|null {
  if (!control) return 'لا تملك صلاحية فصل الجلسات.';
  if (!unique || !row.acctsessionid.trim() || !row.acctuniqueid.trim() || !row.acctstarttime ||
      /^(?:mt-sync-|hs-sync-|local:)/i.test(row.acctsessionid))
    return 'تعذر تأكيد هوية جلسة منفردة على هذا الراوتر.';
  if (subscriber && voucher) return 'تعارض في هوية الحساب. راجع سجل الجلسة.';
  const issuer = subscriber ?? voucher;
  if (!issuer || issuer.routerId!==routerId)
    return 'رصد الجلسة على هذه الوجهة لا يمنح حق فصل الحساب.';
  if (row.acctstarttime < issuer.createdAt) return 'بداية الجلسة تسبق إنشاء الحساب.';
  if (voucher && (!/^[a-zA-Z0-9_.@+-]{1,64}$/.test(row.username) || !/^[a-zA-Z0-9_.:+-]{1,64}$/.test(row.acctsessionid)))
    return 'صيغة هوية الجلسة لا تدعم الفصل الآمن.';
  return null;
}
