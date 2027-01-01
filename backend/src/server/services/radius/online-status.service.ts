import 'server-only'
import {presencePlan} from '../presence'
import {Prisma} from '@prisma/client'
import {recentReceipt} from '../session-freshness'
import { prisma } from '@/server/db/client'
import { listPppActive } from '@/server/services/mikrotik/ppp-secret.service'
import { type SubscriberRouter } from './access-policy'

export type OnlineCheckUser = { username: string; router: SubscriberRouter | null }

// A page of filtered subscribers can span many accounting reads. Only reuse
// router replies inside the same authorized request and for the same target.
type SessionDetail = Pick<Prisma.radacctGetPayload<object>,
 'radacctid'|'acctstarttime'|'framedipaddress'|'nasipaddress'|'callingstationid'|'acctinputoctets'|'acctoutputoctets'|'acctsessiontime'>

export type SessionLookup = {
  detail?:SessionDetail
  replies: Map<string, Promise<Set<string> | null>>;
  unknown: Set<string>;
}

export function sessionLookup(): SessionLookup {
  return { replies: new Map(), unknown: new Set() }
}

function readOnce(state: SessionLookup, id: string, target?: { host: string; authMode: string }) {
  const key = JSON.stringify([id, target?.host, target?.authMode])
  let answer = state.replies.get(key)
  if (!answer) {
    answer = listPppActive(id, target).catch(() => null)
    state.replies.set(key, answer)
  }
  return answer
}

/** Input is already restricted to visible, non-stopped subscribers. Only the
 * global operator can use cross-network accounting or search the whole fleet. */
export async function resolveOnlineUsernames(users: OnlineCheckUser[], isGlobal: boolean, state?: SessionLookup, withDetail=false): Promise<Set<string>> {
  if(withDetail && (!state || users.length!==1)) throw Error('A detail read needs one subscriber')
  if(state) state.detail=undefined
  state?.unknown.clear()
  if (!users.length) return new Set()
  const online = new Set<string>()
  const now=new Date()
  const directory=new Map<string,SubscriberRouter & {name:string}>(users.flatMap(u=>u.router?[[u.router.id,{...u.router,name:''}] as const]:[]))
  if(isGlobal && users.some(u=>!u.router)){
    const central=await prisma.router.findMany({where:{isActive:true,authMode:'radius'},
      select:{id:true,name:true,nasname:true,ipAddress:true,authMode:true,isActive:true}})
    for(const router of central)directory.set(router.id,router)
  }
  const plan=await presencePlan(prisma,[...directory.values()],now)
  const ready=new Map(plan.filter(r=>r.state==='ready'&&r.services.includes('pppoe')).map(r=>[r.id,r]))
  const all=[...ready.values()].flatMap(r=>r.addresses)
  const byName=new Map(users.map(u=>[u.username,u.router?ready.get(u.router.id)?.addresses:isGlobal?all:undefined]))
  if(all.length){
    // Fetch a single detail from the same authorized receipt set. Never
    // attach an older session by username or probe a central NAS as fallback.
    const fields = withDetail ? Prisma.sql`a.username,a.nasipaddress,a.radacctid,a.acctstarttime,
      a.framedipaddress,a.callingstationid,a.acctinputoctets,a.acctoutputoctets,a.acctsessiontime` :
      Prisma.sql`DISTINCT a.username,a.nasipaddress`
    const order = withDetail ? Prisma.sql`ORDER BY fresh DESC,a.acctstarttime DESC,a.radacctid DESC LIMIT 1` : Prisma.empty
    const sessions=await prisma.$queryRaw<(SessionDetail & {username:string;fresh:number|bigint})[]>`
      SELECT ${fields}, CASE WHEN ${recentReceipt(now)} THEN 1 ELSE 0 END AS fresh FROM radacct a
      WHERE a.username IN (${Prisma.join([...byName.keys()])}) AND a.nasipaddress IN (${Prisma.join(all)})
        AND a.acctstoptime IS NULL
        AND a.acctsessionid NOT LIKE 'mt-sync-%' AND a.acctsessionid NOT LIKE 'hs-sync-%' ${order}`
    for(const {username,fresh,...row} of sessions)if(byName.get(username)?.includes(row.nasipaddress)){
      if(!Number(fresh)){
        if(!online.has(username))state?.unknown.add(username)
        continue
      }
      state?.unknown.delete(username)
      online.add(username)
      if(withDetail && state)state.detail=row
    }
  }
  const pending = new Map<string, { host: string; authMode: string; names: string[] }>()
  for (const { username, router } of users) {
    if (online.has(username)) continue
    const device=router&&ready.get(router.id)
    if(device&&!device.local)continue
    const host = router && device?.local && device.lastRead.pppoe>device.epoch && (router.ipAddress||router.nasname)
    if (!router || !host) {
      state?.unknown.add(username)
      continue
    }
    let poll = pending.get(router.id)
    if (!poll) {
      poll = { host, authMode: router.authMode, names: [] }
      pending.set(router.id, poll)
    }
    poll.names.push(username)
  }
  // A timeout on one router must not discard another router's valid results.
  const work = [...pending]
  for (let i = 0; i < work.length; i += 8) {
    await Promise.all(work.slice(i,i+8).map(async ([id, poll]) => {
      const names = state ? await readOnce(state,id,{host:poll.host,authMode:poll.authMode})
        : await listPppActive(id, poll).catch(() => null)
      for (const name of poll.names) {
        if (names?.has(name)) { online.add(name); state?.unknown.delete(name) }
        else if (!names) state?.unknown.add(name)
      }
    }))
  }
  return online
}
