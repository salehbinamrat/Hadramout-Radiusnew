'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {apiAdmin} from '@/lib/api';
import {CheckCircle2,RefreshCw,ShieldCheck} from 'lucide-react';

type Profile={id:string;name:string;servers:string[];radius:boolean;accounting:boolean};
type Preview={version?:string;disconnect?:{expected:number;port:number;enabled:boolean};
  ppp?:{radius:boolean;accounting:boolean;interval:string};operation:string;identity:string;server:string;source:string;existing:boolean;profiles:Profile[]};
type Result={operation?:string;state:string;message:string;ingress?:string};
type Props={id:string;start?:boolean;previous?:string;reviewId?:string;partial?:boolean;refresh?:()=>void;lock?:(busy:boolean)=>void};
const button='inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 py-2 font-semibold disabled:opacity-50';
const primary=button+' bg-primary text-primary-foreground';

export function LocalProfiles({id,start=false,previous,reviewId,partial,refresh,lock}:Props){
  const [preview,setPreview]=useState<Preview>();
  const [selection,select]=useState<string[]>([]);
  const [waiting,setWaiting]=useState(false);
  const [error,setError]=useState('');
  const [result,setResult]=useState<Result>();
  const [restoreId,confirmRestore]=useState<string>();
  const [externalApproved,confirmExternal]=useState(false);
  const [pppApproved,confirmPpp]=useState(false);
  const [latest,setLatest]=useState<string>();
  const undo=partial?previous:latest??previous;
  const restore=!!undo&&restoreId===undo;
  const needsRestore=partial||result?.state==='LAN_RECOVERABLE';
  const pending=useRef(false);
  const started=useRef(false);
  const path='/api/network/routers/'+encodeURIComponent(id)+'/local-profiles';
  const run=useCallback(async(action:'preview'|'apply'|'rollback'|'review')=>{
    if(pending.current||(action==='rollback'&&!restore))return;
    pending.current=true;lock?.(true);setWaiting(true);setError('');confirmRestore(undefined);
    try{
      if(action==='preview'){
        setPreview(undefined);setResult(undefined);select([]);confirmPpp(false);
        const next=await apiAdmin<Preview>(path,{method:'POST',body:JSON.stringify({action})});
        setPreview(next);
        return;
      }
      const body=action==='review'?{action,operation:reviewId}:action==='apply'?{action,approved:true,operation:preview?.operation,selected:selection,
        confirmPpp:preview?.ppp&&pppApproved||undefined,externalConfirmed:result?.state==='EXTERNAL'&&externalApproved||undefined}:{action,approved:true,operation:undo};
      const response=await apiAdmin<Result>(path,{method:'POST',body:JSON.stringify(body)});
      setResult(response);
      if(response.state!=='EXTERNAL'){
        setPreview(undefined);select([]);
        if(['LAN_APPLIED','LAN_RECOVERABLE'].includes(response.state))setLatest(response.operation);
        if(response.state==='LAN_RESTORED')setLatest(undefined);
        refresh?.();
      }
    }catch(err){
      if(action==='apply'||action==='rollback')refresh?.();
      setPreview(undefined);setResult(undefined);
      setError(err instanceof Error?err.message:'تعذّر التحقق. أعد قراءة الإعدادات قبل المحاولة.');
    }finally{pending.current=false;lock?.(false);setWaiting(false);confirmExternal(false)}
  },[pppApproved,externalApproved,lock,path,preview,refresh,restore,result,reviewId,selection,undo]);
  useEffect(()=>{
    if(start&&!started.current){started.current=true;void run('preview')}
  },[start,run]); // Component is keyed by router. Never repeat writes on mount.
  const selected=preview?.profiles.filter(p=>selection.includes(p.id))??[];
  const missing=preview&&!preview.existing&&preview.profiles.some(p=>p.radius&&!selection.includes(p.id));
  const external=result?.state==='EXTERNAL';
  return <fieldset dir="rtl" disabled={waiting} className="min-w-0 space-y-4 rounded-2xl border bg-card p-4 text-start">
    <legend className="px-2 font-bold">معاينة الربط التلقائي</legend>
    {reviewId&&<div className="space-y-2 rounded-xl border border-amber-500 p-3">
      <p>هناك عملية لم يتأكد اكتمالها. نقارن إعدادات الراوتر بالأصل وآخر خطوة مؤكدة دون تغييرها. إذا كانت العملية ما زالت جارية، انتظر انتهاءها.</p>
      <button type="button" className={button} onClick={()=>run('review')}>مراجعة العملية دون تعديل</button>
    </div>}
    {needsRestore&&!result&&<p>توقف الإعداد بعد تنفيذ جزء من الخطة. يمكنك استعادة الإعدادات السابقة بعد التحقق مجددًا.</p>}
    {!reviewId&&!needsRestore&&!preview&&!waiting&&!result&&<p className="text-sm text-muted-foreground">سنقرأ إعدادات الخدمة عبر API-SSL على 8729 بشهادة موثوقة. لا تتغير إعدادات الراوتر عند القراءة.</p>}
    {error&&<p role="alert" className="rounded-xl border border-amber-500/50 p-3">{error}
      {!refresh&&<a className="block font-bold underline" href={'/admin/network/routers/'+encodeURIComponent(id)+'?tab=settings'}>مراجعة العمليات من إعدادات الراوتر</a>}</p>}
    {!reviewId&&preview&&<>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2"><ShieldCheck size={19}/><bdi className="break-all font-bold">{preview.identity}</bdi></span>
        <span className="text-sm">المصدر <bdi>{preview.source}</bdi> · الخادم <bdi>{preview.server}</bdi></span>
      </div>
      <div className="rounded-xl border p-3 text-sm">
        <p>إصدار RouterOS <bdi>{preview.version||'تعذّر التحقق'}</bdi></p>
        <p>استقبال الفصل على الراوتر {preview.disconnect?
          (preview.disconnect.enabled?'مفعّل':'متوقف')+' · '+preview.disconnect.port+
          (preview.disconnect.port===preview.disconnect.expected?'':' · يختلف عن المسجل '+preview.disconnect.expected)
          :'لم نتمكن من قراءته'}. لا نغيّر هذا الإعداد.</p>
        <p>راجع تعارض أسماء الحسابات المحلية ووجود User Manager قبل التطبيق.</p>
      </div>
      {preview.profiles.length>0&&<><div><h3 className="font-bold">اختر بروفايلات الكروت</h3>
        <p className="text-sm text-muted-foreground">تشمل كل بطاقة جميع خوادم Hotspot المرتبطة بالبروفايل نفسه.</p></div>
      <div className="grid max-h-96 gap-2 overflow-y-auto sm:grid-cols-2">
        {preview.profiles.map(p=>{
          const checked=selection.includes(p.id);
          return <label key={p.id} className={'flex min-w-0 cursor-pointer gap-3 rounded-xl border p-3 '+(checked?'border-primary bg-primary/5':'')}>
            <input className="mt-1 h-5 w-5 shrink-0" type="checkbox" checked={checked}
              disabled={!checked&&selection.length>=32} onChange={()=>{
                confirmExternal(false);select(checked?selection.filter(x=>x!==p.id):[...selection,p.id]);setResult(undefined);
              }}/>
            <span className="min-w-0 space-y-1 break-words">
              <bdi className="block font-semibold">{p.name}</bdi>
              <span className="block text-sm">{p.servers.length>1?'مشترك بين '+p.servers.length+' خوادم':'الخادم'} · <bdi>{p.servers.join('، ')}</bdi></span>
              <span className="block text-xs text-muted-foreground">الراديوس {p.radius?'مفعّل':'متوقف'} · المحاسبة {p.accounting?'مفعّلة':'متوقفة'}</span>
            </span>
          </label>;
        })}
      </div>
      </>}
      {preview.ppp&&<div className="space-y-2 rounded-xl border border-amber-500 p-3 text-sm">
        <h3 className="font-bold">تغيير عام على PPP AAA</h3>
        <p>حاليًا الراديوس {preview.ppp.radius?'مفعّل':'متوقف'} والمحاسبة {preview.ppp.accounting?'مفعّلة':'متوقفة'}، والفاصل <bdi>{preview.ppp.interval}</bdi>.</p>
        <p>يشمل التفعيل كل خدمات PPP على الجهاز، ومنها PPPoE والأنفاق التي تستخدم PPP. قد يتغير دخول المستخدمين الجدد. نحافظ على الحسابات المحلية والبروفايلات ومجموعات العناوين.</p>
        <label className="flex gap-2"><input type="checkbox" checked={pppApproved} onChange={e=>{confirmExternal(false);confirmPpp(e.target.checked);setResult(undefined)}}/>أوافق على تفعيل الراديوس والمحاسبة كل خمس دقائق لكل خدمات PPP</label>
      </div>}
      <div className="space-y-2 rounded-xl bg-muted p-3 text-sm">
        {preview.profiles.length>0&&<p className="font-bold">{selected.length} بروفايل · {selected.reduce((n,p)=>n+p.servers.length,0)} خوادم</p>}
        <p>{preview.existing?'سنحتفظ بوجهة الراديوس الحالية.':'سنضيف وجهة للراديوس المركزي.'} سنزامن العملاء ونفعّل الراديوس والمحاسبة كل ٥ دقائق على اختيارك فقط. {!preview.ppp&&'تبقى إعدادات PPP دون تغيير.'}</p>
        {missing&&<p role="alert">راجع البروفايلات المفعّل فيها الراديوس. إضافة أول وجهة ستشملها أيضًا، فحدّدها صراحةً للمتابعة.</p>}
      </div>
    </>}
    {result&&<div role="status" className="rounded-xl border p-3">
      {result.ingress==='verified'&&<p className="mb-2 flex items-center gap-2 font-semibold"><CheckCircle2 size={17}/>تأكّدت قاعدة الجدار للمصدر المحدد</p>}
      <p>{result.message}</p>
      {external&&<label className="mt-3 flex gap-2"><input type="checkbox" checked={externalApproved}
        onChange={e=>confirmExternal(e.target.checked)}/>تحققت من السماح لهذا المصدر على الجدار الخارجي</label>}
      {['LAN_APPLIED','LAN_KEPT'].includes(result.state)&&<a className="mt-2 inline-block font-bold underline" href={'/admin/network/routers/'+encodeURIComponent(id)+'?tab=radius'}>فحص المصادقة والمحاسبة</a>}
    </div>}
    {waiting&&<p role="status">جارٍ التحقق من الإعدادات…</p>}
    <div className="flex flex-wrap gap-2">
      {!reviewId&&!needsRestore&&preview&&<button type="button" className={primary} disabled={(preview.profiles.length>0&&!selection.length)||(!!preview.ppp&&!pppApproved)||missing||(external&&!externalApproved)}
        onClick={()=>run('apply')}>{preview.ppp?'اعتماد خطة الربط':'تفعيل البروفايلات المحددة'}</button>}
      {!reviewId&&!needsRestore&&<button type="button" className={button} onClick={()=>run('preview')}><RefreshCw size={16}/> {preview?'تحديث القائمة':'قراءة البروفايلات'}</button>}
      {!reviewId&&undo&&(!preview||needsRestore)&&!restore&&<button type="button" className={button} onClick={()=>confirmRestore(undo)}>استعادة إعدادات الربط</button>}
    </div>
    {!reviewId&&restore&&<div className="space-y-2">
      <p>ستعود إعدادات الخدمة التي غيّرتها العملية إلى حالتها السابقة وتُزال الوجهة التي أضافتها العملية فقط. قد يتأثر دخول الكروت ومستخدمي PPP إذا شملتهم العملية. الاستعادة متاحة خلال ٢٤ ساعة إذا لم تتغير الإعدادات.</p>
      <button type="button" className={button} onClick={()=>run('rollback')}>تأكيد الاستعادة</button>
      <button type="button" className={button} onClick={()=>confirmRestore(undefined)}>إلغاء</button>
    </div>}
  </fieldset>
}
