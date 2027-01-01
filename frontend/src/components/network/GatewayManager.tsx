'use client';

import Link from 'next/link';
import {useCallback,useEffect,useRef,useState} from 'react';
import {apiAdmin} from '@/lib/api';
import {HostSetupReport,type HostSetup,AgentHealth,GatewayEvidence,recent,type GatewayCheck,type TransportReport as Report} from './GatewayEvidence';
import {CloudPerformance,type Measurement} from './CloudPerformance';
import {RemoteSiteWizard} from './RemoteSiteWizard';

type Pending={generation:string;expiresAt:number;candidates:number};
type Registration={origin:string;pending:Pending|null};
type Site={area?:string|null;routerRevision:string|null;isolation?:{dell:boolean;gateway:boolean;nas:boolean}|null;cleanup?:'hotspot'|'ppp'|null;slot:number;enrollment?:Registration|null;id:string;name:string;status:string;ip:string;nas:string;api:number;key:string|null;bootstrap:string;
  existing:boolean;kind:string;applied:boolean;radius:boolean;route:boolean;authenticated:boolean;accounting:boolean;
  age:number|null;updatedAt:string;lastVerifiedAt:string|null};
type Candidate={siteId:string;revision:string;routerRevision:string;slot:number;name:string;ip:string;version:string};
type Gateway={candidates?:Candidate[];unpairPending?:boolean;id:string;name:string;host:string;hub:string;dell:string;port:number;pool:string;iface:string;public:string;sites:Site[]};
type Inventory={registrationConfigured?:boolean;gateways:Gateway[];standalone:boolean;events:{status:string;action:string;createdAt:string;description:string}[]};
type Result={measurement?:Measurement;setup?:HostSetup;syncPending?:boolean;isolation?:Site["isolation"];generation?:string;script?:string;expiresAt?:number;id?:string;message?:string;info?:Report;site?:{updatedAt:string};checks?:GatewayCheck};
const api='/api/network/gateways';
const states:Record<string,string>={saved:'محفوظ',pending_bootstrap:'بانتظار تسجيل الراوتر',configured:'مُهيّأ • يلزم الفحص',
  connected:'متصل',degraded:'اتصال جزئي',disconnected:'انقطع الاتصال',suspended:'موقوف',recovering:'لم يكتمل التطبيق • يلزم الاسترداد',
  stopping:'الإيقاف معلّق',isolating:'العزل غير مكتمل',isolated:'معزول',radius_pending:'مزامنة RADIUS معلّقة',revoked:'سُحب الربط'};
const actions:Record<string,string>={measure:'اختبار الأداء',preflight:'فحص تجهيز الخادم',inspect:'فحص للقراءة فقط',issue:'إصدار مهمة تسجيل',approve:'اعتماد مفتاح جهاز',cancel:'إلغاء مهمة تسجيل',attach:'تجهيز وجهة RADIUS',detach:'سحب وجهة RADIUS',pair:'اقتران',unpair:'سحب اعتماد',health:'فحص الوكيل',rename:'تعديل الاسم',edit:'تعديل الموقع',
  isolate:'عزل طارئ',apply:'تطبيق',preview:'معاينة',suspend:'إيقاف',revoke:'سحب ربط',rollback:'تراجع',transfer:'نقل'};
const yes=(value:boolean)=>value?'تم التحقق':'غير مثبت';
const age=(seconds:number|null)=>seconds==null?'غير متوفرة':seconds+' ث';
function fresh(s:Site,now:number){
  return !s.existing && s.applied && s.authenticated && s.route && s.status==='connected' && recent(s.lastVerifiedAt,s.age,now);
}
function status(s:Site,now:number){
  if(s.existing)return 'نظير قائم · قراءة فقط';
  if(s.status==='connected'){
    if(!fresh(s,now))return 'أعد فحص الاتصال';
    return s.radius&&s.accounting?'متصل • وصلت محاسبة RADIUS':'متصل للإدارة';
  }
  return states[s.status]||'يلزم الفحص';
}

type Run=(action:string,fields:Record<string,string|boolean>,confirmText:string)=>Promise<Result|undefined>;

