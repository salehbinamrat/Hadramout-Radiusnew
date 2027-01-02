'use client';

import {useEffect, useRef, useState} from 'react';
import {requestId} from '@/lib/request-id';
import {readVoucherFile} from '@/lib/voucher-print-preview';

type Edition = {
  points?: {routerId:string;name:string;capacity:number}[];
  profileId: string; revision: number; title: string; edition: number; mode?: string;
  price: number; capacity?: number; template?: string; targets: string[];
};
type Site = {id:string; network:string; name:string; linked:boolean};
type Scope = {ownerId:string; digest:string; label:string; primaryRouter:string; extra:string[]};
type Receipt = {batchCode:string; count:number; issued:number; totalQuantity:number};
const post = (path:string,body:unknown) => fetch('/api/hotspot/voucher/'+path, {
  method:'POST', cache:'no-store', credentials:'include',
  headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
});
async function json<T>(path:string, body:unknown):Promise<T> {
  const response=await post(path,body);
  if(!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) throw new Error();
  return response.json();
}

// Only mounted inside the selected organization in the root owner's console.
// The generic profile picker never enumerates private editions.
export function AdminEditionIssue({org,plan,sites}:{org:string;plan:Edition;sites:Site[]}) {
  const [ids,select]=useState(plan.targets);
  const [selectedPoint,pickPoint]=useState('');
  const points=plan.points?.filter(p=>ids.includes(p.routerId))??[];
  const point=points.find(p=>p.routerId===selectedPoint);
  const capacity=point?.capacity??plan.capacity;
  const [count,change]=useState('1');
  const [stockOnly,stock]=useState(false);
  const [busy,lock]=useState(false);
  const [error,say]=useState('');
  const [receipt,save]=useState<Receipt>();
  const [link,show]=useState('');
  const request=useRef(''), working=useRef(false), alive=useRef(true);
  const quantity=Number(count);
  const selected=sites.filter(s=>ids.includes(s.id)&&plan.targets.includes(s.id)&&s.linked);
  const pending=ids.length-selected.length;
  const excluded=plan.targets.length-ids.length;
  const valid=Number.isInteger(quantity)&&quantity>0&&quantity<=2000&&ids.length>0&&!pending;
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[]);
  useEffect(()=>()=>{if(link) URL.revokeObjectURL(link)},[link]);
  async function run(){
    if(!valid||working.current||(!stockOnly&&!capacity))return;
    if(!receipt&&!request.current&&!window.confirm(
      'تأكيد إصدار '+quantity+' كرت من '+plan.title+' بقيمة '+quantity*plan.price+' ر.ي؟\n'+
      selected.map(s=>s.network+' · '+s.name).join('، ')+
      (excluded?'\nاستبعاد '+excluded+' من وجهات الباقة لهذه الدفعة فقط.':''),
    )) return;
    working.current=true;lock(true);say('');
    let tab:Window|null=null;
    let result=receipt;
    try{
      if(!stockOnly)try{tab=window.open('','_blank');if(tab)tab.opener=null}catch{tab=null}
      if(!result){
        const scopeIntent={kind:'routers',ids,ownerId:org};
        const q=await json<Scope>('scope',scopeIntent);
        if(q.ownerId!==org||!q.primaryRouter||!q.digest||!alive.current)throw new Error();
        request.current ||= requestId();
        const reply=await json<Receipt>('issue/part',{
          scopeIntent,scopeDigest:q.digest,routerId:q.primaryRouter,extraRouterIds:q.extra,
          pointId:point?.routerId,issueKey:request.current,editionRevision:plan.revision,profileId:plan.profileId,
          quantity,totalQuantity:quantity,part:1,voucherType:plan.mode,codeLength:12,
        });
        if(reply.count!==quantity||reply.issued!==quantity||reply.totalQuantity!==quantity||
          !/^BATCH-[a-f0-9]{24}$/.test(reply.batchCode)||!alive.current)throw new Error();
        result=reply;save(result);
      }
      if(stockOnly)return;
      const file=await readVoucherFile(await post('issue/pdf',{
        profileId:plan.profileId,batchCode:result.batchCode,totalQuantity:quantity,reprint:!!receipt,
      }),'pdf');
      if(!alive.current)throw new Error();
      const url=URL.createObjectURL(file);show(url);
      if(tab&&!tab.closed)tab.location.replace(url);
    }catch{
      tab?.close();
      say(result?'حُفظت الدفعة وتعذّر فتح الملف. أعد تجهيز نفس الدفعة.':
        'لم يتأكد الإصدار. راجع النطاق والصلاحيات. عند انقطاع الاتصال أعد المحاولة هنا بنفس المرجع.');
    }finally{working.current=false;lock(false)}
  }
  return <details className="rounded-lg border p-2">
    <summary>إصدار كروت هذا الإصدار</summary>
    <fieldset disabled={busy||!!request.current} className="grid gap-2 py-2">
      {!!pending&&<div role="alert">
        {pending} من الوجهات المحددة غير متاحة. راجع النطاق قبل الإصدار.
        <button type="button" onClick={()=>select(ids.filter(id=>selected.some(s=>s.id===id)))}>
          استبعاد الوجهات غير المتاحة من هذه الدفعة
        </button>
      </div>}
      {sites.filter(s=>plan.targets.includes(s.id)).map(s=><label key={s.id}>
        <input type="checkbox" checked={ids.includes(s.id)} disabled={!s.linked&&!ids.includes(s.id)}
          onChange={e=>select(e.target.checked?[...ids,s.id]:ids.filter(id=>id!==s.id))}/>
        {s.network} · {s.name}{!s.linked&&' · غير مرتبطة'}</label>)}
      {points.length>0&&<label>تصميم نقطة البيع
        <select value={point?.routerId??''} onChange={e=>pickPoint(e.target.value)}>
          <option value="">قالب الإصدار</option>
          {points.map(p=><option key={p.routerId} value={p.routerId}>
            {sites.find(s=>s.id===p.routerId)?.name} · {p.name}
          </option>)}
        </select>
      </label>}
      <label>الكمية حتى 2000 <input inputMode="numeric" value={count}
        onChange={e=>change(e.target.value.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-1632)))}/></label>
      <label><input type="checkbox" checked={stockOnly} onChange={e=>stock(e.target.checked)}/> إصدار مخزون فقط</label>
    </fieldset>
    <p>{point?.name||plan.template||'لا يوجد تصميم مثبت'} · {plan.mode} · {valid?quantity*plan.price+' ر.ي':'راجع الكمية والوجهات'}</p>
    {!stockOnly&&<p>{valid&&capacity?capacity+' في الورقة · '+Math.ceil(quantity/capacity)+' صفحة':'يلزم تصميم صالح وكمية صحيحة للطباعة'}</p>}
    {receipt&&<p>حُفظ {receipt.issued} كرت · <bdi>{receipt.batchCode}</bdi></p>}
    {(!receipt||!stockOnly)&&<button type="button" disabled={busy||!valid||(!stockOnly&&!capacity)} onClick={run}>
      {busy?'جارٍ التحقق…':receipt?'إعادة تجهيز PDF لنفس الدفعة':request.current?'إعادة المحاولة بنفس المرجع':stockOnly?'إنشاء المخزون فقط':'إنشاء الكروت وفتح PDF'}
    </button>}
    {error&&<p role="alert">{error}</p>}
    {link&&<p><a href={link} target="_blank" rel="noopener">فتح الملف</a> · <a href={link} download={receipt?.batchCode+'.pdf'}>تنزيل PDF</a></p>}
  </details>;
}
