'use client';

import {useEffect,useState,type FormEvent} from 'react';
import {apiAdmin} from '@/lib/api';
import {RemoteSiteWizard} from '@/components/network/RemoteSiteWizard';
import {LocalProfiles} from './LocalProfiles';

const choices = [
  ['HOTSPOT','ربط Hotspot تلقائي','أضف MikroTik محليًا واختر البروفايلات. يتولى النظام إعداد الراديوس والمحاسبة عبر API-SSL.'],
  ['LAN_DIRECT','محلي مباشر','الراوتر والخادم على الشبكة نفسها. يكفي سر الراديوس.'],
  ['PRIVATE_ROUTED','شبكة خاصة موجهة','شبكتان خاصتان بينهما مسار عودة، أو نفق موثوق قائم.'],
  ['wireguard','سحابي عبر WireGuard · v7','راوتر يدعم النفق ويبادر بالاتصال من خلف NAT.'],
  ['legacy','سحابي للأجهزة القديمة · v6','اتصال L2TP محمي بـ IPsec عند توفر الدعم.'],
  ['relay','وسيط Linux معتمد','ينشئ الوسيط النفق ويحافظ على عنوان مصدر الراوتر.'],
  ['aws','خادم AWS مستقل','تشغيل الراديوس والإدارة على الخادم السحابي.'],
  ['hybrid','ربط هجين','بوابة بعيدة وخادم مركزي محلي.'],
  ['ADVANCED','إعداد متقدم','راجع العناوين والمنافذ أو استخدم نموذج الأجهزة السابق.'],
] as const;
type Mode=typeof choices[number][0];
type Options={servers:{address:string;dev:string}[];deployment:string};
type Props={legacy:()=>void; close:()=>void; saved:()=>void};
const field='block w-full min-w-0 rounded-lg border bg-background p-3 text-base';
const button='rounded-xl border px-4 py-3 font-semibold hover:bg-muted';
export default function RouterOnboarding({legacy,close,saved}:Props){
  const [mode,setMode]=useState<Mode>();
  const [options,setOptions]=useState<Options>();
  const [message,setMessage]=useState('');
  const [managed,setManaged]=useState(false);
  const [busy,setBusy]=useState(false);
  const [summary,setSummary]=useState('');
  const [created,setCreated]=useState<{id:string;managed:boolean;pending:boolean}>();
  const [server,setServer]=useState('');
  useEffect(()=>{
    let live=true;
    apiAdmin<Options>('/api/network/routers/onboarding').then(data=>{if(live){
        setOptions(data);
        if(data.servers.length===1)setServer(current=>current||data.servers[0].address);
      }})
      .catch(()=>{if(live)setMessage('تعذّر اكتشاف العناوين. أدخل عنوان الواجهة الخاصة يدويًا.')});
    return ()=>{live=false};
  },[]);
  const quick=mode==='HOTSPOT';
  const local=mode && ['HOTSPOT','LAN_DIRECT','PRIVATE_ROUTED','ADVANCED'].includes(mode);
  const standalone=['aws','AWS_ONLY'].includes(options?.deployment||'');
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=e.currentTarget, data=new FormData(form);
    const get=(key:string)=>String(data.get(key)||'').trim();
    const ipAddress=get('ipAddress'), nasIpAddress=get('source')||ipAddress;
    const family=get('family'),version=get('version');
    if(family && version && !new RegExp('^(?:RouterOS +)?v?'+family.slice(1)+'(?:[. (]|$)','i').test(version)){
      setMessage('الإصدار التفصيلي يختلف عن الإصدار المختار. صحح أحدهما أو اترك الرقم التفصيلي فارغًا.');
      return;
    }
    const connection={method:quick?'LAN_DIRECT':mode,serverIp:get('server'),backupIp:get('backup')||undefined,sharedBackupConfirmed:data.has('shared'),
      authPort:quick?1812:Number(get('auth')),accountingPort:quick?1813:Number(get('acct')),managed,service:quick?'hotspot':get('service'),branch:get('branch'),version:version||family,model:get('model')};
    const review=[get('name'),connection.version||'الإصدار غير محدد', 'الإدارة '+ipAddress,'مصدر NAS '+nasIpAddress,'الخادم '+connection.serverIp,
      connection.backupIp?'الاحتياطي '+connection.backupIp:'بلا احتياطي',connection.service, 'مصادقة '+connection.authPort,
      'محاسبة '+connection.accountingPort,'فصل '+get('coa'),managed?'إدارة API-SSL':'يدوي'].join(' · ');
    if(!quick&&summary!==review){setSummary(review);return}
    setBusy(true);setMessage('');
    try{
      const result=await apiAdmin<{router:{id:string};radiusWarning?:string}>('/api/network/routers',{method:'POST',
        body:JSON.stringify({name:get('name'),ipAddress,nasIpAddress,secret:quick?undefined:data.get('secret'),coaPort:quick?3799:Number(get('coa')),
          description:get('description'),connection,...(managed?{username:get('username'),password:data.get('password'),port:8729}:{})})});
      form.reset();setSummary('');setCreated({id:result.router.id,managed,pending:Boolean(result.radiusWarning)});saved();
      setMessage(result.radiusWarning||(quick?'':'حُفظ تعريف NAS. أكمل إعداد الراوتر ثم اختبر كرتًا من الشبكة.'));
    }catch(err){setMessage(err instanceof Error?err.message:'تعذّر الحفظ. راجع القائمة قبل إعادة المحاولة.')}
    finally{setBusy(false)}
  }
  return <section dir="rtl" aria-label="إضافة راوتر" className="space-y-4 rounded-2xl border bg-card p-4 text-foreground">
    <div className="flex flex-wrap items-center gap-3"><h2 className="grow font-bold">{mode?choices.find(c=>c[0]===mode)?.[1]:'إضافة راوتر'}</h2>
      {mode&&!created&&<button disabled={busy} className={button} onClick={()=>{setMode(undefined);setManaged(false);setSummary('');setMessage('')}}>تغيير الطريقة</button>}
      <button disabled={busy} className={button} onClick={close}>إغلاق</button></div>
    {!mode&&<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {choices.filter(([id])=>!(standalone&&['hybrid','HOTSPOT'].includes(id))).map(([id,label,hint])=><button type="button" className={button+' text-start '+(id==='HOTSPOT'?'border-primary bg-primary/5':'')} key={id} onClick={()=>{setManaged(id==='HOTSPOT');setMode(id)}}>
        {label}<span className="mt-1 block text-sm font-normal text-muted-foreground">{hint}</span></button>)}</div>}
    {mode&&!local&&<><h3 className="font-bold">ربط راوتر سحابي</h3>
      {!standalone&&mode!=='aws'&&<a className="block underline" href="/admin/network/gateways">اختيار بوابة مسجّلة وإدارة المفاتيح والأنفاق</a>}
      <div className="hr-gateway p-3"><RemoteSiteWizard key={mode} onPrivateRoute={()=>setMode('PRIVATE_ROUTED')} initialKind={mode==='legacy'?'v6_l2tp':mode==='relay'?'relay':'v7'} initialAws={mode==='aws'||standalone} onSaved={()=>saved()}/></div></>}
    {local&&!created&&<form onSubmit={submit} onChange={()=>{setSummary('');setMessage('')}} autoComplete="off" className="space-y-4">
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label>اسم الراوتر<input name="name" className={field} required maxLength={191}/></label>
        {!quick&&<label>إصدار RouterOS
          <select className={field} name="family"><option value="">غير معروف</option><option value="v6">RouterOS v6</option><option value="v7">RouterOS v7</option></select>
          <small>يعمل الربط المباشر مع الإصدارين دون نفق أو حساب إدارة.</small>
        </label>}
        <label>عنوان الراوتر الخاص للإدارة<input dir="ltr" className={field} name="ipAddress" required/></label>
        <label>عنوان خادم RADIUS على الشبكة<input dir="ltr" className={field} name="server" list="radius-servers" value={server} onChange={e=>setServer(e.target.value)} required/>
          <datalist id="radius-servers">{options?.servers.map(s=><option key={s.dev+s.address} value={s.address}>{s.dev}</option>)}</datalist>
          <small>اختر واجهة الخادم التي يراها الراوتر أو اكتب عنوانها.</small></label>
        <label>عنوان مصدر حزم الراديوس<input dir="ltr" name="source" className={field}/><small>اتركه فارغًا إذا كان هو عنوان الإدارة.</small></label>
        {!quick&&<><label>الخدمة<select name="service" className={field}><option value="hotspot">كروت Hotspot</option><option value="ppp">مشتركو PPPoE</option><option value="both">الخدمتان</option></select></label>
        <label>سر NAS المشترك<input className={field} dir="ltr" name="secret" type="password" pattern="[A-Za-z0-9_!@%+=.\-]{16,96}" minLength={16} maxLength={96} required autoComplete="new-password"/>
          <small>احفظ سرًا فريدًا في مدير كلمات المرور. ستحتاجه على الراوتر. استخدم حروفًا وأرقامًا إنجليزية أو <bdi>_!@%+=.-</bdi></small></label>
        <label className="sm:col-span-2"><input type="checkbox" checked={managed} onChange={e=>setManaged(e.target.checked)}/> تفعيل الإدارة الآمنة لإعداد الراديوس تلقائيًا عبر API-SSL بشهادة موثوقة على 8729</label></>}
        {managed&&<><label>مستخدم الإدارة المحدود<input className={field} name="username" required/></label><label>كلمة مرور الإدارة<input className={field} type="password" name="password" autoComplete="new-password" required/></label></>}
        {quick?<p className="rounded-xl bg-muted p-3 text-sm sm:col-span-2">يلزم API-SSL على 8729 بشهادة موثوقة مطابقة للعنوان. سنولّد سرًا خاصًا ونحفظ الراوتر ونزامن FreeRADIUS. لن نكتب على الراوتر قبل تأكيد البروفايلات. إن كان مسجّلًا افتح إعداداته بدل إضافته مجددًا.</p>:
        <details className="sm:col-span-2" open={mode==='ADVANCED'||undefined}>
          <summary className="cursor-pointer py-3">إعدادات متقدمة ومنافذ الخدمة</summary>
          <div className="grid gap-3 sm:grid-cols-2">
          {([['auth','مصادقة الكروت',1812],['acct','محاسبة الجلسات',1813],['coa','استقبال الفصل على الراوتر',3799]] as const).map(([key,label,port])=>
            <label key={key}>{label}<input className={field} name={key} type="number" min="1" max="65535" required defaultValue={port}/></label>)}
          <label>عنوان احتياطي خاص اختياري<input className={field} dir="ltr" name="backup"/><small>بلا احتياطي يتعذر قبول جلسات جديدة عند توقف الخادم.</small></label>
          <label className="sm:col-span-2"><input type="checkbox" name="shared"/> تحققت أن الاحتياطي يستخدم قاعدة الكروت والمحاسبة نفسها وسر هذا العميل. يلزم اختباره قبل الاعتماد.</label>
          {[['branch','الفرع أو الموقع للتصنيف'],['model','طراز الجهاز'],['version','رقم إصدار تفصيلي اختياري مثل 6.49.17'],['description','وصف اختياري']].map(([key,label])=>
            <label key={key}>{label}<input name={key} className={field} maxLength={100}/></label>)}
          </div>
        </details>}
      </fieldset>
      {summary&&<p role="status" className="rounded-xl bg-muted p-4">{summary} — يحفظ هذا التعريف ويزامن العملاء. سيبقى إعداد الجهاز خطوة مستقلة.</p>}
      <button className={button+' bg-primary text-primary-foreground hover:text-foreground'} disabled={busy}>{busy?'جارٍ الحفظ…':quick?'حفظ الراوتر وقراءة البروفايلات':summary?'تأكيد تسجيل الراوتر':'معاينة الإعداد'}</button>
      {mode==='ADVANCED'&&<button type="button" disabled={busy} className={button} onClick={legacy}>نموذج الأجهزة والاتصالات السابق</button>}
    </form>}
    {message&&<p className="rounded-lg bg-muted p-3" role="status">{message}</p>}
    {created&&quick&&!created.pending?<LocalProfiles key={created.id} id={created.id} start lock={setBusy}/>:
    created&&<div className="space-y-3 rounded-xl border p-4">
      <h3 className="font-bold">{created.pending?'استكمال مزامنة العميل':created.managed?'معاينة الإعداد الموثق':'إعداد الراوتر ثم تجربة كرت'}</h3>
      {created.pending?<p>السجل محفوظ. راجع المزامنة من إعدادات الراوتر دون إضافته مرة أخرى.</p>:
        created.managed?<p>افتح الإعدادات وراجع الوجهة قبل اعتماد التغيير.</p>:
          <a className="inline-block rounded-lg bg-primary px-4 py-3 text-primary-foreground" href={'/admin/network/routers?script='+encodeURIComponent(created.id)}>معاينة سكربت MikroTik</a>}
      <a className="block underline" href={'/admin/network/routers/'+encodeURIComponent(created.id)+(created.pending||created.managed?'?tab=settings':'?tab=radius')}>متابعة إعداد الراوتر وفحص الاتصال</a>
    </div>}
  </section>
}
