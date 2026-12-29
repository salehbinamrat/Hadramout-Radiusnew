// RouterOS API words only. Never accept raw RouterOS commands or names from the browser.
type Row=Record<string,string>;
export type Talk=(path:string, args:string[])=>Promise<Row[]>;
export type LanBinding={
  routerId:string; host:string; server:string; source:string;
  revision:number; stamp:string;
};
type Profile={id:string;name:string;servers:string[];radius:boolean;accounting:boolean;interval:string};
export type LanState={binding:LanBinding;identity:string;entry:string|null;profiles:Profile[]};
export type LanChange={before:LanState;after:LanState;selected:string[]};
type Guard=()=>Promise<void>;
export class LanIssue extends Error {}
function stop(reason:string):never { throw new LanIssue(reason); }
const idPattern=/^\*[A-Fa-f0-9]{1,16}$/;
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const marker=(b:LanBinding)=>'hr-local-'+b.routerId;
function flag(value:string) {
  if(['true','yes'].includes(value))return true;
  if(['false','no'].includes(value))return false;
  return stop('READ');
}
function label(value:string) {
  if(!value||value.length>128||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value))stop('READ');
  return value;
}
async function read(talk:Talk,path:string,fields:string){
  const rows=await talk(path+'/print',['=.proplist='+fields]);
  if(!Array.isArray(rows)||rows.length>1024)stop('READ');
  return rows;
}

async function destination(talk:Talk,b:LanBinding) {
  const rows=await read(talk,'/radius','.id,comment,address,service,src-address,authentication-port,accounting-port,called-id,domain,disabled');
  let entry:string|null=null;
  for(const row of rows){
    const ours=row.comment===marker(b);
    if(!ours && row.address!==b.server && row.service &&
        !row.service.split(',').map(s=>s.trim()).includes('hotspot'))continue;
    // Never replace an operator entry or silently change HotSpot failover order.
    if(!ours || entry || !idPattern.test(row['.id']) || row.address!==b.server ||
      row['src-address']!==b.source || row.service!=='hotspot' || row['called-id'] || row.domain ||
      row['authentication-port']!=='1812'||row['accounting-port']!=='1813'||flag(row.disabled))
      stop('CONFLICT');
    entry=row['.id'];
  }
  return entry;
}

export async function inspectLan(talk:Talk,binding:LanBinding):Promise<LanState>{
  const identities=await read(talk,'/system/identity','name');
  if(identities.length!==1)stop('READ');
  const identity=label(identities[0].name);
  const ips=await read(talk,'/ip/address','address,disabled,invalid');
  if(!ips.some(r=>r.address?.split('/')[0]===binding.source&&!flag(r.disabled)&&
    (r.invalid===undefined||!flag(r.invalid))))stop('SOURCE');
  const entry=await destination(talk,binding);
  const servers=await read(talk,'/ip/hotspot','name,profile');
  const rows=await read(talk,'/ip/hotspot/profile','.id,name,use-radius,radius-accounting,radius-interim-update');
  if(new Set(rows.map(r=>r.name)).size!==rows.length||new Set(rows.map(r=>r['.id'])).size!==rows.length||
    servers.some(s=>!s.name||!rows.some(r=>r.name===s.profile)))stop('READ');
  const profiles=rows.map(r=>{
    const id=r['.id'],name=label(r.name),raw=label(r['radius-interim-update']);
    const interval=['00:05:00','5m0s','300s'].includes(raw)?'5m':raw;
    if(!idPattern.test(id)||!/^(received|[0-9wdhms:.]+)$/.test(interval))stop('READ');
    return {id,name,servers:servers.filter(s=>s.profile===name).map(s=>label(s.name)).sort(compare),
      radius:flag(r['use-radius']),accounting:flag(r['radius-accounting']),interval};
  }).sort((a,b)=>compare(a.id,b.id));
  if(!profiles.some(p=>p.servers.length))stop('EMPTY');
  return {binding,identity,entry,profiles};
}

