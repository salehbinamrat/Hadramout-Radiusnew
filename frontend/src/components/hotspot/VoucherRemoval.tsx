'use client';
import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export type RemovalTarget = {
  scope: 'selected'|'expired'|'filtered'|'batch';
  ids?: string[];
  mode?: 'RETIRE_ONLY'|'AUTO';
  filters: Record<string,string|undefined>;
};
export type RemovalResult = {
  target: number; hard:number; retired:number; active:number; blocked:number;
  token?:string; remaining?:number; pending?:number;
  routers:string[]; networks:string[]; profiles:string[]; batches:string[]; global:boolean;
};
const labels = {selected:'التحديد الحالي',expired:'المنتهية في جميع الصفحات',filtered:'النتائج المطابقة في جميع الصفحات',batch:'الدفعة كاملة'};
const fields: Record<string,string> = {createdOn:'تاريخ الإنشاء بتوقيت عدن',search:'البحث',status:'الحالة',agentId:'الموزع',routerId:'الراوتر',networkId:'الشبكة',profileId:'الباقة',batchCode:'الدفعة'};

export function VoucherRemoval({target,request,close,refresh,disabled=false}:{
  target:RemovalTarget; request:(data:object, signal:AbortSignal)=>Promise<RemovalResult>;
  close:()=>void; refresh:()=>void; disabled?:boolean;
}) {
  const [retain,setRetain] = useState(target.mode==='RETIRE_ONLY');
  const mode=retain?'RETIRE_ONLY':'AUTO';
  const [result,setResult] = useState<RemovalResult>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [expired,setExpired] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const send = useRef(request);
  const done = result?.remaining === 0;
  useEffect(()=>{
    const ctrl = new AbortController();
    controller.current=ctrl;
    locked.current=false;
    setExpired(false);
    setError('');
    setResult(undefined);
    const timer=setTimeout(()=>setExpired(true),300000);
    send.current({...target,mode,action:'preview'},ctrl.signal).then(preview=>{
      if(!ctrl.signal.aborted)setResult(preview);
    }).catch(e=>{if(!ctrl.signal.aborted)setError(e.message || 'تعذرت المعاينة')});
    return ()=>{ctrl.abort();clearTimeout(timer)};
  },[target,mode]);
  async function confirm(){
    const signal=controller.current?.signal;
    if (!signal || signal.aborted || locked.current || disabled || expired || !result?.token || result.blocked) return;
    locked.current=true;
    setBusy(true);
    try {
      const payload={...target,mode,token:result.token};
      const applied=await request({...payload,action:'confirm'},signal).catch(async error=>{
        if(signal.aborted) throw error;
        const receipt=await request({...payload,action:'result'},signal).catch(()=>null);
        if(!receipt) throw error;
        return {...result,...receipt,token:undefined};
      });
      if (signal.aborted) return;
      if(!applied.target || applied.target !== result.target || applied.hard+applied.retired!==applied.target || applied.remaining!==0)
        throw Error('تعذر التحقق من النتيجة. حدّث القائمة قبل إعادة المحاولة.');
      setResult(applied);
      refresh();
    }catch(e){
      if(!signal.aborted)setError(e instanceof Error?e.message:'تعذر تأكيد الإزالة. راجع المخزون.');
    }finally{if(!signal.aborted)setBusy(false)}
  }
  return <Dialog open onOpenChange={open=>{if(!open&&!busy)close()}}>
    <DialogContent dir="rtl" className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{done?'نتيجة الإزالة':'معاينة إزالة الكروت'}</DialogTitle>
        <DialogDescription>{labels[target.scope]} · {done?'تم تحديث المخزون':'تسري المعاينة لخمس دقائق ولمرة واحدة'}</DialogDescription>
      </DialogHeader>
      {!done && target.mode===undefined && <label className="flex items-center gap-2">
        <input type="checkbox" checked={retain} disabled={busy} onChange={e=>{setResult(undefined);setRetain(e.target.checked)}} />
        إزالة مع حفظ جميع السجلات دون حذف نهائي
      </label>}
      {!result && !error && <p role="status">جارٍ التحقق من السجلات والصلاحيات…</p>}
      {result && <>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-muted/60 p-3 text-sm">
          {Object.entries({'الشبكات':result.networks.join('، ') || 'دون شبكة مسندة','الراوترات':[...result.routers,...(result.global?['دون راوتر أساسي']:[])].join('، '),
            'الباقة':result.profiles.join('، '),'الدفعة':result.batches.join('، ') || 'دون دفعة'}).map(([k,v])=>
              <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="max-h-20 overflow-auto break-all">{v}</dd></div>)}
        </dl>
        <div className="flex flex-wrap gap-1">{Object.entries(target.filters).map(([k,v])=>v && <span key={k} className="rounded-md border p-1 text-xs break-all">{fields[k]} · <bdi>{v}</bdi></span>)}</div>
        <div className="grid grid-cols-3 divide-x rounded-xl border py-3 text-center text-xs">
          {[['المستهدف',result.target],['حذف نهائي',result.hard],['مع حفظ السجل',result.retired]].map(([k,v])=>
            <div key={k}><strong className="block text-xl tabular-nums">{v}</strong>{k}</div>)}
        </div>
        <p className="text-sm">{done?'الفصل قيد التحقق':'قد تحتاج إلى فصل'} · {result.pending ?? result.active} من إجمالي {result.target}</p>
        {done ? <p role="status" className="flex gap-2"><ShieldCheck/>المتبقي من المجموعة في المخزون {result.remaining}</p> :
          <>
            {!!result.blocked && <p role="alert">هناك {result.blocked} كرت قيد المعالجة. لن تُزال أي كروت حتى تنتهي العملية.</p>}
            {!!result.hard && <p className="flex gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"><TriangleAlert className="size-5 shrink-0"/>لا يمكن استرجاع الكروت المحذوفة نهائيًا.</p>}
            <p className="text-sm text-muted-foreground">يُمنع استخدام الكروت المسحوبة. تبقى المبيعات والمحاسبة محفوظة دون رد تلقائي للأموال.</p>
          </>}
      </>}
      {(error || (expired&&!done)) && <p role="alert" className="text-destructive">{error || 'انتهت صلاحية المعاينة. أعد فتحها.'}</p>}
      <DialogFooter className="flex-wrap gap-2">
        <Button disabled={busy} variant="outline" onClick={close}>{done?'إغلاق':'تراجع'}</Button>
        {result?.token && !error && !done && <Button disabled={disabled||busy||expired} variant="destructive" onClick={confirm}>
          {busy?'جارٍ التنفيذ…':'تأكيد إزالة '+result.target+' كرت'}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
