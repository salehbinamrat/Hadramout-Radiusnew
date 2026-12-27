// Pure read-only projections for the offline prototyping lab. The server must
// authorize and filter the data before an eventual production integration.
type Event = { site: string; id: string; parent?: string; at: number; state: 'down' | 'up' | 'unknown'; maintenance?: boolean };
export function incidents(events: Event[], site: string, allowed: string[], now: number) {
  if (!site || !allowed.includes(site)) throw Error('لا تملك إذن عرض الموقع');
  const latest = new Map<string, Event>();
  for (const e of events.filter(e=>e.site===site && e.at<=now).sort((a,b)=>a.at-b.at)) {
    const prior = latest.get(e.id);
    const conflict = prior?.at===e.at && (prior.state!==e.state || prior.parent!==e.parent);
    latest.set(e.id, conflict || now-e.at>=900_000 ? {...e,state:'unknown'} : e);
  }
  const roots = new Map<string,string[]>();
  const unknown:string[]=[];
  for (const e of latest.values()) {
    if (e.state==='unknown') {unknown.push(e.id); continue;}
    if (e.state!=='down' || e.maintenance) continue;
    let root = e;
    const visited = new Set([root.id]);
    while (root.parent) {
      const parent = latest.get(root.parent);
      if (!parent || parent.state!=='down' || parent.maintenance) break;
      if (visited.has(parent.id)) throw Error('تعارض في تبعيات الموقع');
      visited.add(parent.id);
      root=parent;
    }
    const affected=roots.get(root.id) ?? [];
    if (root.id!==e.id) affected.push(e.id);
    roots.set(root.id,affected);
  }
  return {
    uncertain: unknown,
    incidents: Array.from(roots,([id,children])=>({id,children,
      explanation:children.length ? 'انقطاع مشترك مرجّح. افحص الوصلة الأم أولًا.' : 'انقطاع منفرد. تحقق من مسار الإدارة والطاقة.',
    })).sort((a,b)=>b.children.length-a.children.length),
  };
}

export function warnings(samples: {at:number; loss:number|null; maintenance?:boolean}[]) {
  const out: {at:number;type:string}[]=[];
  let high=0,low=0,active=false,previous=-Infinity,lastAlert=-Infinity,missing=false;
  for (const {at,loss,maintenance} of samples) {
    if (!Number.isFinite(at) || at<=previous) continue;
    if (at-previous>120000) high=low=0;
    previous=at;
    if (maintenance) { high=low=0;continue; }
    if (loss===null || !Number.isFinite(loss) || loss<0 || loss>100) {
      if (!missing) out.push({at,type:'missing'});
      high=low=0;missing=true;continue;
    }
    missing=false;
    high=loss>=5?high+1:0;
    low=loss<=2?low+1:0;
    if (!active && high>=3 && at-lastAlert>=300000) {
      active=true;lastAlert=at;out.push({at,type:'warning'});
    } else if (active && low>=3) {
      active=false;out.push({at,type:'recovery'});
    }
  }
  return out;
}

function exact(n:number) {
  if (!Number.isSafeInteger(n)) throw Error('راجع قيمة الريال أو الوزن');
  return n;
}
type Revenue={sales:number; refunds:number};
export function explain(before:Revenue,after:Revenue) {
  const prior=exact(exact(before.sales)-exact(before.refunds));
  const current=exact(exact(after.sales)-exact(after.refunds));
  const delta=exact(current-prior);
  return {prior,current,delta,sales:exact(after.sales-before.sales),refunds:exact(before.refunds-after.refunds),
    percent:prior===0?null:delta*100/prior};
}
export function allocate(total:number,weights:number[]) {
  if (exact(total)<0 || !weights.length || weights.some(w=>exact(w)<0)) throw Error('راجع التوزيع');
  const units=weights.reduce((s,w)=>s+BigInt(w),0n);
  if (!units) throw Error('لا تتوفر أوزان');
  const parts=weights.map((w,i)=>({i,cost:BigInt(total)*BigInt(w)}));
  const result=parts.map(p=>Number(p.cost/units));
  const order=parts.sort((a,b)=>Number(b.cost%units-a.cost%units)||a.i-b.i);
  const residual=total-result.reduce((s,n)=>s+n,0);
  for (const p of order.slice(0,residual)) result[p.i]++;
  return result;
}
export function profit(revenue:number,direct:number|null,shared:number|null) {
  if (shared===null || direct===null) return null;
  const value=exact(exact(exact(revenue)-exact(direct))-exact(shared));
  return {value,margin:revenue===0?null:100*value/revenue};
}

// Compare yesterday and the corresponding day last week on rolling holdouts.
// Input is one ordered observation per calendar day. Missing days use null.
export function capacity(days:(number|null)[],changed:boolean) {
  if (changed || days.length<28 || days.some(x=>x===null || !Number.isFinite(x) || x<0)) return null;
  const series=days as number[];
  const trials=[7,1].map(lag=>{
    const errors=series.slice(7).map((v,i)=>Math.abs(v-series[i+7-lag]));
    const mae=errors.reduce((a,b)=>a+b,0)/errors.length;
    const checked=errors.slice(7).filter((v,i)=>v<=Math.max(...errors.slice(i,i+7))).length;
    return {lag,mae,coverage:checked/(errors.length-7),radius:Math.max(...errors.slice(-7)),next:series.at(-lag)!};
  });
  return {best:trials[0].mae<=trials[1].mae?trials[0]:trials[1],trials};
}
export function maintenanceBlockers(checks:Record<string,boolean>) {
  return Object.entries({approved:'اطلب موافقة المالك',trusted:'تحقق من المصدر',compatible:'راجع توافق الإصدارات',
    disk:'وفّر مساحة كافية',restore:'اختبر الاستعادة',rollback:'جهّز الرجوع',window:'حدّد نافذة الصيانة'})
    .filter(([key])=>checks[key]!==true).map(([,action])=>action);
}
