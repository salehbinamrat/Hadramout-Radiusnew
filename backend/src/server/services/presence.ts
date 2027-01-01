import { Prisma, type PrismaClient } from '@prisma/client';
import { displaySessions, type DisplayProtocol } from './mikrotik/display-sampler';
import { subscriberRouterEvidence, type SubscriberRouter } from './radius/access-policy';
import { fallbackSeconds, receiptWindow } from './session-freshness';

type Router = SubscriberRouter & {name:string};
type Evidence = {
  id:string; network:string|null; name:string|null; service:string|null;
  hsWindow:number|bigint|null; pppWindow:number|bigint|null;
  epoch:Date|null; hotspot:Date|null; pppoe:Date|null; auth:Date|null;
  start:Date|null; interim:Date|null; stop:Date|null; down:Date|null; receipt:Date|null;
};
type Result = 'waiting'|'disabled'|'ready'|'unavailable'|'disconnected'|'partial';
const protocols = ['hotspot','pppoe'] as const;
const time = (d:Date|null|undefined)=>d?.getTime()??0;
const iso = (n:number)=>n>0?new Date(n).toISOString():null;
const max = (...dates:(Date|null)[])=>Math.max(...dates.map(time));

// Input must already be intersected with operator rights. Resolve ambiguity
// against ALL aliases, without returning foreign identities to this caller.
export async function presencePlan(db: PrismaClient, routers: Router[], now: Date) {
  const ids=routers.map(r=>r.id);
  const owners=await subscriberRouterEvidence(db,routers);
  const rows=ids.length?await db.$queryRaw<Evidence[]>`
    SELECT n.id, m.networkId AS network, w.name, c.service,
      (SELECT w.windowSeconds FROM radius_windows w WHERE w.routerId=n.id AND w.service='hotspot' AND w.verifiedAt<=${now}) AS hsWindow,
      (SELECT w.windowSeconds FROM radius_windows w WHERE w.routerId=n.id AND w.service='pppoe' AND w.verifiedAt<=${now}) AS pppWindow,
      MAX(IF(o.kind='epoch',o.read_at,NULL)) AS epoch,
      MAX(IF(o.kind='hotspot',o.read_at,NULL)) AS hotspot,
      MAX(IF(o.kind='pppoe',o.read_at,NULL)) AS pppoe,
      MAX(IF(o.kind='acct-insert',o.read_at,NULL)) AS start,
      MAX(IF(o.kind='acct-update',o.read_at,NULL)) AS interim,
      MAX(IF(o.kind='acct-stop',o.read_at,NULL)) AS stop,
      MAX(IF(o.kind='link-down',o.read_at,NULL)) AS down,
      (SELECT MAX(t.created_at) FROM radius_attempts t WHERE t.router_id=n.id
        AND t.outcome NOT IN ('PENDING','UNKNOWN') AND t.created_at<=${now}
        AND (t.source_ip=n.nasname OR (c.routerId IS NULL AND t.source_ip=n.ipAddress))) AS auth,
      (SELECT MAX(a.receivedAt) FROM radacct a WHERE a.nasipaddress=n.nasname
        AND a.receivedAt<=${now}
        AND a.acctstoptime IS NULL AND a.acctsessionid NOT LIKE 'mt-sync-%'
        AND a.acctsessionid NOT LIKE 'hs-sync-%') AS receipt
    FROM nas n LEFT JOIN radius_members m ON m.routerId=n.id
    LEFT JOIN radius_networks w ON w.id=m.networkId
    LEFT JOIN router_connections c ON c.routerId=n.id
    LEFT JOIN session_observations o ON o.router_id=n.id AND o.read_at<=${now}
    WHERE n.id IN (${Prisma.join(ids)})
    GROUP BY n.id,n.nasname,n.ipAddress,m.networkId,w.name,c.service,c.routerId`:[];
  const lookup=new Map(rows.map(row=>[row.id,row]));
  return routers.map(r=>{
    const e=lookup.get(r.id);
    if(!e) throw Error('NAS directory changed');
    const local=r.authMode==='local';
    const identity=owners.get(r.id);
    const epoch=time(e.epoch);
    const lastAccounting=max(e.start,e.interim,e.stop,e.receipt);
    const disconnected=!local && time(e.down)>Math.max(lastAccounting,epoch);
    const last=local?max(e.hotspot,e.pppoe):Math.max(lastAccounting,time(e.auth));
    const linked=last>0;
    const windows={hotspot:Number(e.hsWindow??fallbackSeconds),pppoe:Number(e.pppWindow??fallbackSeconds)};
    const maxWindow=e.service==='ppp'?windows.pppoe:e.service==='hotspot'?windows.hotspot:Math.max(windows.hotspot,windows.pppoe);
    const state:Result=!r.isActive?'disabled':!linked?'waiting':disconnected?'disconnected':
      local?(identity?.liveHost && last>epoch?'ready':'unavailable'):
      identity?.addresses.length && lastAccounting>Math.max(epoch,+receiptWindow(now,maxWindow).gt)?'ready':'unavailable';
    const services=protocols.filter(kind=>local?time(e[kind])>0:
      !e.service || e.service==='both'||e.service===(kind==='pppoe'?'ppp':kind));
    return {windows,verified:{hotspot:e.hsWindow!=null,pppoe:e.pppWindow!=null},id:r.id,network:e.network?'network:'+e.network:'router:'+r.id,name:e.name||r.name,local,state,services,
      epoch,cutoff:Math.max(epoch,time(e.down)),addresses:identity?.addresses??[],lastSuccess:iso(local?last:lastAccounting),
      authenticationAt:iso(time(e.auth)),startAt:iso(time(e.start)),interimAt:iso(time(e.interim)),stopAt:iso(time(e.stop)),
      lastRead:{hotspot:time(e.hotspot),pppoe:time(e.pppoe)}};
  });
}
export type Plan = Awaited<ReturnType<typeof presencePlan>>;