export function choices(state:LanState){
  return state.profiles.filter(p=>p.servers.length).map(({id,name,servers,radius,accounting})=>
    ({id,name,servers,radius,accounting}));
}
function planned(before:LanState,selected:string[]) {
  if(!selected.length||selected.length>32||new Set(selected).size!==selected.length||
    selected.some(id=>!before.profiles.some(p=>p.id===id&&p.servers.length)))stop('SELECTION');
  // Adding the first HotSpot destination would also expose any already-enabled
  // servers outside the selection. Require explicit selection of those profiles.
  if(!before.entry&&before.profiles.some(p=>p.radius&&p.servers.length&&!selected.includes(p.id)))stop('SCOPE');
  return before.profiles.map(p=>selected.includes(p.id)?{...p,radius:true,accounting:true,interval:'5m'}:p);
}
export function checkSelection(before:LanState,selected:string[]){
  planned(before,selected);
}
function setProfile(talk:Talk,p:Profile){
  return talk('/ip/hotspot/profile/set',['=.id='+p.id,'=use-radius='+(p.radius?'yes':'no'),
    '=radius-accounting='+(p.accounting?'yes':'no'),'=radius-interim-update='+p.interval]);
}
export async function assertCurrent(talk:Talk,state:LanState) {
  if(!same(state,await inspectLan(talk,state.binding)))stop('STALE');
}

// Restore only after proving the current state still matches this operation.
// Reverse profile writes before deleting a destination owned by this operation.
export async function restoreLan(talk:Talk,change:LanChange,guard:Guard) {
  const {before,after,selected}=change;
  let current=after;
  await assertCurrent(talk,current);
  for(const id of [...selected].reverse()){
    const old=before.profiles.find(p=>p.id===id);
    if(!old||same(old,current.profiles.find(p=>p.id===id)))continue;
    await guard();
    await setProfile(talk,old);
    current={...current,profiles:current.profiles.map(p=>p.id===id?old:p)};
    await assertCurrent(talk,current);
  }
  if(!before.entry&&current.entry){
    await guard();
    await talk('/radius/remove',['=.id='+current.entry]);
  }
  await assertCurrent(talk,before);
}

export async function applyLan(talk:Talk,before:LanState,selected:string[],key:()=>string,guard:Guard,
  save:(change:LanChange)=>Promise<void>){
  const profiles=planned(before,selected);
  await assertCurrent(talk,before);
  let current=before;
  const change=()=>({before,after:current,selected});
  let writing=false;
  try{
    if(!before.entry){
      const b=before.binding;
      const secret=key();
      if(!/^[A-Za-z0-9_!@%+=.-]{16,96}$/.test(secret))stop('SECRET');
      await guard();
      writing=true;
      await talk('/radius/add',['=address='+b.server,'=src-address='+b.source,'=service=hotspot',
        '=authentication-port=1812','=accounting-port=1813','=timeout=3s','=secret='+secret,'=comment='+marker(b)]);
      const entry=await destination(talk,b);
      if(!entry)stop('VERIFY');
      current={...current,entry};
      await assertCurrent(talk,current);
    }
    for(const id of selected){
      const next=profiles.find(p=>p.id===id)!;
      if(same(next,current.profiles.find(p=>p.id===id)))continue;
      await guard();
      writing=true;
      await setProfile(talk,next);
      current={...current,profiles:current.profiles.map(p=>p.id===id?next:p)};
      await assertCurrent(talk,current);
    }
    await guard();
    await save(change());
    return writing;
  }catch(error){
    if(!writing)throw error;
    // A trap or transport timeout can follow a completed write. Never guess
    // ownership of an unconfirmed entry or overwrite a concurrent operator edit.
    try{await restoreLan(talk,change(),guard)}catch{stop('REVIEW')}
    stop('RESTORED');
  }
}
