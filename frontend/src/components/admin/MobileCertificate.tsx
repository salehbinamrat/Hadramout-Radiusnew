'use client'
import { requestId } from '@/lib/request-id';

import {useCallback,useEffect,useRef,useState} from 'react'
import {ShieldCheck, RefreshCw} from 'lucide-react'
import {ApiError} from '@/lib/api/client'
import {PORTALS,type PortalKey} from '@/lib/mobile-portal'
import {actionStyle,certificateRequest,clearPairings,MobilePairing,primaryStyle} from './MobilePairing'

const labels={install:'تجهيز شهادة الربط المحلي',renew:'تجديد شهادة الربط المحلي',rotate:'تحديث شهادة الربط',rollback:'استعادة الشهادة السابقة'}
type Change=keyof typeof labels
type Report={
  addresses?:string[];ip?:string;revision?:string;state:string;twoFactor?:boolean;version?:string;count?:number;
  starts?:number;expires?:number;days?:number;https?:boolean;lastCheck?:number;rollback?:boolean;previousIp?:string;
  roles?:Record<PortalKey,boolean>;console?:boolean;checks?:string[]
  operation?:{id:string;action:Change;state:string;code?:string;finished?:number}
}
const problems:Record<string,string>={
  UNCONFIGURED:'الشهادة المحلية غير مجهزة. اختر عنوان الخادم لتجهيزها.',
  IP_CHANGED:'تغير عنوان الخادم المحلي وتحتاج شهادة الربط إلى تحديث.',
  ADDRESS:'لا يوجد عنوان محلي صالح للاختيار. تحقق من اتصال الخادم بالشبكة المحلية.',
  EXPIRED:'انتهت صلاحية شهادة الخادم. جدّد الشهادة وأعد ربط الهواتف.',
  CLOCK:'تحقق من وقت الخادم قبل تجهيز الشهادة.',
  PERMISSIONS:'تعذّر التحقق من ملكية ملفات الشهادة. اطلب مراجعة التثبيت.',
  FILES:'ملفات الشهادة الافتراضية غير متاحة. تحقق من تجهيز خدمة HTTPS.',
  CUSTOM:'الشهادة مخصصة أو مشتركة مع نطاق آخر. أوقف النظام التغيير لحمايتها.',
  PAIR:'بيانات الربط غير صالحة. استعد الشهادة السابقة عند توفرها.',
  CHAIN:'تعذّر التحقق من جهة الإصدار. راجع الشهادة أو استعد النسخة السابقة.',
  KEY:'مفتاح الشهادة غير مطابق. أوقف النظام التطبيق.',
  NGINX:'تعذّر التحقق من إعداد خدمة الويب. اطلب مراجعة إعداد الخادم.',
  RELOAD:'فشلت إعادة تحميل خدمة الويب. تحقق من حالة الاستعادة.',
  MISMATCH:'الشهادة التي يقدمها الخادم لا تطابق شهادة الربط. تحقق من العنوان والاستعادة.',
  HTTPS:'تعذّر الوصول المشفّر إلى الخادم. راجع الاتصال وأعد الفحص.',
  API:'لم تستجب واجهة التطبيقات بصورة متوافقة. تحقق من جاهزية النظام وقاعدة البيانات.',
  API_LIMIT:'تكرر الفحص خلال فترة قصيرة. انتظر قبل إعادة المحاولة.',
  ROLES:'إصدار واجهة التطبيقات غير متوافق. تحقق من اكتمال التحديث.',
  BUSY:'توجد عملية جارية على الخادم. سيُحدّث العرض تلقائيًا.',
  STALE:'تغيّرت بيانات الخادم. حدّث الحالة وراجع العنوان.',
  RECOVERY:'حالة حرجة. تعذّرت الاستعادة الكاملة. استخدم قناة الإدارة المستقلة واطلب فحص الخادم.',
  NO_BACKUP:'النسخة السابقة غير صالحة للاستخدام على هذا العنوان.',
}
function date(value?:number){
  return value? new Date(value*1000).toLocaleString('ar-YE-u-nu-latn',{timeZone:'Asia/Aden',dateStyle:'medium',timeStyle:'short'}):'لم يُفحص بعد'
}
const field='block mt-1 min-h-11 w-full rounded-lg border border-border bg-card px-3 text-foreground'
function summary(data:Report){
  const {state,operation}=data
  if(state==='BUSY')return problems.BUSY
  if(operation?.state==='CRITICAL')return problems.RECOVERY
  if(state==='VALID'&&data.https){
    if(!data.roles)return 'الشهادة صالحة. افحص جاهزية التطبيقات.'
    return Object.values(data.roles).every(Boolean)?'الشهادة صالحة والربط جاهز':'الشهادة صالحة. راجع إعدادات الدخول للتطبيقات أدناه.'
  }
  if(state==='EXPIRING'&&data.https)return 'الشهادة صالحة وتقترب من الانتهاء.'
  return problems[state]||'تعذر التحقق من الشهادة. أعد الفحص.'
}
function operationMessage(op:Report['operation']){
  if(!op)return ''
  if(op.state==='RUNNING')return 'جارٍ تنفيذ العملية على الخادم…'
  if(op.state==='CRITICAL')return problems.RECOVERY
  if(op.state==='FAILED'&&(op.code==='EXPIRED'||op.code==='IP_CHANGED'))
    return 'لم يكتمل التغيير. لا تستخدم بيانات الربط السابقة. تحقق من العنوان وأعد المحاولة عبر قناة إدارة موثوقة.'
  if(op.state!=='SUCCESS')return (problems[op.code||'']||'تعذّر إكمال العملية.')+(op.state==='RESTORED'?' استعاد الخادم الشهادة السابقة وتحقق منها.':'')
  if(op.action==='rollback')return 'تمت استعادة الشهادة السابقة. استخدم بيانات الثقة المطابقة لها.'
  return (op.action==='install'?'تم تجهيز شهادة الربط المحلي بنجاح.':'تم تحديث الشهادة. تغيّرت البصمة ويلزم إعادة ربط الهواتف.')+' اطلب رمزًا جديدًا لكل تطبيق.'
}