function SiteEnrollment({site,registration,gateway,busy,run,refresh,now}:{
  site:Site;registration:Registration;gateway:string;busy:boolean;run:Run;refresh:()=>Promise<void>;now:number;
}){
  // The invite is only kept in the issuing tab, never local storage or the inventory API.
  const [issued,setIssued]=useState<Result>();
  const [notice,setNotice]=useState('');
  const pending=registration.pending;
  const current=pending && pending.expiresAt>now ? pending : null;
  const script=current && current.generation===issued?.generation ? issued?.script : undefined;
  async function issue(resend:boolean){
    setNotice('');
    const result=await run('issue',{resend},(resend?'إرسال المفتاح من واجهة الموقع المجهزة سابقًا':'تجهيز سكربت لموقع جديد')+
      ' في '+site.name+' عبر '+gateway+'؟ المهمة صالحة لعشر دقائق.');
    if(result?.script)setIssued(result);
  }
  function approve(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!current)return;
    const code=String(new FormData(event.currentTarget).get('code')).trim().toUpperCase();
    event.currentTarget.reset();
    void run('approve',{generation:current.generation,code},
      'هل طابقت الرمز مع الفني عبر قناة مستقلة وموثوقة؟ سيُحفظ مفتاح واحد لموقع '+site.name+' ('+site.ip+') عبر '+gateway+' ويُرفض الباقي.');
  }
  return <div className="hr-snippet-card hr-enroll">
    <h4>التسجيل بالسكربت ومطابقة الجهاز</h4>
    <small>لجهاز يدعم WireGuard وFetch وشهادة HTTPS موثوقة. الوجهة <bdi>{registration.origin}</bdi></small>
    {!current?<>{pending&&<p className="hr-warning">انتهت مهلة التسجيل. لن يُقبل الرمز السابق.</p>}
      <p>أرسل السكربت للفني المصرّح له فقط. يظل المفتاح الخاص على الراوتر. تأكد من عدم تعارض المسارات قبل التنفيذ.</p>
      <div className="hr-actions">
        <button disabled={busy} className="hr-primary" onClick={()=>void issue(false)}>توليد سكربت التسجيل</button>
        <button disabled={busy} onClick={()=>void issue(true)}>إعادة إرسال المفتاح من واجهة مجهزة</button>
      </div>
      <small>استخدم إعادة الإرسال إذا اكتملت التهيئة على الراوتر وفُقد الرمز. لا تنشئ واجهة ثانية.</small>
    </>:<>
      <p role="status">طلبات الأجهزة المستلمة <b>{current.candidates}</b> · تنتهي المهمة عند {new Date(current.expiresAt).toLocaleTimeString('ar')}</p>
      {script?<><p>شغّل النص مرة واحدة في الموقع. سيظهر رمز من ١٢ خانة للفني. لا ترسل ملف التصدير.</p>
        <details><summary>مراجعة السكربت</summary><pre dir="ltr">{script}</pre></details>
        <button disabled={busy} onClick={async()=>{
          try{await navigator.clipboard.writeText(script);setNotice('نُسخ السكربت. شاركه مع الفني عبر قناة موثوقة.');}
          catch{setNotice('افتح مراجعة السكربت وحدد النص لنسخه يدويًا.');}
        }}>نسخ سكربت التسجيل</button>
        {notice&&<small role="status">{notice}</small>}</>:
        <small>النص متاح عند إصداره فقط. إن فقدته قبل إرساله فألغِ المهمة وأصدر أخرى.</small>}
      {current.candidates>1&&<div className="hr-warning">وصل أكثر من جهاز. أكّد الرمز باتصال مستقل مع الفني، أو ألغِ المهمة عند الشك.</div>}
      <div className="hr-actions">
        <button disabled={busy} onClick={()=>void refresh()}>تحديث طلبات الأجهزة</button>
        <button disabled={busy} onClick={()=>void run('cancel',{generation:current.generation},'إلغاء كل الطلبات المعلّقة لهذا الموقع؟ لن تتغير إعدادات الراوتر.')}>إلغاء مهمة التسجيل</button>
      </div>
      <form key={current.generation} onSubmit={approve}>
        <label>رمز المطابقة من الفني<input name="code" required dir="ltr" type="text" autoCapitalize="characters"
          autoComplete="off" spellCheck={false} maxLength={12} pattern="[a-fA-F0-9]{12}" placeholder="12AB34CD56EF"/></label>
        <small>اطلب الرمز عبر اتصال معروف بالفني. لا تعتمد جهازًا لمجرد أنه وصل أولًا. الاعتماد يحفظ المفتاح فقط.</small>
        <div className="hr-actions"><button disabled={busy} className="hr-primary">اعتماد الجهاز المطابق</button></div>
      </form>
    </>}
  </div>;
}

function AdoptSite({site,gateway,run,busy}:{site:Candidate;gateway:string;busy:boolean;
  run:(action:string,fields:Record<string,string|boolean>,confirmText?:string)=>Promise<Result|undefined>}){
  const [board,setBoard]=useState('');
  const [reviewed,setReviewed]=useState(false);
  return <details><summary>موقع محفوظ · {site.name} · <bdi>{site.ip}</bdi></summary>
    <form onSubmit={async e=>{
      e.preventDefault();
      const result=await run(reviewed?'adopt_ppp':'review_ppp',{siteId:site.siteId,revision:site.revision,
        routerRevision:site.routerRevision,board,featuresChecked:true},reviewed?
        'اعتماد سجل '+site.name+' في '+gateway+' للإدارة فقط بنفس العنوان دون تشغيل النفق؟':'');
      setReviewed(!reviewed&&!!result);
    }}>
      <p>الموقع رقم {site.slot} · RouterOS {site.version} · PPP/NAS <bdi>{site.ip}/32</bdi></p>
      <label>طراز الجهاز من board-name<input required maxLength={64} dir="ltr" value={board}
        onChange={e=>{setBoard(e.target.value);setReviewed(false);}}/></label>
      <label className="hr-confirm"><input type="checkbox" required/> طابقت الجهاز ودعم IPsec وMSCHAPv2 وصلاحية اعتماد السجل.</label>
      <button disabled={busy}>{reviewed?'اعتماد السجل فقط':'معاينة الهوية والعنوان على الطرفين'}</button>
    </form>
  </details>;
}

