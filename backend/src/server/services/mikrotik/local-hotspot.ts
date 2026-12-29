// RouterOS API words only. Never accept raw RouterOS commands or names from the browser.
import {isDeepStrictEqual} from 'node:util';
type Row=Record<string,string>;
export type Talk=(path:string, args:string[])=>Promise<Row[]>;
export type LanBinding={
  routerId:string; host:string; server:string; source:string;
  revision:number; stamp:string; service?:'ppp'|'both';
};
type Profile={id:string;name:string;servers:string[];radius:boolean;accounting:boolean;interval:string};
type Ppp={radius:boolean;accounting:boolean;interval:string};
export type LanState={binding:LanBinding;identity:string;entry:string|null;entryOptions?:string;profiles:Profile[];ppp?:Ppp};
const services=(b:LanBinding)=>b.service==='both'?['hotspot','ppp']:[b.service??'hotspot'];
export type LanChange={before:LanState;after:LanState;selected:string[]};
type Guard=()=>Promise<void>;
type Checkpoint=(change:LanChange)=>Promise<void>;
export class LanIssue extends Error {}
function stop(reason:string):never { throw new LanIssue(reason); }
const idPattern=/^\*[A-Fa-f0-9]{1,16}$/;
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const same=isDeepStrictEqual;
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

async function destination(talk:Talk,b:LanBinding,added=false) {
  const rows=await read(talk,'/radius','.id,comment,address,service,src-address,authentication-port,accounting-port,called-id,domain,disabled,timeout,protocol,accounting-backup,realm,require-message-auth');
  const wanted=services(b);
  let entry:string|null=null;
  let entryOptions:string|undefined;
  for(const row of rows){
    const ours=row.comment===marker(b);
    const actual=row.service?.split(',').map(s=>s.trim()).sort(compare);
    if(!ours && row.address!==b.server && actual?.length && actual[0] &&
        !wanted.some(service=>actual.includes(service)))continue;
    // Preserve operator-owned entries, selectors and failover order.
    if(!ours && row.address==='127.0.0.1')stop('LOCAL_SERVER');
    if(!ours || entry || !idPattern.test(row['.id']) || row.address!==b.server ||
      row['src-address']!==b.source || !same(actual,wanted) || row['called-id'] || row.domain ||
      row['authentication-port']!=='1812'||row['accounting-port']!=='1813'||flag(row.disabled))
      stop('CONFLICT');
    entry=row['.id'];
    // Only capture named non-secret settings. Include operator edits even when
    // RouterOS keeps the same internal id and ownership comment.
    const timeout=['00:00:03','3000ms','3s'].includes(row.timeout)?'3s':row.timeout;
    if(added&&(timeout!=='3s'||row.realm))stop('VERIFY');
    if((row.protocol&&row.protocol!=='udp')||(row['accounting-backup']&&flag(row['accounting-backup'])))
      stop('CONFLICT');
    if((timeout&&timeout!=='3s')||row.realm||row['require-message-auth'])
      entryOptions=JSON.stringify([timeout,row.realm,row['require-message-auth']]);
  }
  return {entry,...(entryOptions&&{entryOptions})};
}

function intervalOf(value:string) {
  const raw=label(value);
  if(!/^(?:received|[0-9wdhms:.]+)$/.test(raw))stop('READ');
  if(['00:05:00','5m0s','300s'].includes(raw))return '5m';
  return raw==='00:00:00'?'0s':raw;
}

async function readPpp(talk:Talk):Promise<Ppp> {
  const rows=await read(talk,'/ppp/aaa','use-radius,accounting,interim-update');
  if(rows.length!==1)stop('PPP_READ');
  const [row]=rows;
  const interval=intervalOf(row['interim-update']);
  if(interval==='received')stop('PPP_READ');
  return {radius:flag(row['use-radius']),accounting:flag(row.accounting),interval};
}
function setPpp(talk:Talk,p:Ppp){
  return talk('/ppp/aaa/set',['=use-radius='+(p.radius?'yes':'no'),
    '=accounting='+(p.accounting?'yes':'no'),'=interim-update='+p.interval]);
}

export async function inspectLan(talk:Talk,binding:LanBinding):Promise<LanState>{
  const identities=await read(talk,'/system/identity','name');
  if(identities.length!==1)stop('READ');
  const identity=label(identities[0].name);
  const ips=await read(talk,'/ip/address','address,disabled,invalid');
  if(ips.filter(r=>r.address?.split('/')[0]===binding.source&&!flag(r.disabled)&&
    (r.invalid===undefined||!flag(r.invalid))).length!==1)stop('SOURCE');
  const base={binding,identity,...await destination(talk,binding)};
  const ppp=binding.service?await readPpp(talk):undefined;
  if(binding.service==='ppp')return {...base,profiles:[],ppp};
  const servers=await read(talk,'/ip/hotspot','name,profile');
  const rows=await read(talk,'/ip/hotspot/profile','.id,name,use-radius,radius-accounting,radius-interim-update');
  if(new Set(servers.map(s=>s.name)).size!==servers.length||
    new Set(rows.map(r=>r.name)).size!==rows.length||new Set(rows.map(r=>r['.id'])).size!==rows.length||
    servers.some(s=>!s.name||!rows.some(r=>r.name===s.profile)))stop('READ');
  const profiles=rows.map(r=>{
    const id=r['.id'],name=label(r.name),interval=intervalOf(r['radius-interim-update']);
    if(!idPattern.test(id))stop('READ');
    return {id,name,servers:servers.filter(s=>s.profile===name).map(s=>label(s.name)).sort(compare),
      radius:flag(r['use-radius']),accounting:flag(r['radius-accounting']),interval};
  }).sort((a,b)=>compare(a.id,b.id));
  if(!profiles.some(p=>p.servers.length))stop('EMPTY');
  return {...base,profiles,...(ppp&&{ppp})};
}

