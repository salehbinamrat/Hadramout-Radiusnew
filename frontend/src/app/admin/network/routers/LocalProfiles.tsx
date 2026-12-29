'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {apiAdmin} from '@/lib/api';
import {CheckCircle2,RefreshCw,ShieldCheck} from 'lucide-react';

type Profile={id:string;name:string;servers:string[];radius:boolean;accounting:boolean};
type Preview={operation:string;identity:string;server:string;source:string;existing:boolean;profiles:Profile[]};
type Result={operation?:string;state:string;message:string;ingress?:string};
type Props={id:string;start?:boolean;previous?:string;refresh?:()=>void;lock?:(busy:boolean)=>void};
const button='inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 py-2 font-semibold disabled:opacity-50';
const primary=button+' bg-primary text-primary-foreground';

export function LocalProfiles({id,start=false,previous,refresh,lock}:Props){
  const [preview,setPreview]=useState<Preview>();
  const [selection,select]=useState<string[]>([]);
  const [waiting,setWaiting]=useState(false);
  const [error,setError]=useState('');
  const [result,setResult]=useState<Result>();
  const [restore,confirmRestore]=useState(false);
  const [externalApproved,confirmExternal]=useState(false);
  const [undo,setUndo]=useState(previous);
  const pending=useRef(false);
  const started=useRef(false);
  const path='/api/network/routers/'+encodeURIComponent(id)+'/local-profiles';
  const run=useCallback(async(action:'preview'|'apply'|'rollback')=>{
    if(pending.current)return;
    pending.current=true;lock?.(true);setWaiting(true);setError('');confirmRestore(false);
    try{
      if(action==='preview'){
        setPreview(undefined);setResult(undefined);select([]);
        const next=await apiAdmin<Preview>(path,{method:'POST',body:JSON.stringify({action})});
        setPreview(next);
        return;
      }
      const body=action==='apply'?{action,approved:true,operation:preview?.operation,selected:selection,
        externalConfirmed:result?.state==='EXTERNAL'&&externalApproved||undefined}:{action,approved:true,operation:undo};
      const response=await apiAdmin<Result>(path,{method:'POST',body:JSON.stringify(body)});
      setResult(response);
      if(response.state!=='EXTERNAL'){
        setPreview(undefined);select([]);
        if(response.state==='LAN_APPLIED')setUndo(response.operation);
        if(response.state==='LAN_RESTORED')setUndo(undefined);
        refresh?.();
      }
    }catch(err){
      setPreview(undefined);setResult(undefined);
      setError(err instanceof Error?err.message:'تعذّر التحقق. أعد قراءة الإعدادات قبل المحاولة.');
    }finally{pending.current=false;lock?.(false);setWaiting(false);confirmExternal(false)}
  },[externalApproved,lock,path,preview,refresh,result,selection,undo]);
  useEffect(()=>{
    if(start&&!started.current){started.current=true;void run('preview')}
  },[start,run]); // Component is keyed by router. Never repeat writes on mount.
  const selected=preview?.profiles.filter(p=>selection.includes(p.id))??[];
  const missing=preview&&!preview.existing&&preview.profiles.some(p=>p.radius&&!selection.includes(p.id));
  const external=result?.state==='EXTERNAL';
  return <fieldset dir="rtl" disabled={waiting} className="min-w-0 space-y-4 rounded-2xl border bg-card p-4 text-start">
    <legend className="px-2 font-bold">ربط بروفايلات Hotspot</legend>
    {!preview&&!waiting&&!result&&<p className="text-sm text-muted-foreground">سنقرأ البروفايلات عبر API-SSL على 8729 بشهادة موثوقة. لا تتغير إعدادات الراوتر عند القراءة.</p>}
    {error&&<p role="alert" className="rounded-xl border border-amber-500/50 p-3">{error}</p>}
    {preview&&<>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2"><ShieldCheck size={19}/><bdi className="break-all font-bold">{preview.identity}</bdi></span>
        <span className="text-sm">المصدر <bdi>{preview.source}</bdi> · الخادم <bdi>{preview.server}</bdi></span>
      </div>
      <div><h3 className="font-bold">اختر بروفايلات الكروت</h3>
        <p className="text-sm text-muted-foreground">تشمل كل بطاقة جميع خوادم Hotspot المرتبطة بالبروفايل نفسه.</p></div>
      <div className="grid max-h-96 gap-2 overflow-y-auto sm:grid-cols-2">
        {preview.profiles.map(p=>{
          const checked=selection.includes(p.id);
          return <label key={p.id} className={'flex min-w-0 cursor-pointer gap-3 rounded-xl border p-3 '+(checked?'border-primary bg-primary/5':'')}>
            <input className="mt-1 h-5 w-5 shrink-0" type="checkbox" checked={checked}
              disabled={!checked&&selection.length>=32} onChange={()=>{
                select(checked?selection.filter(x=>x!==p.id):[...selection,p.id]);setResult(undefined);
              }}/>
            <span className="min-w-0 space-y-1 break-words">
              <bdi className="block font-semibold">{p.name}</bdi>
              <span className="block text-sm">{p.servers.length>1?'مشترك بين '+p.servers.length+' خوادم':'الخادم'} · <bdi>{p.servers.join('، ')}</bdi></span>
              <span className="block text-xs text-muted-foreground">الراديوس {p.radius?'مفعّل':'متوقف'} · المحاسبة {p.accounting?'مفعّلة':'متوقفة'}</span>
            </span>
          </label>;
        })}
      </div>
      <div className="space-y-2 rounded-xl bg-muted p-3 text-sm">
        <p className="font-bold">{selected.length} بروفايل · {selected.reduce((n,p)=>n+p.servers.length,0)} خوادم</p>
        <p>{preview.existing?'سنحتفظ بوجهة الراديوس الحالية.':'سنضيف وجهة Hotspot واحدة.'} سنزامن العملاء ونفعّل الراديوس والمحاسبة كل ٥ دقائق على اختيارك فقط. تبقى إعدادات PPPoE والإنترنت دون تغيير.</p>
        {missing&&<p role="alert">راجع البروفايلات المفعّل فيها الراديوس. إضافة أول وجهة ستشملها أيضًا، فحدّدها صراحةً للمتابعة.</p>}
      </div>
    </>}
    {result&&<div role="status" className="rounded-xl border p-3">
      {result.ingress==='verified'&&<p className="mb-2 flex items-center gap-2 font-semibold"><CheckCircle2 size={17}/>تأكّدت قاعدة الجدار للمصدر المحدد</p>}
      <p>{result.message}</p>
      {external&&<label className="mt-3 flex gap-2"><input type="checkbox" checked={externalApproved}
        onChange={e=>confirmExternal(e.target.checked)}/>تحققت من السماح لهذا المصدر على الجدار الخارجي</label>}
      {['LAN_APPLIED','LAN_KEPT'].includes(result.state)&&<a className="mt-2 inline-block font-bold underline" href={'/admin/network/routers/'+encodeURIComponent(id)+'?tab=radius'}>فحص دخول الكرت والمحاسبة</a>}
    </div>}
    {waiting&&<p role="status">جارٍ التحقق من الإعدادات…</p>}
    <div className="flex flex-wrap gap-2">
      {preview&&<button type="button" className={primary} disabled={!selection.length||missing||(external&&!externalApproved)}
        onClick={()=>run('apply')}>تفعيل البروفايلات المحددة</button>}
      <button type="button" className={button} onClick={()=>run('preview')}><RefreshCw size={16}/> {preview?'تحديث القائمة':'قراءة البروفايلات'}</button>
      {undo&&!preview&&!restore&&<button type="button" className={button} onClick={()=>confirmRestore(true)}>استعادة إعدادات الربط</button>}
    </div>
    {restore&&<div className="space-y-2">
      <p>ستعود البروفايلات لحالتها السابقة وتُزال الوجهة التي أضافتها العملية فقط. قد يتوقف دخول كروت جديدة. الاستعادة متاحة خلال ٢٤ ساعة إذا لم تتغير الإعدادات.</p>
      <button type="button" className={button} onClick={()=>run('rollback')}>تأكيد الاستعادة</button>
      <button type="button" className={button} onClick={()=>confirmRestore(false)}>إلغاء</button>
    </div>}
  </fieldset>
}
