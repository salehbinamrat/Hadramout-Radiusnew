import 'server-only';
import { prisma } from '@/server/db/client';
import { listPppActiveStrict, listHotspotActiveStrict } from '@/server/services/mikrotik/active-sessions.service';
import { pppoeGraceMinutes, reconcileStaleSessions } from './pppoe-session-sync';

// Bound both periodic and demand-driven reviews. Claim a database lease in a
// separate statement so no pooled SQL connection remains pinned during I/O.
let running:Promise<number>|undefined;
let next=0;
export function scheduleReconciliation() {
  if(running) return running;
  if(Date.now()<next) return Promise.resolve(0);
  next=Date.now()+60_000;
  running=runReview().finally(()=>{running=undefined;});
  return running;
}
async function runReview(){
  const minutes=pppoeGraceMinutes(process.env.RADIUS_STALE_SESSION_MINUTES,15);
  const rows=await prisma.$queryRaw<{id:string}[]>`SELECT n.id FROM nas n
    LEFT JOIN session_observations lease ON lease.router_id=n.id AND lease.kind='review-lease'
    WHERE n.isActive=1 AND n.authMode='radius' AND n.username<>'' AND n.password<>''
    AND (lease.read_at IS NULL OR lease.read_at<UTC_TIMESTAMP(3)-INTERVAL 4 MINUTE)
    AND EXISTS(SELECT 1 FROM radacct a WHERE (a.nasipaddress=n.nasname OR (a.nasipaddress=n.ipAddress AND NOT EXISTS (SELECT 1 FROM router_connections rc WHERE rc.routerId=n.id))) AND a.acctstoptime IS NULL
      AND a.acctsessionid NOT LIKE 'mt-sync-%' AND a.acctsessionid NOT LIKE 'hs-sync-%'
      AND NOT EXISTS (SELECT 1 FROM session_observations cut WHERE cut.router_id=n.id
        AND cut.kind='epoch' AND cut.read_at>=a.receivedAt)
      AND a.receivedAt<UTC_TIMESTAMP(3)-INTERVAL ${minutes} MINUTE)
    ORDER BY lease.read_at,n.id LIMIT 8`;
  const routerIds:string[]=[];
  for(const r of rows){
    await prisma.$executeRaw`INSERT IGNORE INTO session_observations(router_id,kind,read_at)
      VALUES (${r.id},'review-lease','1970-01-01')`;
    const won=await prisma.$executeRaw`UPDATE session_observations SET read_at=UTC_TIMESTAMP(3)
      WHERE router_id=${r.id} AND kind='review-lease' AND read_at<UTC_TIMESTAMP(3)-INTERVAL 4 MINUTE`;
    if(won===1) routerIds.push(r.id);
  }
  const report=await reconcileStaleSessions(prisma,id=>listPppActiveStrict(id,false),listHotspotActiveStrict,minutes,{routerIds});
  if(report.failed||report.errors.length) throw Error('تعذر إكمال مراجعة الجلسات');
  return report.closed;
}
