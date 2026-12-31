'use client';
import {useState} from 'react';
import type { ScopeIntent } from '@/lib/voucher-issuance';

export type Destination={id:string;name:string;networkId:string|null;network:string|null;ownerId:string|null;owner:string|null;linked:boolean};
export type Selection=ScopeIntent & {quantities?:Record<string,number>};
export function UsagePicker({routers,value,onChange,system}:{routers:Destination[];value:Selection;
  onChange:(next:Selection)=>void;system:boolean}) {
  const [search,setSearch]=useState('');
  const {kind,ids,ownerId,quantities}=value;
  const owners=new Map(routers.filter(r=>r.ownerId).map(r=>[r.ownerId!,r.owner!]));
  const visible=routers.filter(r=>(!ownerId||ownerId===r.ownerId)&&(kind==='routers'||!!r.networkId));
  const options=kind==='networks' ? [...new Map(visible.map(r=>[r.networkId!,{id:r.networkId!,label:r.network!,
    pending:visible.some(v=>v.networkId===r.networkId&&!v.linked)}])).values()]:
    visible.map(r=>({id:r.id,label:[r.network,r.name].filter(Boolean).join(' · '),pending:!r.linked}));
  const field='w-full rounded-md border bg-card p-2 text-sm';
  return <fieldset className="space-y-2 min-w-0">
    <legend className="font-semibold mb-2">أين يعمل الكرت؟</legend>
    <select aria-label="نوع النطاق" className={field} value={kind} onChange={e=>onChange({kind:e.target.value as Selection['kind'],ids:[]})}>
      <option value="routers">راوتر واحد أو راوترات محددة</option>
      {!!owners.size&&<option value="networks">شبكة واحدة أو شبكات كاملة</option>}
      {!!owners.size&&<option value="owner">جميع الشبكات المصرح لي بها للمالك</option>}
      {system&&<option value="system">جميع شبكات النظام الحالية والمستقبلية</option>}
    </select>
    {kind==='system'?<p className="text-sm">يشمل هذا الخيار جميع الملاك وشبكات RADIUS التي ستضاف لاحقًا.</p>:<>
      {!!owners.size&&<select className={field} aria-label="المالك" value={ownerId||''}
        onChange={e=>onChange({kind,ids:[],ownerId:e.target.value||undefined})}>
        <option value="">اختر المالك</option>
        {[...owners].map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select>}
      {kind!=='owner'&&<>
        <input className={field} placeholder="بحث بالاسم" aria-label="بحث بالاسم" value={search} onChange={e=>setSearch(e.target.value)}/>
        <div className="max-h-48 overflow-y-auto divide-y">
          {options.filter(r=>r.label.toLowerCase().includes(search.trim().toLowerCase())).map(r=>
          <label key={r.id} className="flex items-center gap-2 min-h-10 text-sm">
            <input type="checkbox" checked={ids.includes(r.id)} onChange={e=>{
              const next=e.target.checked?[...ids,r.id]:ids.filter(id=>id!==r.id);
              onChange({kind,ownerId,ids:next,quantities:next.length>1?quantities:undefined});
            }}/>{r.label} {r.pending?'· بانتظار الربط':''}
          </label>)}
        </div>
        {!!ids.length&&<button type="button" className="text-xs underline" onClick={()=>onChange({kind,ownerId,ids:[]})}>إلغاء التحديد ({ids.length})</button>}
        {ids.length>1&&<>
          <label className="block text-sm"><input type="checkbox" checked={!!quantities}
            onChange={e=>onChange({...value,quantities:e.target.checked?{}:undefined})}/> دفعات مستقلة للمخزون عوضًا عن كروت مشتركة</label>
          {quantities&&<div className="grid gap-2">{ids.map(id=><label key={id}>{options.find(o=>o.id===id)?.label}
            <input className={field} type="number" min={1} max={25000} required value={quantities[id]??''}
              onChange={e=>onChange({...value,quantities:{...quantities,[id]:Number(e.target.value)}})}/></label>)}
            الإجمالي {ids.reduce((a,b)=>a+(quantities[b]||0),0)} كرت</div>}
        </>}
      </>}
    </>}
  </fieldset>;
}

export type NetworkOwner={id:string;name:string;username:string};
export function RegisterNetwork({owners,routers,assign}:{owners:NetworkOwner[];routers:Destination[];
  assign:(id:string,name:string,ids:string[])=>Promise<void>}) {
  const [owner,setOwner]=useState('');
  const [name,setName]=useState('');
  const [ids,setIds]=useState<string[]>([]);
  const [saving,setSaving]=useState(false);
  const options=routers.filter(r=>!r.networkId);
  if(!options.length)return null;
  const field='block w-full border rounded-md bg-card p-2 my-2';
  return <details className="my-3 text-sm">
    <summary className="cursor-pointer">تسجيل شبكة لراوترات بلا مالك معتمد</summary>
    <fieldset disabled={saving}>
      <select className={field} aria-label="مالك الشبكة" value={owner} onChange={e=>setOwner(e.target.value)}>
        <option value="">اختر مالك الشبكة</option>
        {owners.map(o=><option key={o.id} value={o.id}>{o.name} ({o.username})</option>)}
      </select>
      <input className={field} maxLength={100} aria-label="اسم الشبكة" placeholder="اسم الشبكة"
        value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/>
      <div className="max-h-44 overflow-auto">{options.map(r=><label key={r.id} className="flex items-center min-h-10 gap-2">
        <input type="checkbox" checked={ids.includes(r.id)} onChange={e=>setIds(e.target.checked?[...ids,r.id]:ids.filter(id=>id!==r.id))}/>
        {r.name}
      </label>)}</div>
      <button className={field} type="button" disabled={!ids.length||!owner||!name.trim()} onClick={async()=>{
        setSaving(true);
        try{await assign(owner,name.trim(),ids)}finally{setSaving(false)}
      }}>مراجعة تسجيل الشبكة</button>
      <p>التسجيل لا ينقل الملكية ولا يمنح صلاحيات إدارة أو طباعة. تحتاج الكروت المثبتة بلا مالك إلى مراجعة قبل التسجيل.</p>
    </fieldset>
  </details>;
}
