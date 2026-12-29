'use client';
import {useCallback,useEffect,useState} from 'react';
import {useParams} from 'next/navigation';
import Link from 'next/link';
import {apiAdmin} from '@/lib/api';
import {RadiusFieldCheck} from '@/components/network/RadiusFieldCheck';
import {LocalProfiles} from '../LocalProfiles';

type Report={
  id:string;name:string;host:string;source:string;ports:number[];method:string;registration:string;
  route:string;returnIssue:string|null;tcp:boolean|null;management:string;version:string|null;declaredVersion?:string|null;tunnel:string;tunnelNote?:string|null;
  connection:null|{serverIp:string;backupIp:string|null;managed:boolean;service:string;revision:number;branch?:string};
  site:null|{id:string;tunnelIp:string;lastVerifiedAt:string|null;lastHandshakeAgeSec:number|null};
  authState:string;observedAt:string|null;decision?:string;accounting:string;ack?:boolean|null;accountingTime:string|null;
  sessions:number|null;stale:number|null;
  localProfiles?:boolean;
  history:null|{id:string;intent:string;state:string;updatedAt:string;canUndo?:boolean}[];
};
type Detail={connectionReport:Report;checkedAt:string;checks:{id:string;titleAr:string;detailAr:string}[]};
const tabs=['نظرة عامة','الاتصال','الراديوس','المحاسبة','الجلسات النشطة','النفق','التشخيص','الإعدادات','سجل العمليات'];
const css='inline-block rounded-xl border px-4 py-3 hover:bg-muted disabled:opacity-60';
const time=(value?:string|null)=>value?new Date(value).toLocaleString('ar'):'لم يتم اختباره';
function Item({label,value,hint}:{label:string;value:string|number;hint?:string}){
 return <div className="min-w-0 rounded-xl border bg-card p-4"><h3 className="text-sm text-muted-foreground">{label}</h3>
  <strong className="my-1 block break-words">{value}</strong>{hint&&<p className="text-sm">{hint}</p>}</div>
}
type Result={state?:string;operation?:string;message:string};
function Provision({r,refresh}:{r:Report;refresh:()=>void}){
  const [result,setResult]=useState<Result>();
  const [waiting,setWaiting]=useState(false);
  const [confirmation,setConfirmation]=useState<{action:'sync'|'rollback';operation?:string}>();
  async function run(action:'preview'|'sync'|'apply'|'rollback'|'cancel',operation?:string){
    if(waiting)return;
    setWaiting(true);setConfirmation(undefined);
    try{
      const response=await apiAdmin<Result>(`/api/network/routers/${encodeURIComponent(r.id)}/provision`,{method:'POST',body:JSON.stringify({action,operation,approved:['apply','sync','rollback'].includes(action)})});
      setResult(response);refresh();
    }catch(err){setResult({message:err instanceof Error?err.message:'راجع حالة الراوتر قبل إعادة المحاولة.'})}
    finally{setWaiting(false)}
  }
  const last=r.history?.find(h=>h.state==='APPLIED');
  return <fieldset className="space-y-3 rounded-xl border p-4" disabled={waiting}>
    <legend className="font-bold">إصلاح مشاكل الربط</legend>
    <p>الراوتر {r.name} · {r.source} · {r.connection?.serverIp} · {r.connection?.service}</p>
    {r.registration==='يحتاج إلى إعداد'&&<button className={css} onClick={()=>setConfirmation({action:'sync'})}>مراجعة مزامنة العملاء</button>}
    {r.connection?.managed&&!r.connection.backupIp&&r.registration==='يعمل'&&
      !r.localProfiles&&
      <button className={css} onClick={()=>run('preview')}>إعداد الراديوس تلقائيًا</button>}
    {!r.connection?.managed&&<p>الإدارة الآلية تحتاج اتصالًا موثقًا. يمكنك إكمال الإعداد اليدوي دون بيانات الإدارة.</p>}
    {r.connection?.backupIp&&<p>استخدم المعاينة اليدوية لترتيب الأساسي والاحتياطي معًا.</p>}
    {result&&<p role="status">{result.message}</p>}
    {result?.state==='PREVIEW'&&<div className="space-y-2">
      <p>قد تتغير مصادقة الدخول الجديد إذا كانت الخدمة تستخدم الراديوس. الاعتماد صالح لخمس دقائق. يمكنك إزالة الوجهة خلال ٢٤ ساعة إذا لم تتغير.</p>
      <button className={css} onClick={()=>run('apply',result.operation)}>أوافق على إضافة الوجهة فقط</button>
      <button className={css} onClick={()=>run('cancel',result.operation)}>إلغاء والاحتفاظ بالإعداد</button>
    </div>}
    {last&&<button className={css} onClick={()=>setConfirmation({action:'rollback',operation:last.id})}>استعادة الإعداد السابق</button>}
    {confirmation&&<div><p>{confirmation.action==='sync'?'ستُعاد مزامنة جميع عملاء FreeRADIUS من قاعدة البيانات. قد يتوقف قبول طلبات جديدة مؤقتًا. راجع آخر نسخة سليمة قبل التنفيذ.':
    'ستزال الوجهة المضافة فقط وقد تتوقف المصادقة الجديدة. يمكن إعادة إضافتها بمعاينة جديدة.'}</p>
    <button className={css} onClick={()=>run(confirmation.action,confirmation.operation)}>اعتماد التغيير</button>
    <button className={css} onClick={()=>setConfirmation(undefined)}>إلغاء</button></div>}
    {waiting&&<p role="status">جارٍ التحقق…</p>}
  </fieldset>
}
export default function RouterDetails(){
  const {id}=useParams<{id:string}>();
  const [detail,setDetail]=useState<Detail>();
  const [tab,select]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');

  const read=useCallback(async(deep=false,site?:string)=>{
    setBusy(true);setError('');
    try{
      if(site)await apiAdmin('/api/network/remote-sites/'+encodeURIComponent(site)+'/verify',{method:'POST'});
      const {data}=await apiAdmin<{data:Detail}>(`/api/network/routers/${encodeURIComponent(id)}/diagnostics?deep=${deep?1:0}`,{cache:'no-store'});
      setDetail(data);
    }catch{setError('تعذر التحقق. راجع صلاحية الراوتر واتصال الخادم وأعد المحاولة.');setDetail(undefined)}
    finally{setBusy(false)}
  },[id]);
  useEffect(()=>{
    const target=new URLSearchParams(window.location.search).get('tab');
    select(target==='settings'?7:target==='radius'?2:0);
    void read();
  },[read]);
  const r=detail?.connectionReport;
  const c=r?.connection;
  function download(){
    // Deliberate allow-list. Do not serialize inspection, raw error or client records.
    if(!r)return;
    const {method,registration,management,route,tunnel,authState,observedAt,accounting,ack,accountingTime}=r;
    const url=URL.createObjectURL(new Blob([JSON.stringify({checkedAt:detail?.checkedAt,method,registration,management,route,tunnel,authState,observedAt,accounting,ack,accountingTime},null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.download='router-report.json';link.href=url;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <main dir="rtl" className="mx-auto max-w-5xl space-y-4 p-3 text-foreground">
    <Link href="/admin/network/routers" className="underline">مركز ربط الراوترات</Link>
    <h1 className="text-2xl font-bold">تشخيص اتصال الراوتر · {r?.name}</h1>
    <div className="flex flex-wrap gap-2"><button className={css} disabled={busy} onClick={()=>read()}>{error?'إعادة المحاولة':'فحص الاتصال'}</button>
      <button className={css} disabled={busy} onClick={()=>read(true)}>فحص شامل</button>
      {r&&<button onClick={download} className={css}>تصدير التقرير</button>}</div>
    <p role="status">{busy?'جارٍ الفحص…':error||'آخر قراءة '+time(detail?.checkedAt)}</p>
    {r&&r.id===id&&<>
      <nav aria-label="تفاصيل الراوتر" className="flex flex-wrap gap-2">{tabs.map((title,index)=>
        <button key={title} aria-pressed={tab===index} className={css+(tab===index?' bg-primary text-primary-foreground hover:text-foreground':'')} onClick={()=>select(index)}>{title}</button>)}</nav>
      <section className="grid gap-3 sm:grid-cols-2">
        {[0,1].includes(tab)&&<>
          <Item label="طريقة الربط" value={r.method} hint={c?.branch}/>
          <Item label="الوصول إلى منفذ الإدارة" value={r.tcp==null?'لم يتم اختباره':r.tcp?'يعمل':'تعذر التحقق'} hint={r.host}/>
          <Item label="دخول الإدارة API" value={r.management} hint="استخدم الفحص الشامل للتحقق من صلاحية القراءة."/>
          {r.declaredVersion&&<Item label="الإصدار أو نمط الربط المسجل" value={r.declaredVersion}/>}
          <Item label="إصدار RouterOS المقروء" value={r.version||'لم يتم اختباره'}/>
          <Item label="مسار العودة على الخادم" value={r.route} hint={r.returnIssue||'نجاح المسار لا يثبت وصول الرد إلى الراوتر.'}/>
        </>}
        {[0,2,7].includes(tab)&&<>
          <Item label="تسجيل NAS" value={r.registration} hint={'مصدر الحزم '+r.source}/>
          <Item label="آخر قرار مصادقة خلال ١٥ دقيقة" value={r.authState} hint={(r.decision||'جرّب كرتًا معتمدًا')+' · '+time(r.observedAt)}/>
          {c&&<><Item label="خادم الراديوس الأساسي" value={c.serverIp} hint={c.service+' · مراجعة '+c.revision}/>
          <Item label="الاحتياطي" value={c.backupIp||'غير مهيأ'} hint={c.backupIp?'التحويل والاستعادة بحاجة إلى اختبار مستقل.':'يتوقف قبول الكروت الجديدة إذا تعطل الخادم.'}/></>}
          <Item label="المصادقة / المحاسبة / الفصل" value={r.ports.join(' / ')}/>
        </>}
        {[0,3,4].includes(tab)&&<>
          <Item label="محاسبة آخر محاولة" value={r.accounting} hint={'آخر حزمة محفوظة '+time(r.accountingTime)}/>
          <Item label="جلسات بلا نهاية مسجلة" value={r.sessions??'تعذر التحقق'} hint={'قراءات متأخرة '+(r.stale??'غير معروفة')}/>
          <Item label="إقرار الفصل لآخر محاولة" value={r.ack==null?'لم يتم اختباره':r.ack?'وصل الإقرار':'لم يتأكد'} hint="راجع نهاية الجلسة وعداداتها في الفحص الميداني."/>
        </>}
        {[0,5].includes(tab)&&<Item label="النفق" value={r.tunnel} hint={r.site?[r.site.tunnelIp,time(r.site.lastVerifiedAt),r.tunnelNote].filter(Boolean).join(' · '):undefined}/>}
      </section>
      {tab===5&&r.site&&<button className={css} disabled={busy} onClick={()=>read(false,r.site?.id)}>فحص النفق</button>}
      {[2,3,4,6].includes(tab)&&<><p>فحص ميداني للقراءة فقط. ابدأ الجولة، استخدم كرت اختبار، ثم حدّث القراءة. لا تفصل مشتركًا حقيقيًا.</p><RadiusFieldCheck routerId={id}/></>}
      {tab===6&&<><div className="flex flex-wrap gap-2">{['اختبار الراديوس','اختبار المصادقة','اختبار المحاسبة','اختبار الفصل'].map((title,i)=>
        <button key={title} className={css} onClick={()=>select([2,2,3,4][i])}>{title}</button>)}</div>
        {detail?.checks.filter(check=>check.id!=='api_tcp'||r.tcp!=null).map(check=><Item key={check.id} label={check.titleAr} value={check.detailAr}/>)}
        <button className={css} onClick={()=>select(7)}>إصلاح مشاكل الربط</button></>}
      {tab===7&&<section className="space-y-4">
        {r.localProfiles&&<LocalProfiles key={r.id} id={r.id} previous={r.history?.find(h=>h.canUndo)?.id} refresh={()=>void read()}/>}
        {c&&<Provision r={r} refresh={()=>void read()}/>}
        {r.localProfiles&&!c&&<p>للراوتر المسجّل سابقًا، راجع في «تعديل الراوتر» عنوان الإدارة ومصدر الراديوس على شبكة الخادم واختر 8729 بعد تهيئة API-SSL. لا تضف الجهاز مرة ثانية.</p>}
        {(!r.localProfiles||!c)&&<><a className={css} href={'/admin/network/routers?script='+encodeURIComponent(id)}>معاينة السكربت اليدوي</a>
        <p>راجع مصدر NAS والخدمة والمنافذ أعلاه. أدخل السر على الجهاز فقط. تحقق من اسم الخادم وملف الهوتسبوت أو إعداد PPP قبل التنفيذ.</p></>}
      </section>}
      {tab===8&&<section>{!r.history?'تعذر التحقق':!r.history.length?'لا توجد عمليات إعداد مسجلة.':r.history.map(h=>
        <Item key={h.id} label={time(h.updatedAt)} value={h.intent+' · '+h.state} hint={h.id}/>)}</section>}
    </>}
  </main>
}