export function MobileCertificate(){
  const [report,setReport]=useState<Report>()
  const [choice,setChoice]=useState('')
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [pending,setPending]=useState<string>()
  const [confirm,setConfirm]=useState<Change>()
  const [role,setRole]=useState<PortalKey>()
  const [trusted,setTrusted]=useState(false)
  const serial=useRef(0)
  const awaiting=useRef<string|undefined>(undefined)
  const check=useCallback(async(action='status',address?:string)=>{
    const n=++serial.current
    setBusy(true);setMessage('')
    try{
      const info=await certificateRequest<Report>(action,action==='status'?undefined:{address})
      if(n!==serial.current)return
      setReport(info)
      const ips=info.addresses||[]
      setChoice(current=>ips.includes(current)?current:info.ip&&ips.includes(info.ip)?info.ip:ips.length===1?ips[0]:'')
      if(!info.https)setRole(undefined)
      if(awaiting.current&&info.state!=='BUSY'&&info.operation?.state!=='RUNNING'){
        if(awaiting.current!==info.operation?.id)setMessage('تعذر تأكيد الطلب. راجع آخر عملية والشهادة الحالية قبل إعادة المحاولة.')
        awaiting.current=undefined
        setPending(undefined)
      }
      return info
    }catch(e){
      if(n===serial.current){
        setReport(undefined);setRole(undefined);setPending(undefined)
        setMessage(e instanceof ApiError?e.message:'انقطع الاتصال. تحقق من حالة العملية قبل إعادة المحاولة.')
      }
    }finally{if(n===serial.current)setBusy(false)}
  },[])
  useEffect(()=>{void check()},[check])
  const waiting=!!pending||report?.state==='BUSY'||report?.operation?.state==='RUNNING'
  useEffect(()=>{
    if(!waiting||busy)return
    const timer=setTimeout(()=>void check(),2500)
    return ()=>clearTimeout(timer)
  },[busy,waiting,check,report])
  useEffect(()=>{
    function hide(){if(document.hidden){setRole(undefined);setConfirm(undefined);setTrusted(false)}}
    document.addEventListener('visibilitychange',hide)
    return ()=>document.removeEventListener('visibilitychange',hide)
  },[])
  const ips=report?.addresses||[]
  const ok=report?.operation?.state!=='CRITICAL'&&report?.https&&['VALID','EXPIRING'].includes(report.state)
  const state=report?.state
  const possible=state==='UNCONFIGURED'||state==='EXPIRED'||state==='IP_CHANGED'||ok
  const action:Change=state==='UNCONFIGURED'?'install':report?.ip!==choice?'rotate':'renew'
  const preview=async(target:Change)=>{
    setRole(undefined);setTrusted(false)
    const latest=await check('preflight',target==='rollback'?undefined:choice)
    if(!latest)return
    if(latest.revision!==report?.revision||latest.state!==state||
      (target==='rollback'?!latest.rollback:!latest.addresses?.includes(choice))){
      setMessage('تغيرت نتيجة الفحص. راجع الحالة قبل التأكيد.');return
    }
    setConfirm(target)
  }
  async function submit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(!confirm||!trusted||!report||busy)return
    if(location.protocol!=='https:'||!crypto.randomUUID){
      setMessage('افتح لوحة الإدارة عبر قناة HTTPS موثوقة قبل إدخال بيانات التحقق.');return
    }
    const id=requestId()
    const form=new FormData(e.currentTarget)
    e.currentTarget.reset()
    setRole(undefined);clearPairings();setConfirm(undefined);setTrusted(false)
    setMessage('');setBusy(true)
    try{
      const response=await certificateRequest<Report>(confirm,{revision:report.revision,id,
        address:confirm==='rollback'?undefined:choice,password:form.get('password'),otp:form.get('otp')||undefined})
      if(response.operation?.id===id){awaiting.current=id;setPending(id)}
      else setMessage('تعذّر تأكيد الطلب. حدّث الحالة قبل إعادة المحاولة.')
    }catch(e){
      if(e instanceof ApiError)setMessage(e.message)
      else {awaiting.current=id;setPending(id);setMessage('انقطع الاتصال أثناء التبديل. أعد فتح اللوحة للتحقق من النتيجة.')}
    }finally{setBusy(false)}
  }
  const color=waiting?'text-blue-600 dark:text-blue-300':state==='EXPIRING'?'text-yellow-800 dark:text-yellow-300':
    state==='IP_CHANGED'?'text-orange-700 dark:text-orange-300':ok?'text-emerald-700 dark:text-emerald-300':
    state==='UNCONFIGURED'||!report?'text-muted-foreground':'text-red-700 dark:text-red-300'
  return <section dir="rtl" className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4 text-sm text-foreground sm:p-6" aria-busy={busy||waiting}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-lg font-bold"><ShieldCheck size={23}/>إدارة شهادة الربط المحلي</h2>
      <button type="button" className={actionStyle} disabled={busy||!!confirm} onClick={()=>void check()}><RefreshCw size={16}/>تحديث الحالة</button>
    </div>
    <p className={'font-bold '+color} role="status">{waiting?problems.BUSY:report?summary(report):busy?'جارٍ فحص خدمة الربط…':''}</p>
    {message&&<p role="alert">{message}</p>}
    {waiting&&<p>يستمر التنفيذ على الخادم عند إغلاق الصفحة. إذا انقطع الاتصال، افتح اللوحة مجددًا من قناة موثوقة.</p>}
    {report&&!waiting&&<>
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-muted/50 p-3 md:grid-cols-3">
        {[
          ['خدمة إدارة الشهادة','متاحة'],['العنوان المرتبط',report.ip],['عنوان الخادم الحالي',ips.join('، ')||'لم يُكتشف عنوان'],['الاتصال المشفّر',report.https?'تم التحقق':'لم يُتحقق منه'],
          ['تاريخ الإصدار',report.ip&&date(report.starts)],['تاريخ الانتهاء',report.ip&&date(report.expires)],
          ['المدة المتبقية',report.ip&&report.days!==undefined?report.days+' يوم':null],
          ['آخر فحص ناجح',date(report.lastCheck)],['إصدار النظام',report.version],['التطبيقات المدعومة',report.count]
        ].map(([title,value])=>value!=null&&<div key={title}><dt className="text-xs text-muted-foreground">{title}</dt><dd className="mt-1 break-words font-semibold"><bdi>{value}</bdi></dd></div>)}
      </dl>
      {report.operation?.finished&&<p className="rounded-lg border border-border p-3" role="status">آخر عملية · {date(report.operation.finished)}<br/>{operationMessage(report.operation)}</p>}
      {confirm?<form className="space-y-3 rounded-xl border border-orange-400 p-4" onSubmit={submit}>
        <h3 className="font-bold">{labels[confirm]}</h3>
        <p>العنوان بعد التغيير <bdi>{confirm==='rollback'?report.previousIp||'شهادة التثبيت الأصلية':choice}</bdi>. {report.ip?'الانتهاء الحالي '+date(report.expires)+'. ':''}{confirm!=='rollback'&&'صلاحية الشهادة الجديدة 365 يومًا.'}</p>
        <p>قد ينقطع اتصال اللوحة مؤقتًا. تتغير الثقة ويلزم إعادة ربط الهواتف. يحاول الخادم استعادة الحالة السابقة عند الفشل، وقد تكون الشهادة السابقة منتهية أو مرتبطة بعنوان قديم.</p>
        <p>{report.console?'تتوفر البصمة على شاشة الخادم المحلية عبر Alt + F8.':'تأكّد من توفر قناة إدارة مستقلة موثوقة قبل المتابعة.'}</p>
        <label className="flex gap-2"><input type="checkbox" checked={trusted} required onChange={e=>setTrusted(e.target.checked)}/>تحققت من هوية قناة الإدارة ولدي وسيلة وصول مستقلة</label>
        {trusted&&(location.protocol==='https:'?<>
          <label className="block">كلمة مرور المشرف<input className={field} type="password" autoComplete="current-password" name="password" maxLength={256} required/></label>
          {report.twoFactor&&<label className="block">رمز تطبيق التحقق<input className={field} name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required/></label>}
          <button className={primaryStyle} type="submit" disabled={busy}>تأكيد العملية</button>
        </>:<p role="alert">افتح لوحة الإدارة عبر HTTPS موثوق لإتمام التحقق.</p>)}
        <button className={actionStyle+' ms-2'} type="button" onClick={()=>setConfirm(undefined)}>إلغاء</button>
      </form>:<>
        {ips.length>1&&possible&&<label className="block">عنوان الخادم المحلي<select className={field} dir="ltr" value={choice} onChange={e=>{setChoice(e.target.value);setRole(undefined)}}>
          <option value="">اختر العنوان</option>{ips.map(ip=><option key={ip}>{ip}</option>)}
        </select></label>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className={actionStyle} onClick={()=>void check(ok?'verify':'preflight',ok?undefined:choice||undefined)}>فحص جاهزية الربط</button>
          {possible&&choice&&(action!=='renew'||state!=='VALID')&&<button type="button" className={primaryStyle} disabled={busy} onClick={()=>preview(action)}>{labels[action]}</button>}
        </div>
        {ok&&report.roles&&<div className="space-y-2"><p>نتيجة فحص واجهة التطبيقات وقاعدة البيانات · {date(report.lastCheck)}. لم يُختبر تسجيل الدخول.</p>
          <div className="flex flex-wrap gap-2">{Object.entries(report.roles).map(([key,ready])=><span key={key} className="rounded-lg bg-muted px-3 py-2">{PORTALS[key as PortalKey].label} · {ready?'جاهز':'إعداد الدخول غير مكتمل'}</span>)}</div></div>}
        {ok&&choice===report.ip&&<>
          <label className="block">اختر التطبيق لعرض رمز الربط<select className={field} value={role||''} onChange={e=>setRole(e.target.value as PortalKey)}>
            <option value="">اختر التطبيق</option>{Object.entries(PORTALS).map(([key,item])=><option key={key} value={key}>{item.label}</option>)}
          </select></label>
          {role&&<MobilePairing key={role+report.revision} portal={role} url={'https://'+choice} local revision={report.revision}/>}
        </>}
        {(report.rollback||state==='VALID')&&<details><summary className="cursor-pointer py-2 font-medium">خيارات متقدمة</summary>
          <div className="flex flex-wrap gap-2">
            {state==='VALID'&&choice===report.ip&&<button type="button" className={actionStyle} disabled={busy} onClick={()=>preview('renew')}>{labels.renew}</button>}
            {report.rollback&&<button type="button" className={actionStyle} disabled={busy} onClick={()=>preview('rollback')}>{labels.rollback}</button>}
          </div>
        </details>}
      </>}
    </>}
  </section>
}