export function activeAddresses(plan:Plan) {
  // Include stale NAS for the unconfirmed count. The per-session cutoff
  // remains mandatory even on a router with recent authentication.
  return plan.flatMap(r=>!r.local && (r.state==='ready'||r.state==='unavailable')?r.addresses:[]);
}

export async function samplePlan(plan:Plan, protocol:DisplayProtocol|null=null, budget=650) {
  const devices=plan.filter(r=>r.local && r.state==='ready');
  const enabled=new Map(devices.map(r=>[r.id,r.services.filter(p=>r.lastRead[p]>r.epoch)]));
  return displaySessions(devices.map(r=>r.id),protocol,budget,enabled,new Map(devices.map(d=>[d.id,d.epoch])));
}

export function summarizeCoverage(plan:Plan, sample:Awaited<ReturnType<typeof samplePlan>>['freshness']|null, now:Date, focus:DisplayProtocol|null=null) {
  const obs=new Map(sample?.observations.map(o=>[o.routerId+':'+o.type,o]));
  function summarize(kind?:DisplayProtocol) {
    const groups=new Map<string, {name:string; states:Result[]; last:number}>();
    for(const row of plan) {
      if(kind&&!row.services.includes(kind)&&row.state!=='waiting'&&row.state!=='disabled')continue;
      const g=groups.get(row.network)??{name:row.name,states:[],last:0};
      const required=kind?[kind]:row.services;
      if(row.local&&row.state==='ready') {
        for(const p of required){
          const found=obs.get(row.id+':'+p);
          const ready=found?.status==='ready' && Date.parse(found.sampledAt??'')>row.epoch;
          g.states.push(ready?'ready':'unavailable');
          g.last=Math.max(g.last,ready?Date.parse(found!.sampledAt!):row.lastRead[p]);
        }
      } else {
        const staleService = !row.local && row.state==='ready' && kind &&
          Date.parse(row.lastSuccess??'')<=+receiptWindow(now,row.windows?.[kind]).gt;
        g.states.push(staleService?'unavailable':row.state);
        g.last=Math.max(g.last,Date.parse(row.lastSuccess??'')||0);
      }
      groups.set(row.network,g);
    }
    const networks=[...groups.values()].map(g=>{
      const required=g.states.filter(s=>s!=='waiting'&&s!=='disabled');
      const state:Result=!required.length?(g.states.includes('waiting')?'waiting':'disabled'):
        required.every(s=>s==='ready')?'ready':required.every(s=>s==='disconnected')?'disconnected':
        required.includes('ready')?'partial':'unavailable';
      return {name:g.name,state,lastSuccess:iso(g.last)};
    });
    const count=(s:Result)=>networks.filter(n=>n.state===s).length;
    const ready=count('ready'), waiting=count('waiting'),disabled=count('disabled');
    const linked=networks.length-waiting-disabled;
    const disconnected=count('disconnected');
    const state=!linked?'waiting':ready===linked?'complete':disconnected===linked?'disconnected':
      ready+count('partial')?'partial':'unavailable';
    return {state,registered:networks.length,linked,waiting,disabled,ready,disconnected,
      failed:linked-ready-disconnected,canCount:['complete','partial','disconnected'].includes(state),
      issues:networks.filter(n=>['partial','unavailable','disconnected'].includes(n.state)).map(n=>({...n,
        reason:n.state==='disconnected'?'ثبت غياب مسارات المحاسبة':'تعذّر تأكيد القراءة الحالية'}))};
  }
  return {...summarize(focus??undefined),measuredAt:now.toISOString(),hotspot:summarize('hotspot'),pppoe:summarize('pppoe'),
    sources:plan.map(({id,state,services,lastSuccess,authenticationAt,startAt,interimAt,stopAt,windows,verified})=>
      ({id,state,services,lastSuccess,authenticationAt,startAt,interimAt,stopAt,windows,verified}))};
}

// Single-NAS views use exactly the identity and revocation boundary of the
// central plan. A later successful receipt never revives the previous rows.
export async function routerPresence(db:PrismaClient,id:string|null,now:Date) {
  if(!id)return null;
  const router=await db.router.findUnique({where:{id},select:{
    id:true,name:true,ipAddress:true,nasname:true,isActive:true,authMode:true,
  }});
  return router?(await presencePlan(db,[router],now))[0]:null;
}
export function currentSessionWhere(row:Plan[number]|null,kind:DisplayProtocol,now:Date): Prisma.radacctWhereInput {
  const window=receiptWindow(now,row?.windows[kind]);
  const allowed=row?.state==='ready'&&!row.local&&row.services.includes(kind);
  return {acctstoptime:null,nasipaddress:{in:allowed?row.addresses:[]},
    receivedAt:{gt:new Date(Math.max(+window.gt,row?.cutoff??0)),lte:now},
    NOT:[{acctsessionid:{startsWith:'mt-sync-'}},{acctsessionid:{startsWith:'hs-sync-'}}]};
}
