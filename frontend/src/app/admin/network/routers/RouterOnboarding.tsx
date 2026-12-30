'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {apiAdmin} from '@/lib/api';
import {RemoteSiteWizard} from '@/components/network/RemoteSiteWizard';
import {RouterApiCredentials} from './RouterApiAccess';
import {LocalProfiles} from './LocalProfiles';

const choices = [
  ['LAN_DIRECT','محلي مباشر','الراوتر والخادم على الشبكة نفسها. يكفي سر الراديوس.'],
  ['PRIVATE_ROUTED','شبكة محلية موجهة','شبكتان خاصتان بينهما مسار عودة، أو نفق موثوق قائم.'],
  ['cloud','سحابي','الفروع والبوابات البعيدة والشبكات الخاصة.'],
  ['wireguard','سحابي عبر WireGuard · v7','راوتر يدعم النفق ويبادر بالاتصال من خلف NAT.'],
  ['legacy','سحابي للأجهزة القديمة · v6','اتصال L2TP محمي بـ IPsec عند توفر الدعم.'],
  ['relay','وسيط Linux معتمد','ينشئ الوسيط النفق ويحافظ على عنوان مصدر الراوتر.'],
  ['aws','خادم AWS مستقل','تشغيل الراديوس والإدارة على الخادم السحابي.'],
  ['hybrid','ربط هجين','بوابة بعيدة وخادم مركزي محلي.'],
  ['ADVANCED','إعداد متقدم','راجع العناوين والمنافذ أو استخدم نموذج الأجهزة السابق.'],
] as const;
type Mode=typeof choices[number][0];
type Options={servers:{address:string;dev:string;mask?:string;tunnel?:boolean}[];deployment:string};
type Props={legacy:()=>void; close:()=>void; saved:()=>void};
// A subnet match is a hint only. The kernel route and ownership are verified on the server.
function sameLink(source:string,host:Options['servers'][number]){
  const src=source.split('.'),server=host.address.split('.'),mask=host.mask?.split('.');
  return !!mask&&mask.length===4&&src.length===4&&server.length===4&&source!==host.address&&
    src.every((v,i)=>/^(0|[1-9]\d{0,2})$/.test(v)&&Number(v)<256&&
      ((Number(v)^Number(server[i]))&Number(mask[i]))===0);
}
const field='block w-full min-w-0 rounded-lg border bg-background p-3 text-base';
const button='rounded-xl border px-4 py-3 font-semibold hover:bg-muted';
export default function RouterOnboarding({legacy,close,saved}:Props){
  const [mode,setMode]=useState<Mode>();
  const [options,setOptions]=useState<Options>();
  const [message,setMessage]=useState('');
  const [method,setMethod]=useState<'manual'|'managed'>();
  const [sameSource,setSame]=useState(false);
  const [hostIp,setHostIp]=useState('');
  const [nas,setNas]=useState('');
  const [visible,reveal]=useState(false);
  useEffect(()=>{
    if(!visible)return;
    const hide=()=>reveal(false);
    const timer=window.setTimeout(hide,30000);
    window.addEventListener('blur',hide);
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      window.clearTimeout(timer);
      window.removeEventListener('blur',hide);
      document.removeEventListener('visibilitychange',hide);
    };
  },[visible]);
  const secret=useRef<HTMLInputElement>(null);
  const formRef=useRef<HTMLFormElement>(null);
  const [draft,setDraft]=useState<Record<string,string>>({});
  const saving=useRef(false);
  function back(){
    if(formRef.current){
      const data=new FormData(formRef.current);
      const fields=['name','branch','family','model','version','description','service'];
      setDraft({...Object.fromEntries(fields.map(k=>[k,String(data.get(k)||'')])),active:String(data.has('active')),coa:String(data.get('coa')||'')});
    }
    reveal(false);setSummary('');setMessage('');
    if(method)setMethod(undefined);
    else {setSame(false);setMode(undefined)}
  }
  function generate(){
    if(!secret.current)return;
    const key=crypto.getRandomValues(new Uint8Array(24));
    secret.current.value=Array.from(key,b=>b.toString(16).padStart(2,'0')).join('');
    reveal(true);setSummary('');setMessage('');
  }
  const [busy,setBusy]=useState(false);
  const [summary,setSummary]=useState('');
  const [created,setCreated]=useState<{id:string;managed:boolean;pending:boolean;inactive:boolean}>();
  const [server,setServer]=useState('');
  useEffect(()=>{
    let live=true;
    apiAdmin<Options>('/api/network/routers/onboarding').then(data=>{if(live){
        data={...data,servers:data.servers.filter(s=>!s.tunnel)};
        setOptions(data);
        if(data.servers.length===1)setServer(current=>current||data.servers[0].address);
      }})
      .catch(()=>{if(live)setMessage('تعذّر اكتشاف العناوين. أدخل عنوان الواجهة الخاصة يدويًا.')});
    return ()=>{live=false};
  },[]);
  const local=mode==='LAN_DIRECT'||mode==='PRIVATE_ROUTED'||mode==='ADVANCED';
  const managed=method==='managed';
  const secure=typeof window!=='undefined'&&window.location.protocol==='https:';
  const quick=managed&&mode!=='ADVANCED';
  const steps=['نوع الاتصال','طريقة الربط','بيانات الراوتر','معاينة الإعداد','الاختبار والاعتماد'];
  const step=created?4:summary?3:method?2:local?1:0;
  const standalone=['aws','AWS_ONLY'].includes(options?.deployment||'');
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=e.currentTarget, data=new FormData(form);
    const get=(key:string)=>String(data.get(key)||'').trim();
    const ipAddress=get('ipAddress'), nasIpAddress=sameSource?ipAddress:get('source');
    const isActive=data.has('active');
    if(!nasIpAddress){setMessage('أدخل عنوان المصدر أو أكّد استخدام عنوان الإدارة.');return}
    const family=get('family'),version=get('version');
    if(family && version && !new RegExp('^(?:RouterOS +)?v?'+family.slice(1)+'(?:[. (]|$)','i').test(version)){
      setMessage('الإصدار التفصيلي يختلف عن الإصدار المختار. صحح أحدهما أو اترك الرقم التفصيلي فارغًا.');
      return;
    }
    const connection={method:mode,serverIp:get('server'),backupIp:get('backup')||undefined,sharedBackupConfirmed:data.has('shared'),
      authPort:quick?1812:Number(get('auth')),accountingPort:quick?1813:Number(get('acct')),managed,service:get('service'),branch:get('branch'),version:version||family,model:get('model')};
    const review=[get('name'),connection.version||'الإصدار غير محدد', 'الإدارة '+ipAddress,'مصدر NAS '+nasIpAddress,'الخادم '+connection.serverIp,
      connection.backupIp?'الاحتياطي '+connection.backupIp:'بلا احتياطي',connection.service, 'مصادقة '+connection.authPort,
      'محاسبة '+connection.accountingPort,'فصل '+get('coa'),isActive?'نشط':'غير نشط',managed?'إدارة API-SSL':'يدوي'].join(' · ');
    if(summary!==review){reveal(false);setSummary(review);setMessage('');return}
    if(saving.current||(managed&&!secure))return;
    saving.current=true;
    setBusy(true);setMessage('');
    try{
      const result=await apiAdmin<{router:{id:string};radiusWarning?:string;ingress?:string}>('/api/network/routers',{method:'POST',...(managed&&{mode:'same-origin',redirect:'error',cache:'no-store'}),
        body:JSON.stringify({name:get('name'),ipAddress,nasIpAddress,secret:quick?undefined:data.get('secret'),isActive,coaPort:Number(get('coa')),
          description:get('description'),connection,...(managed?{username:get('username'),password:data.get('password'),port:8729}:{})})});
      form.reset();setSummary('');setCreated({id:result.router.id,managed,inactive:!isActive,pending:Boolean(result.radiusWarning)});saved();
      const notice=result.ingress==='verified'?'تحققت أداة الخادم من قاعدة الجدار لهذا المصدر.':
        result.ingress==='missing'?'لم تطابق قاعدة الجدار مصدر الراوتر ووجهة الراديوس. راجع سياسة الخادم قبل الاختبار.':
        result.ingress==='legacy'?'مساعد NAS قديم. تحقق من سماح الجدار للمصدر المحدد قبل الاختبار.':
        'تحقق من سماح الجدار لعنوان المصدر وحده على منفذي المصادقة والمحاسبة.';
      setMessage(!isActive?'حُفظ الراوتر دون تفعيل. فعّله من إعداداته عند الاستعداد.':result.radiusWarning||(quick?'':'حُفظ تعريف NAS. '+notice+' أكمل إعداد الراوتر ثم اختبر تسجيل الدخول من الشبكة.'));
    }catch(err){
      const password=form.querySelector<HTMLInputElement>('[name=password]');
      if(password)password.value='';
      setSummary('');
      setMessage(err instanceof Error?err.message:'تعذّر الحفظ. راجع القائمة قبل إعادة المحاولة.');
    }
    finally{saving.current=false;setBusy(false)}
  }
  return <section dir="rtl" aria-label="إضافة راوتر" className="space-y-4 rounded-2xl border bg-card p-4 text-foreground">
    <div className="flex flex-wrap items-center gap-3"><h2 className="grow font-bold">{mode?choices.find(c=>c[0]===mode)?.[1]:'إضافة راوتر'}</h2>
      {mode&&!created&&<button disabled={busy} className={button} onClick={back}>تغيير الطريقة</button>}
      <button disabled={busy} className={button} onClick={close}>إغلاق</button></div>
    {(!mode||local)&&<ol aria-label="خطوات الربط" className="grid grid-cols-5 gap-1 text-center text-xs sm:text-sm">
      {steps.map((label,i)=><li key={label} aria-current={i===step?'step':undefined} className={'border-t-4 py-2 '+(i<=step?'border-primary font-bold':'border-muted text-muted-foreground')}>
        <span className="block">{i+1}</span>{label}</li>)}
    </ol>}
    {(!mode||mode==='cloud')&&<div className="grid gap-3 sm:grid-cols-2">
      {choices.filter(([id])=>['LAN_DIRECT','PRIVATE_ROUTED','cloud','ADVANCED'].includes(id)===!mode&&!(standalone&&id==='hybrid')).map(([id,label,hint])=>
        <button type="button" className={button+' text-start'} key={id} onClick={()=>setMode(id)}>
          {label}<span className="mt-1 block text-sm font-normal text-muted-foreground">{hint}</span></button>)}</div>}
    {local&&!method&&<div className="grid gap-3 sm:grid-cols-2">
      <button type="button" disabled={!secure} className={button+' border-primary bg-primary/5 text-start disabled:opacity-75'} onClick={()=>setMethod('managed')}>
        <span className="mb-2 block text-sm font-bold text-primary">الربط المتكامل · المفضّل</span>
        ربط تلقائي عبر الراديوس المركزي و<bdi>API-SSL</bdi>
        <span className="mt-2 block text-sm font-normal">لفحص الجهاز ومراقبته ومعاينة الإعدادات قبل تطبيقها. يتطلب شهادة موثوقة على المنفذ 8729.</span></button>
      <button type="button" className={button+' text-start'} onClick={()=>setMethod('manual')}>
        ربط يدوي عبر الراديوس المركزي
        <span className="mt-2 block text-sm font-normal">جهّز أوامر WinBox دون API أو بيانات إدارة أو إنترنت. {mode!=='ADVANCED'&&'يمكنك ربط الإدارة لاحقًا من إعدادات الراوتر.'}</span></button>
      {!secure&&<p role="alert" className="sm:col-span-2">افتح اللوحة عبر HTTPS موثوق لاستخدام الربط المتكامل.</p>}
      <p className="text-sm text-muted-foreground sm:col-span-2">في الطريقتين تبقى الكروت والمصادقة والمحاسبة على الراديوس المركزي. تعطل الإدارة لا يغيّر طريقة المصادقة.</p>
      {mode==='ADVANCED'&&<button className={button} onClick={legacy}>نموذج الأجهزة والاتصالات السابق</button>}
    </div>}
    {mode&&mode!=='cloud'&&!local&&<><h3 className="font-bold">ربط راوتر سحابي</h3>
      {!standalone&&mode!=='aws'&&<a className="block underline" href="/admin/network/gateways">اختيار بوابة مسجّلة وإدارة المفاتيح والأنفاق</a>}
      <div className="hr-gateway p-3"><RemoteSiteWizard key={mode} onPrivateRoute={()=>setMode('PRIVATE_ROUTED')} initialKind={mode==='legacy'?'v6_l2tp':mode==='relay'?'relay':'v7'} initialAws={mode==='aws'||standalone} onSaved={()=>saved()}/></div></>}
    {local&&method&&!created&&<form key={method} ref={formRef} onSubmit={submit} onChange={()=>{setSummary('');setMessage('')}} autoComplete="off" className="space-y-4">
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label>اسم الراوتر<input name="name" defaultValue={draft.name} className={field} required maxLength={191}/></label>
        <label>الفرع أو الموقع للتصنيف<input name="branch" className={field} maxLength={100} defaultValue={draft.branch}/></label>
        <label>إصدار RouterOS
          <select className={field} name="family" defaultValue={draft.family}><option value="">غير معروف</option><option value="v6">RouterOS v6</option><option value="v7">RouterOS v7</option></select>
          <small>يعمل الربط المباشر مع الإصدارين دون نفق أو حساب إدارة للراديوس اليدوي.</small>
        </label>
        <label>عنوان الراوتر الخاص للإدارة<input dir="ltr" className={field} name="ipAddress" value={hostIp} onChange={e=>setHostIp(e.target.value)} required/></label>
        <label>عنوان خادم RADIUS على الشبكة<input dir="ltr" className={field} name="server" list="radius-servers" value={server} onChange={e=>setServer(e.target.value)} required/>
          <datalist id="radius-servers">{options?.servers.map(s=><option key={s.dev+s.address} value={s.address}>{s.dev} {s.mask}</option>)}</datalist>
          <small>اختر واجهة الخادم التي يراها الراوتر أو اكتب عنوانها.</small></label>
        <div className="space-y-2">
          <label>عنوان مصدر حزم الراديوس NAS<input dir="ltr" name="source" className={field} required disabled={sameSource} value={nas} onChange={e=>setNas(e.target.value)}/></label>
          <label className="flex gap-2 text-sm"><input type="checkbox" checked={sameSource} onChange={e=>setSame(e.target.checked)}/>استخدام عنوان الإدارة مصدرًا للراديوس</label>
          <small>راجع Src. Address في RADIUS على الراوتر. قد يختلف عن عنوان WinBox. {mode==='LAN_DIRECT'?'للشبكات المختلفة اختر الربط الموجّه.':'تأكد من مسار العودة دون ترجمة المصدر.'}</small>
        </div>
        {options&&options.servers.length>1&&<div className="sm:col-span-2">
          <p className="mb-2 text-sm">واجهات الخادم المتاحة. تطابق الشبكة اقتراح فقط، اختر العنوان الذي يصل إليه الراوتر.</p>
          <div className="flex flex-wrap gap-2">{options.servers.map(s=>
            <button className={button+(server===s.address?' border-primary bg-primary/5':'')} key={s.dev+s.address}
              type="button" aria-pressed={server===s.address} onClick={()=>{setServer(s.address);setSummary('');setMessage('')}}>
              <bdi>{s.address}</bdi> · <bdi>{s.dev}</bdi>
              {sameLink(sameSource?hostIp:nas,s)&&<span className="block text-sm">على شبكة المصدر</span>}
            </button>)}</div>
        </div>}
        <label>الخدمة<select name="service" defaultValue={draft.service} className={field}><option value="hotspot">كروت Hotspot</option><option value="ppp">مشتركو PPPoE</option><option value="both">الخدمتان</option></select></label>
        {!quick&&<div className="space-y-2 sm:col-span-2">
          <label>سر NAS المشترك<input ref={secret} className={field} dir="ltr" name="secret" spellCheck={false} autoCapitalize="off" type={visible?'text':'password'} pattern="[A-Za-z0-9_!@%+=.\-]{16,96}" minLength={16} maxLength={96} required autoComplete="new-password"/></label>
          <button type="button" className={button} onClick={generate}>توليد سر فريد</button>
          {!summary&&<button type="button" className={button} onClick={()=>reveal(!visible)}>{visible?'إخفاء السر':'إظهار السر مؤقتًا'}</button>}
          <p className="text-sm">احفظ السر في مدير كلمات المرور الآن. يُخفى بعد ٣٠ ثانية أو عند مغادرة النافذة أو المعاينة ولا نسترجعه بعد الحفظ. أدخله في قالب WinBox على جهازك فقط. من 16 إلى 96 حرفًا إنجليزيًا أو رقمًا أو <bdi>_!@%+=.-</bdi></p>
        </div>}
        {managed&&<>
          <RouterApiCredentials/>
          <p className="rounded-xl bg-muted p-3 text-sm sm:col-span-2">يلزم API-SSL على 8729 بشهادة موثوقة. {quick?'سنولّد سرًا خاصًا ونقرأ إعدادات الخدمة.':'راجع الوجهة المتقدمة من الإعدادات بعد الحفظ.'} لن نكتب على الراوتر قبل اعتماد الخطة.</p>
        </>}
        <label><input name="active" type="checkbox" defaultChecked={draft.active!=='false'}/> تفعيل الراوتر ومزامنة NAS عند الحفظ</label>
        <details className="sm:col-span-2" open={mode==='ADVANCED'||undefined}>
          <summary className="cursor-pointer py-3">إعدادات متقدمة ومنافذ الخدمة</summary>
          <div className="grid gap-3 sm:grid-cols-2">
          {([['auth','مصادقة الكروت',1812],['acct','محاسبة الجلسات',1813],['coa','استقبال الفصل على الراوتر',3799]] as const).map(([key,label,port])=>
            (!quick||key==='coa')&&<label key={key}>{label}<input className={field} name={key} type="number" min="1" max="65535" required defaultValue={key==='coa'&&draft.coa?draft.coa:port}/></label>)}
          <small>تحقق من المنفذ الفعلي عبر <bdi dir="ltr">/radius incoming print</bdi> قبل اعتماد الفصل.</small>
          {!quick&&<><label>عنوان احتياطي خاص اختياري<input className={field} dir="ltr" name="backup"/><small>بلا احتياطي يتعذر قبول جلسات جديدة عند توقف الخادم.</small></label>
          <label className="sm:col-span-2"><input type="checkbox" name="shared"/> تحققت أن الاحتياطي يستخدم قاعدة الكروت والمحاسبة نفسها وسر هذا العميل. يلزم اختباره قبل الاعتماد.</label></>}
          {[['model','طراز الجهاز'],['version','رقم إصدار تفصيلي اختياري مثل 6.49.17'],['description','وصف اختياري']].map(([key,label])=>
            <label key={key}>{label}<input name={key} defaultValue={draft[key]} className={field} maxLength={100}/></label>)}
          </div>
        </details>
      </fieldset>
      {summary&&<p role="status" className="rounded-xl bg-muted p-4">{summary} — تتم المزامنة عند التفعيل. سيبقى إعداد الجهاز خطوة مستقلة.</p>}
      <button className={button+' bg-primary text-primary-foreground hover:text-foreground'} disabled={busy}>{busy?'جارٍ الحفظ…':summary?'تأكيد تسجيل الراوتر':'معاينة الإعداد'}</button>
      {managed&&message&&<button type="button" disabled={busy} className={button} onClick={()=>{back();setMethod('manual')}}>متابعة الربط اليدوي دون API</button>}
      {mode==='ADVANCED'&&<button type="button" disabled={busy} className={button} onClick={legacy}>نموذج الأجهزة والاتصالات السابق</button>}
    </form>}
    {message&&<p className="rounded-lg bg-muted p-3" role="status">{message}</p>}
    {created&&quick&&!created.pending&&!created.inactive?<LocalProfiles key={created.id} id={created.id} start lock={setBusy}/>:
    created&&<div className="space-y-3 rounded-xl border p-4">
      <h3 className="font-bold">{created.inactive?'راوتر غير نشط':created.pending?'استكمال مزامنة العميل':created.managed?'معاينة الإعداد الموثق':'إعداد الراوتر ثم تجربة كرت'}</h3>
      {created.inactive?null:created.pending?<p>السجل محفوظ. راجع المزامنة من إعدادات الراوتر دون إضافته مرة أخرى.</p>:
        created.managed?<p>افتح الإعدادات وراجع الوجهة قبل اعتماد التغيير.</p>:
          <a className="inline-block rounded-lg bg-primary px-4 py-3 text-primary-foreground" href={'/admin/network/routers?script='+encodeURIComponent(created.id)}>معاينة سكربت MikroTik</a>}
      <a className="block underline" href={'/admin/network/routers/'+encodeURIComponent(created.id)+(created.inactive||created.pending||created.managed?'?tab=settings':'?tab=radius')}>متابعة إعداد الراوتر وفحص الاتصال</a>
    </div>}
  </section>
}