export function GatewayManager(){
  const [data,setData]=useState<Inventory>();
  const [chosen,setChosen]=useState<string|null>(null);
  const [selected,setSelected]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [problem,setProblem]=useState('');
  const [setup,setSetup]=useState<HostSetup & {started:number}>();
  const [report,setReport]=useState<{who:string;value:Report;at:number}>();
  const [inspection,setInspection]=useState<{who:string;revision:string;routerRevision:string|null;checks:GatewayCheck}>();
  const [preview,setPreview]=useState<{gateway:string;site:string;revision:string;routerRevision:string|null;until:number}>();
  const [now,setNow]=useState(0);
  const [adding,setAdding]=useState(false);
  // Keep a selection by identity. A refresh must never retarget the open wizard.
  const g=data?.gateways.find(item=>item.id===chosen);
  const s=g?.sites.find(item=>item.id===selected);
  const latest=useRef(0);
  const matchingPreview=preview && preview.gateway===g?.id && preview.site===s?.id && preview.revision===s?.updatedAt && preview.routerRevision===s?.routerRevision;
  useEffect(()=>{
    if(!preview)return;
    const timeout=setTimeout(()=>setNow(Date.now()),Math.max(0,preview.until-Date.now()));
    return ()=>clearTimeout(timeout);
  },[preview]);
  function choose(id:string){
    setChosen(id);setSelected('');setAdding(false);setPreview(undefined);
    setProblem('');setMessage('');setReport(undefined);setInspection(undefined);
  }
  const load=useCallback(async()=>{
    const seq=++latest.current;
    try {
      const next=await apiAdmin<Inventory>(api);
      if(seq!==latest.current)return;
      setChosen(current=>current??(next.gateways.length===1?next.gateways[0].id:''));
      setData(next);setNow(Date.now());
    }
    catch {if(seq!==latest.current)return;setProblem('تعذّر تحديث السجل. راجع الاتصال وصلاحية إدارة الشبكة.');setData(undefined);}
  },[]);
  useEffect(()=>{
    void load();
    const timer=setInterval(()=>setNow(Date.now()),15000);
    return ()=>clearInterval(timer);
  },[load]);
  async function run(action:string,fields:Record<string,string|boolean>={},confirmText=''):Promise<Result|undefined>{
    if(busy || (confirmText&&!window.confirm(confirmText)))return;
    const started=Date.now();
    if(action==='apply' && (!matchingPreview || !preview || started>=preview.until)){
      setNow(started);setProblem('انتهت المعاينة. أعد معاينة الطرفين قبل التطبيق.');return;
    }
    const siteAction=['issue','approve','cancel','preview','edit','apply','suspend','revoke','transfer','rollback','attach','detach','isolate'].includes(action);
    const radius=action.endsWith('_radius');
    const target={gatewayId:g?.id,revision:s?.updatedAt,routerRevision:s?.routerRevision};
    const comparison=action==='measure' && s ? {target:{siteId:s.id,revision:s.updatedAt,routerRevision:s.routerRevision}} : {};
    const body=action==='verify'?{...target,...(s?.existing&&{readOnly:true})}:
      action==='delete'?{...target,authorized:true,removeRouterRecord:false,removeFromDell:false}:
      radius?{...target,action,authorized:true}:{action,authorized:true,...(action!=='pair'&&action!=='preflight'&&{id:g?.id}),
        ...(siteAction&&{siteId:s?.id,revision:s?.updatedAt,routerRevision:s?.routerRevision}),...comparison,...fields};
    setSetup(undefined);setBusy(true);setMessage('');setProblem('');setPreview(undefined);setReport(undefined);setInspection(undefined);
    try{
      const payload=JSON.stringify(body);
      const result=action==='verify'?await apiAdmin<Result>(`/api/network/remote-sites/${s?.id}/verify`,{method:'POST',body:payload}):
        radius?await apiAdmin<Result>(`/api/network/remote-sites/${s?.id}`,{method:'PATCH',body:payload}):
        action==='delete'?await apiAdmin<Result>(`/api/network/remote-sites/${s?.id}`,{method:'DELETE',body:payload}):
        await apiAdmin<Result>('/api/network/gateways',{method:'POST',body:payload});
      if(action==='preflight'){
        if(result.setup)setSetup({...result.setup,started});
        else setProblem('لم تصل نتيجة فحص الخادم. أعد المحاولة.');
        return result;
      }
      if(action==='verify' && s && result.checks && result.site){
        setInspection({who:s.id,revision:result.site.updatedAt,routerRevision:s.routerRevision,checks:result.checks});
      }
      const info=result.info;
      if(info)setReport({who:(action==='health'||action==='measure'||action==='pair'?result.id||g?.id:s?.id)||'',value:info,at:started});
      if(action==='preview' && !info){setProblem('لم تصل تفاصيل المعاينة. أعد المحاولة.');return;}
      if(action==='preview' && g && s && info)
        setPreview({gateway:g.id,site:s.id,revision:s.updatedAt,routerRevision:s.routerRevision,until:started+300000});
      if(result.id){setChosen(result.id);setSelected('');setAdding(false);}
      if(action==='unpair'){setChosen('');setSelected('');setAdding(false);}
      if(action==='delete')setSelected('');
      if(action==='transfer'){setChosen(String(fields.destination));setAdding(false);}
      if(action==='verify'||action==='health'){
        if(action==='verify'?(!result.checks||!result.site):!info)setProblem('نتيجة الفحص ناقصة. أعد المحاولة.');
      }else if(result.syncPending || (action==='isolate' &&
        !(result.isolation?.dell && result.isolation.gateway && result.isolation.nas))){
        setProblem(result.message||'لم يكتمل التغيير. راجع حالة الموقع قبل إعادة المحاولة.');
      }else setMessage(result.message||'تم تحديث السجل.');
      return result;
    }catch(err){setProblem(err instanceof Error?err.message:'تعذّر تأكيد العملية. حدّث حالة الموقع.');}
    finally{await load();setBusy(false);}
  }
  function submit(event:React.FormEvent<HTMLFormElement>,action:string,text:string){
    event.preventDefault();
    const input:Record<string,string>={};
    new FormData(event.currentTarget).forEach((v,k)=>{if(typeof v==='string'&&v)input[k]=v;});
    void run(action,input,text);
    const password=event.currentTarget.querySelector<HTMLInputElement>('input[type=password]');
    if(password)password.value='';
  }
  const details=report && (report.who===g?.id || (report.who===s?.id && matchingPreview && preview && now<preview.until))
    ?report.value:null;
  return <main className="hr-gateway hr-management" dir="rtl" lang="ar">
    <div className="hr-inner">
      <h1>إدارة البوابات السحابية</h1>
      <p>تبقى قاعدة البيانات وFreeRADIUS على Dell. تربط البوابة كل موقع بمسار خاص، دون نقل الاستضافة أو شراء خادم.</p>
      <div className="hr-actions"><Link prefetch={false} href="/admin/network/routers">الراوترات وNAS</Link>
        <Link prefetch={false} href="/admin/network/vpn-client">المواقع البعيدة وخطط الربط</Link>
        <button onClick={()=>{setSetup(undefined);void load();}} disabled={busy}>تحديث السجل</button>
        {data&&!data.standalone&&<button disabled={busy} onClick={()=>void run('preflight')}>فحص تجهيز الخادم</button>}</div>
      {problem&&<div role="alert" className="hr-warning">{problem}</div>}
      {message&&<p role="status" className="hr-good">{message}</p>}
      {data?.standalone?<p>هذه الاستضافة مستقلة. الربط الهجين متاح على خادم Dell.</p>:data&&<>
        {setup&&<HostSetupReport setup={setup}/>}
        <details className="hr-step" open={!data.gateways.length}>
          <summary>ربط بوابة VPS مجهزة مسبقًا</summary>
          <p>مرة واحدة لكل بوابة. بعد تركيب الوكيل على نفق Dell الموثوق، الصق بطاقة التعريف العامة خلال عشر دقائق. لا تلصق ملف WireGuard أو أي سر.</p>
          <form onSubmit={e=>submit(e,'pair','هل تحققت من بطاقة البوابة عبر قناة موثوقة وتفوّض الاقتران؟')}>
            <div className="hr-grid">
              <label>اسم البوابة<input name="name" required maxLength={36}/></label>
              <label>العنوان العام للبوابة IPv4<input name="host" dir="ltr" required/></label>
              <label>واجهة النفق على Dell<input name="iface" required dir="ltr" defaultValue="hrwg" maxLength={15}/></label>
            </div>
            <label>بطاقة التعريف العامة<textarea name="descriptor" autoComplete="off" dir="ltr" required maxLength={768}/></label>
            <div className="hr-actions"><button className="hr-primary" disabled={busy}>مطابقة الهوية والاقتران</button></div>
          </form>
        </details>
        {(data.gateways.length>0||chosen)&&<section className="hr-step">
          <h3><span>١</span> اختر البوابة</h3>
          {chosen&&!g&&<p role="alert" className="hr-warning">لم تعد البوابة المختارة في السجل. توقف الربط دون اختيار بوابة أخرى.</p>}
          {data.gateways.length>0&&<label>البوابات المسجّلة<select value={g?.id||''} disabled={busy} onChange={e=>choose(e.target.value)}>
            <option disabled value="">اختر البوابة المقصودة</option>
            {data.gateways.map(item=><option key={item.id} value={item.id}>{item.name} · {item.sites.length} مواقع</option>)}
          </select></label>}
          {g&&<>
            <div className="hr-path" dir="ltr"><b>Dell<small>{g.dell} · {g.iface}</small></b>⇄
              <b>{g.name}<small>{g.host}:{g.port}</small></b>⇄<b>WireGuard<small>{g.pool}</small></b></div>
            <div className="hr-actions">
              <button disabled={busy||g.unpairPending} onClick={()=>run('health')}>فحص الوكيل</button>
              <button className="hr-primary" disabled={busy||g.unpairPending} aria-expanded={adding} onClick={()=>setAdding(!adding)}>{adding?'إغلاق النموذج':'+ إضافة موقع بعيد'}</button>
            </div>
            {details&&report?.who===g.id&&<AgentHealth info={details} at={report.at} now={now}/>}
            <CloudPerformance key={JSON.stringify([g.id,g.unpairPending,s?.id,s?.updatedAt,s?.routerRevision,
              data.gateways.map(item=>[item.id,item.name,item.unpairPending])])} selected={s?.name} sites={g.sites} busy={busy||!!g.unpairPending} now={now}
              measure={async window=>(await run('measure',{window}))?.measurement}/>
            {!g.unpairPending&&g.candidates?.map(site=><AdoptSite key={g.id+site.revision+site.routerRevision+site.siteId}
            site={site} gateway={g.name} run={run} busy={busy}/>)}
          {adding&&!g.unpairPending&&<p className="hr-info">ستضيف الموقع إلى <strong>{g.name}</strong>. طابق اسم البوابة ونطاقها وافحص الوكيل قبل الحفظ.
              {data.registrationConfigured?' تم ضبط عنوان تسجيل السكربت. يتحقق الراوتر من شهادة HTTPS عند التنفيذ.':' لم يُضبط التسجيل التلقائي. يتوفر الربط اليدوي بالمفتاح العام.'}</p>}
            {g.unpairPending&&<p className="hr-warning" role="status">سحب اعتماد الوكيل قيد التحقق. أعد المحاولة لاسترجاع النتيجة دون إعادة منح الصلاحية. تأكد من تحديث الوكيل والمساعد إلى 1.1.0 أو أحدث.</p>}
            <details key={g.id} open={g.unpairPending||undefined}><summary>هوية البوابة وإدارتها</summary>
              <p dir="ltr">{g.id} · {g.hub}<br/>{g.public}</p>
              <form className="hr-actions" onSubmit={e=>submit(e,'rename','تغيير اسم البوابة؟')}>
                <label>الاسم<input name="name" defaultValue={g.name} maxLength={36} required/></label>
                <button disabled={busy||g.unpairPending}>حفظ الاسم</button></form>
              <button disabled={busy||g.sites.length>0} onClick={()=>run('unpair',{},'سحب اعتماد الوكيل يتطلب اقترانًا جديدًا. متابعة؟')}>{g.unpairPending?'متابعة سحب الاعتماد':'سحب اعتماد الوكيل'}</button>
            </details>
          </>}
        </section>}
        {g&&<>
          {!g.unpairPending&&g.candidates?.map(site=><AdoptSite key={g.id+site.revision+site.routerRevision+site.siteId}
            site={site} gateway={g.name} run={run} busy={busy}/>)}
          {adding&&!g.unpairPending&&<RemoteSiteWizard key={g.id} gateway={g} onSaved={id=>{setSelected(id);setAdding(false);setMessage('حُجز العنوان. تابع تسجيل الموقع أدناه.');void load();}}/>}
          <section className="hr-step">
            <h3><span>٢</span> المواقع البعيدة</h3>
            {!s&&(selected?<p className="hr-warning">الموقع المختار غير متاح على هذه البوابة. راجع السجل قبل اختيار موقع آخر.</p>:
              <p>{g.sites.length?'اختر الموقع المقصود للتسجيل أو الفحص.':'لم تُضف مواقع لهذه البوابة بعد.'}</p>)}
            <div className="hr-remote-list">{g.sites.map(site=><button key={site.id} disabled={busy}
              className={'hr-remote-card '+(s?.id===site.id?'is-selected':'')} aria-pressed={s?.id===site.id}
              onClick={()=>{setSelected(site.id);setPreview(undefined);setReport(undefined);setInspection(undefined);setMessage('');setProblem('');}}>
              <b>{site.name}<small dir="ltr">{site.ip}</small></b><span>{status(site,now)}</span></button>)}</div>
          </section>
          {s&&<section className="hr-step" key={s.id+s.updatedAt+s.routerRevision}>
            <h3><span>٣</span> تسجيل {s.name} والتحقق</h3>
            {s.area&&<small>المنطقة · {s.area}</small>}
            <p>المصدر <bdi>{s.nas}/32</bdi> · إدارة API عبر المنفذ {s.api} من Dell فقط.</p>
            {s.status==='radius_pending'&&<p role="alert" className="hr-warning">
              لم يكتمل {s.radius?'تفعيل':'إيقاف'} RADIUS. راجع عنوان NAS ثم أعد المزامنة. لا تعتمد على حالة المحاسبة حتى نجاحها وفحص الاتصال مجددًا.
            </p>}
            {s.isolation&&<div role="status">
              <p className="hr-warning">{s.status==='isolated'?'أُغلق مسار الموقع. لا تعِد الربط إلا بتفويض جديد.':'لم يكتمل العزل. أعد المحاولة حتى يتأكد الإغلاق على الطرفين وتكتمل مزامنة الخادم.'}</p>
              <div className="hr-status-grid">
                <div className="hr-status-box"><small>إغلاق مسار Dell</small><strong>{yes(s.isolation.dell)}</strong></div>
                <div className="hr-status-box"><small>إغلاق مسار البوابة</small><strong>{yes(s.isolation.gateway)}</strong></div>
                <div className="hr-status-box"><small>مزامنة حذف NAS</small><strong>{yes(s.isolation.nas)}</strong></div>
              </div>
            </div>}
            {!s.existing&&s.key&&(s.applied||s.status==='isolating')&&!['recovering','stopping'].includes(s.status)&&
              <div className="hr-actions"><button disabled={busy} onClick={()=>run('isolate',{confirmIsolation:true},
                'أفوّض عزل '+s.name+' ('+s.nas+') الآن. سيُغلق مسار الإدارة ويُوقف قبول RADIUS لهذا الموقع وقد تتأثر خدمته. سيبقى تنظيف الراوتر معلّقًا عند انقطاعه. متابعة؟')}>
                {s.status==='isolating'?'إعادة محاولة العزل':'عزل طارئ للموقع'}
              </button></div>}
            {s.cleanup&&s.status!=='isolating'&&<>
              <p className="hr-warning">مدخل {s.cleanup} على الراوتر بانتظار التنظيف. أعد ربط الإدارة فقط عند أمان الموقع ثم تحقّق من الاتصال واسحب المدخل قبل تفعيل RADIUS أو نقل الموقع.</p>
              <div className="hr-actions"><button disabled={busy||!fresh(s,now)} onClick={()=>run('detach',{service:s.cleanup||''},
                'أفوّض إزالة المدخل المُدار من '+s.name+' فقط مع إبقاء RADIUS متوقفًا.')}>تنظيف المدخل المعلّق</button></div>
            </>}
            {s.status==='stopping'&&<div className="hr-actions"><button disabled={busy} onClick={()=>run('suspend',{},'متابعة إغلاق المسار على الطرفين؟')}>متابعة الإيقاف</button></div>}
            {!['isolating','stopping'].includes(s.status)&&<>
            {s.status==='revoked'&&<p className="hr-warning">سُحب الربط. يلزم مفتاح عام جديد لهذا الموقع. إذا كانت واجهة الراوتر موجودة، اطلب من الفني تدوير مفتاحها ثم إعادة إرسال المفتاح العام. لا تشغّل سكربت إنشاء واجهة ثانية.</p>}
            {s.enrollment?<SiteEnrollment registration={s.enrollment} site={s} gateway={g.name} busy={busy} run={run} now={now} refresh={load}/>:
              s.kind==='v7'&&s.status==='pending_bootstrap'&&!s.existing&&<p className="hr-warning">{!data.registrationConfigured
                ?'التسجيل التلقائي يحتاج تجهيز نطاق HTTPS مخصص مرة واحدة. يمكنك مطابقة المفتاح العام يدويًا عبر قناة موثوقة.'
                :'يتطلب التسجيل التلقائي منفذ API-SSL ‏8729 وشهادة موثوقة. يتوفر التسجيل اليدوي لهذا الموقع.'}</p>}
            {s.kind==='v6_l2tp'&&<p className="hr-info">عنوان PPP ثابت عبر L2TP محمي بـ IPsec وMSCHAPv2.
              اترك الواجهة ومسار Dell معطّلين. بعد نجاح التطبيق على الطرفين وموافقة المسؤول أدخل بيانات PPP وIPsec في WinBox وفعّل الواجهة ومسارها فقط.
              لا تغيّر مسار الإنترنت. افحص الإدارة قبل تفعيل RADIUS.</p>}
            {s.kind==='v7'&&!s.existing&&<p>يبدأ النفق معطّلًا. فعّله على الراوتر بعد اعتماد المسؤول ونجاح التطبيق على الطرفين.</p>}
            {!s.applied&&!s.existing&&(!s.key||s.status==='revoked')&&!s.enrollment?.pending&&<details open={!s.enrollment}>
              <summary>{s.kind==='v6_l2tp'?'سكربت RouterOS 6 المعطّل':s.enrollment?'بديل يدوي · سكربت دون تسجيل تلقائي':s.kind==='v7'?'سكربت التهيئة الأولية للمايكروتيك':'إعداد وسيط Linux المعتمد'}</summary>
              {s.kind!=='v6_l2tp'&&<p>{s.kind==='v7'?'بعد التحقق من دعم WireGuard وعدم تعارض العنوان، أرسل النص للفني ليشغّله مرة واحدة على الراوتر. لا يفعّل خدمة API أو يغيّر حسابات المشتركين.':'هذا مقطع للوسيط فقط. يلزم مسار عودة آمن ومختبر.'} اطلب من الفني المفتاح العام فقط.</p>}
              <pre dir="ltr">{s.bootstrap}</pre>
              <div className="hr-actions"><button disabled={!s.bootstrap} onClick={async()=>{
                try{await navigator.clipboard.writeText(s.bootstrap);setMessage('نُسخ نص التهيئة.');}
                catch{setProblem('حدّد النص وانسخه يدويًا.');}
              }}>نسخ نص التهيئة</button></div>
            </details>}
            {!s.radius&&(!s.cleanup||s.applied)&&!s.enrollment?.pending&&s.status!=='radius_pending'&&<details open={!s.key&&!s.enrollment}>
              <summary>{s.kind==='v6_l2tp'?'بيانات الإدارة':'المفتاح العام وبيانات الإدارة'}</summary>
              <form onSubmit={e=>submit(e,'edit','حفظ هوية الموقع وبيانات الإدارة؟')}>
                <div className="hr-grid">
                  <label>اسم الموقع<input name="name" defaultValue={s.name} required maxLength={36}/></label>
                  {s.kind!=='v6_l2tp'&&!s.applied&&!s.existing&&<label>المفتاح العام من الفني<input name="key" required dir="ltr" autoComplete="off" defaultValue={s.status==='revoked'?'':s.key||''} maxLength={44}/></label>}
                  <label>حساب API الخاص بالراوتر<input name="username" dir="ltr" autoComplete="off"/></label>
                  <label>كلمة مرور جديدة للحساب<input name="password" dir="ltr" type="password" autoComplete="new-password"/></label>
                </div>
                {s.api===8729&&<p>استخدم حسابًا خاصًا محدودًا وشهادة API-SSL موثوقة تطابق عنوان الراوتر داخل النفق. لا تفتح المنفذ للإنترنت.</p>}
                <p>اترك بيانات الحساب فارغة للاحتفاظ بها. أوقف الموقع قبل تدوير مفتاحه.</p>
                <div className="hr-actions"><button disabled={busy}>حفظ بيانات الموقع</button></div>
              </form>
            </details>}
            {(s.key||s.kind==='v6_l2tp')&&s.status!=='revoked'&&<>
              {!s.existing&&<p>آخر فحص {s.lastVerifiedAt?new Date(s.lastVerifiedAt).toLocaleString('ar'):'لم يُجرَ'} · {s.kind==='v6_l2tp'?'عمر مصافحة Dell':'عمر أقدم مصافحة حينها'} {age(s.age)}</p>}
              {!s.existing&&s.lastVerifiedAt&&inspection?.who!==s.id&&<div className="hr-status-grid">
                {[['مسار العودة',s.route],['مصادقة API',s.authenticated],['وصول المحاسبة',s.accounting]].map(([text,val])=>
                  <div key={String(text)} className="hr-status-box"><small>{String(text)}</small>
                    <strong>{recent(s.lastVerifiedAt,s.age,now)?yes(Boolean(val)):'يلزم الفحص'}</strong>
                  </div>)}
              </div>}
              {inspection?.who===s.id && (inspection.revision===s.updatedAt && inspection.routerRevision===s.routerRevision
                ?<GatewayEvidence checks={inspection.checks} slot={s.slot} now={now}/>
                :<p className="hr-warning">تغيّر سجل الموقع أو الراوتر. أعد الفحص.</p>)}
              {!s.existing&&!s.applied&&!s.cleanup&&<p className="hr-info">
                قبل التطبيق افتح بيانات الإدارة لحفظ حساب الراوتر المحدود. لا يفعّل السكربت خدمة API أو RADIUS.
              </p>}
              {matchingPreview&&!s.existing&&preview&&<p role="status" className={now>=preview.until?'hr-warning':'hr-info'}>
                {now>=preview.until?'انتهت المعاينة. أعد معاينة الطرفين قبل التطبيق.':
                  <>الموقع {s.name} عبر {g.name} · المسار <bdi>{s.nas}/32</bdi> · الإدارة عبر <bdi>{s.api}</bdi>. تنتهي المعاينة عند {new Date(preview.until).toLocaleTimeString('ar')}.</>}
              </p>}
              <div className="hr-actions">
                <button disabled={busy} onClick={()=>run('preview')}>{s.existing?'معاينة مسارات النظير':'معاينة الطرفين'}</button>
                {!s.existing&&!s.radius&&s.status!=='radius_pending'&&<button className="hr-primary" disabled={busy||!matchingPreview||!preview||now>=preview.until}
                  onClick={()=>run('apply',{},'أفوّض ربط '+s.name+' عبر '+g.name+' وإضافة مسار '+s.nas+'/32 وقواعد الإدارة على Dell والبوابة لهذا الموقع فقط.')}>{s.status==='isolated'||s.cleanup?'إعادة ربط الإدارة فقط':s.applied||s.status==='suspended'?'إعادة الربط':'تطبيق الربط'}</button>}
                {s.existing?<button disabled={busy} onClick={()=>run('verify',{},'فحص المسار القائم، ومحاولة المصادقة ببيانات الإدارة المحفوظة عبر API-SSL عند استيفاء الشروط؟ لن تتغير الإعدادات.')}>فحص الاتصال للقراءة فقط</button>:
                  s.applied&&<button disabled={busy} onClick={()=>run('verify')}>التحقق من الاتصال</button>}
              </div>
              {matchingPreview&&preview&&now<preview.until&&<p>{s.key?<bdi>{s.key}</bdi>:'PPP'} · {s.existing?'قراءة فقط':'مسار حصري وقواعد عزل على الطرفين. لا تغيير في NAT أو المسار الافتراضي.'}</p>}
              {!s.existing&&s.applied&&!s.cleanup&&<div className="hr-actions"><button disabled={busy||(!s.radius&&!fresh(s,now)&&s.status!=='radius_pending')}
                onClick={()=>run(s.status==='radius_pending'?'retry_radius':s.radius?'disable_radius':'enable_radius',{},(s.status==='radius_pending'?'إعادة مزامنة '+(s.radius?'تفعيل':'إيقاف'):s.radius?'إيقاف':'تفعيل')+
                  ' RADIUS للموقع '+s.name+' ('+s.nas+') عبر '+g.name+' فقط؟')}>{s.status==='radius_pending'?'إعادة مزامنة RADIUS':s.radius?'إيقاف RADIUS':'تفعيل RADIUS'}</button></div>}
              {!s.existing&&s.radius&&s.kind==='v7'&&s.status!=='radius_pending'&&<details>
                <summary>إدارة مدخل RADIUS على الراوتر</summary>
                <p>أعد فحص الاتصال أولاً. ينقل الخادم السر عبر النفق دون عرضه. تبقى إعدادات HotSpot وPPP وCoA مستقلة. لن نغيّر مدخلاً سابقًا أو ملف مشترك.</p>
                {(['hotspot','ppp'] as const).map(service=><div key={service} className="hr-actions">
                  <button disabled={busy||!fresh(s,now)} onClick={()=>run('attach',{service},'إضافة وجهة RADIUS للخدمة '+service+' على '+s.name+' ('+s.nas+') عبر '+g.name+'؟ قد تستخدمها الملفات المفعّلة سابقًا.')}>تجهيز {service}</button>
                  <button disabled={busy||!fresh(s,now)} onClick={()=>run('detach',{service},'سحب المدخل المُدار فقط لخدمة '+service+' على '+s.name+' ('+s.nas+') عبر '+g.name+'؟ تحقّق من عدم اعتماد المشتركين عليه.')}>سحب مدخل {service}</button>
                </div>)}
              </details>}
            </>}
            {!s.radius&&!s.cleanup&&s.status!=='radius_pending'&&<details>
              <summary>الإيقاف والنقل والاسترداد</summary>
              {!s.existing&&(s.applied||s.status==='recovering'||s.status==='isolated'||(s.kind==='v6_l2tp'&&s.status==='suspended'))?<div className="hr-actions">
                <button disabled={busy} onClick={()=>run('suspend',{},'إيقاف ربط الإدارة لهذا الموقع فقط؟')}>إيقاف الموقع</button>
                <button disabled={busy} onClick={()=>run('rollback',{},'إزالة إضافات الربط والعودة إلى ما قبل التسجيل؟')}>التراجع عن الربط</button>
                {s.kind!=='v6_l2tp'&&<button disabled={busy} onClick={()=>run('revoke',{},'سحب النظير ومساراته من الطرفين ومنع إعادة استخدام المفتاح في هذا السجل؟ للإيقاف المؤقت اختر إيقاف الموقع.')}>سحب الربط</button>}
              </div>:<>
                {s.kind==='v7'&&!s.existing&&s.status!=='revoked'&&data.gateways.length>1&&<form onSubmit={e=>submit(e,'transfer','إعادة تخصيص العنوان وتسجيل الراوتر على بوابة أخرى؟ يحتاج الراوتر تهيئة من جديد.')}>
                  <label>نقل إلى<select name="destination">{data.gateways.filter(o=>o.id!==g.id).map(o=><option value={o.id} key={o.id}>{o.name}</option>)}</select></label>
                  <button disabled={busy}>نقل الموقع المتوقف</button></form>}
                <button disabled={busy} onClick={()=>run('delete',{},'حذف سجل '+s.name+' ('+s.nas+') من '+g.name+' فقط مع إبقاء سجل NAS والتاريخ؟')}>حذف سجل الموقع</button>
              </>}
            </details>}
            </>}
          </section>}
          {details&&report&&report.who===s?.id&&<section className="hr-step" aria-live="polite">
            <h3>تشخيص النقل · {new Date(report.at).toLocaleTimeString('ar')}</h3>
            {s.kind==='v6_l2tp'?<p>اجتاز عنوان PPP فحص التعارض. يلزم التحقق من النفق ومسار العودة بعد التطبيق.</p>:<>
            <p>المسارات {yes(details.routes)} · قواعد العزل {s?.existing?'خارج الإدارة':yes(details.firewall)} · مصافحة Dell {age(details.dellAge)} {details.pending?'· يلزم استرداد العملية':''}</p>
            <p>المصافحة {age(details.age)} · استلام {details.rx??'—'} بايت · إرسال {details.tx??'—'} بايت</p></>}
          </section>}
        </>}
        <details className="hr-step"><summary>آخر عمليات البوابات</summary>{data.events.map((event,index)=>
          <p key={index}>{actions[event.action.slice(8).toLowerCase()]||event.action} · {new Date(event.createdAt).toLocaleString('ar')} · {event.status==='success'?'انتهت العملية':'يلزم التحقق'} <bdi>{event.description}</bdi></p>)}</details>
      </>}
    </div>
  </main>;
}