export function choices(state:LanState){
  return state.profiles.filter(p=>p.servers.length).map(({id,name,servers,radius,accounting})=>
    ({id,name,servers,radius,accounting}));
}
function planned(before:LanState,selected:string[]) {
  if((before.binding.service==='ppp'?selected.length!==0:!selected.length)||selected.length>32||new Set(selected).size!==selected.length||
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

// RouterOS offers no cross-command transaction. Recheck the live inventory
// after waiting for the database, then verify the lease and permission again.
async function beforeWrite(talk:Talk,current:LanState,guard:Guard){
  await guard();
  await assertCurrent(talk,current);
  await guard();
}

// A review never writes to RouterOS. A matching initial state needs no undo.
// Never infer ownership from a comment or from a command that timed out.
export async function reviewLan(talk:Talk,{before,after}:LanChange){
  const actual=await inspectLan(talk,before.binding);
  if(same(actual,before))return 'LAN_RESTORED';
  if(same(actual,after))return 'LAN_RECOVERABLE';
  return stop('REVIEW');
}

// Restore only after proving the current state still matches this operation.
// Reverse profile writes before deleting a destination owned by this operation.
export async function restoreLan(talk:Talk,change:LanChange,guard:Guard,checkpoint:Checkpoint) {
  const {before,after,selected}=change;
  let current=after;
  const verified=async()=>{
    await assertCurrent(talk,current);
    await checkpoint({...change,after:current});
  };
  if(before.ppp&&!same(before.ppp,current.ppp)){
    await beforeWrite(talk,current,guard);
    await setPpp(talk,before.ppp);
    current={...current,ppp:before.ppp};
    await verified();
  }
  for(const id of [...selected].reverse()){
    const old=before.profiles.find(p=>p.id===id);
    if(!old||same(old,current.profiles.find(p=>p.id===id)))continue;
    await beforeWrite(talk,current,guard);
    await setProfile(talk,old);
    current={...current,profiles:current.profiles.map(p=>p.id===id?old:p)};
    await verified();
  }
  if(!before.entry&&current.entry){
    await beforeWrite(talk,current,guard);
    await talk('/radius/remove',['=.id='+current.entry]);
  }
  await assertCurrent(talk,before);
  await guard();
}

export async function applyLan(talk:Talk,before:LanState,selected:string[],key:()=>string,guard:Guard,
  save:Checkpoint,checkpoint:Checkpoint){
  const profiles=planned(before,selected);
  let current=before;
  const change=()=>({before,after:current,selected});
  const verified=async()=>{
    await assertCurrent(talk,current);
    await checkpoint(change());
  };
  let writing=false;
  try{
    if(!before.entry){
      const b=before.binding;
      const secret=key();
      if(!/^[A-Za-z0-9_!@%+=.-]{16,96}$/.test(secret))stop('SECRET');
      await beforeWrite(talk,current,guard);
      writing=true;
      await talk('/radius/add',['=address='+b.server,'=src-address='+b.source,'=service='+services(b).join(','),
        '=authentication-port=1812','=accounting-port=1813','=timeout=3s','=secret='+secret,'=comment='+marker(b)]);
      const added=await destination(talk,b,true);
      if(!added.entry)stop('VERIFY');
      current={...current,...added};
      await verified();
    }
    for(const id of selected){
      const next=profiles.find(p=>p.id===id)!;
      if(same(next,current.profiles.find(p=>p.id===id)))continue;
      await beforeWrite(talk,current,guard);
      writing=true;
      await setProfile(talk,next);
      current={...current,profiles:current.profiles.map(p=>p.id===id?next:p)};
      await verified();
    }
    const target:Ppp={radius:true,accounting:true,interval:'5m'};
    if(before.ppp&&!same(before.ppp,target)){
      await beforeWrite(talk,current,guard);
      writing=true;
      await setPpp(talk,target);
      current={...current,ppp:target};
      await verified();
    }
    await assertCurrent(talk,current);
    await guard();
    await save(change());
    return writing;
  }catch(error){
    if(!writing)throw error;
    // A trap or transport timeout can follow a completed write. Never guess
    // ownership of an unconfirmed entry or overwrite a concurrent operator edit.
    try{await restoreLan(talk,change(),guard,checkpoint)}catch{stop('REVIEW')}
    stop('RESTORED');
  }
}
