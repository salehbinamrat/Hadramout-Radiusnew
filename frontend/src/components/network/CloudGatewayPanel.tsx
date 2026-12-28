'use client';

import {useEffect,useRef,useState} from 'react';
import {defaults,inspectReport,planGateway,type Gateway,type Site,type Template} from '../../lib/cloud-gateway';
import {CloudReadiness} from './CloudReadiness';
import {CloudHealth} from './CloudHealth';
import {normalizeAddress} from '../../lib/lightsail-pair';
import {LightsailPair} from './LightsailPair';
import {RemoteSiteWizard} from './RemoteSiteWizard';
import './cloud-gateway.css';

const message=(error:unknown)=>error instanceof Error?error.message:'تعذّر إعداد الخطة.';
function download(file:string,text:string){
  const link=document.createElement('a');
  const url=URL.createObjectURL(new Blob([text+'\n'],{type:'text/plain;charset=utf-8'}));
  link.href=url;
  link.download=file;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function Report({devices,side}:{devices:Template[];side?:string}){
  const [data,setData]=useState('');
  const [error,setError]=useState('');
  const [now,setNow]=useState(0);
  const sequence=useRef(0);
  useEffect(()=>{
    if(!data)return;
    const tick=setInterval(()=>setNow(Math.floor(Date.now()/1000)),10000);
    return ()=>clearInterval(tick);
  },[data]);
  async function open(file?:File){
    const token=++sequence.current;
    setData('');setError('');
    if(!file)return;
    if(!file.size||file.size>65536){setError('اختر تقرير JSON غير فارغ حتى 64 كيلوبايت.');return;}
    try {
      const text=await file.text();
      const at=Math.floor(Date.now()/1000);
      inspectReport(text,devices,at);
      if(token===sequence.current){setNow(at);setData(text);}
    }catch(e){if(token===sequence.current)setError(message(e));}
  }
  let report,problem=error;
  if(data)try{report=inspectReport(data,devices,now);}catch(e){problem=message(e);}
  return <div className="hr-step">
    {side?<h4>{side}</h4>:<h3><span>٤</span> قراءة تقرير Linux</h3>}
    {!side&&<><p>شغّل الفحص محليًا بعد إعداد النفق. استورد التقرير خلال خمس دقائق. لا تُدخل ملف الإعداد أو المفاتيح.</p>
    <code dir="ltr">sudo python3 -I radiusplus-gateway.py check hrwg &gt; report.json</code>
    <details>
      <summary>كيف أراجع تبديل مفتاح موقع أو سحبه؟</summary>
      <p>شغّل المقارنة على البوابة قبل التغيير المأذون. استبدل العنوان بعنوان النظير. استخدم rotate للتبديل أو revoke للسحب. الأداة تقرأ الحالة فقط.</p>
      <code dir="ltr">sudo python3 -I radiusplus-gateway.py review hrwg rotate 10.242.31.3 &gt; change.json</code>
      <p>بعد التغيير اختبر الاتصال من مسار مستقل ثم اضغط إدخال في الطرفية. استورد التقرير مع الخطة المحدّثة خلال خمس دقائق.</p>
    </details></>}
    <label className="hr-button hr-import">اختيار تقرير JSON
      <input type="file" aria-label={side?'تقرير '+side:undefined} accept=".json,application/json" onChange={e=>{void open(e.target.files?.[0]);e.target.value='';}}/>
    </label>
    {problem&&<p role="alert" className="hr-warning">{problem}</p>}
    {report?<div role="status" className={report.healthy?'hr-good':'hr-warning'}>
      <strong>{report.name} · {report.healthy?'مؤشرات النفق متطابقة':'تحتاج المؤشرات إلى مراجعة'}</strong>
      <p>وقت التقرير {new Date(report.at*1000).toLocaleTimeString('ar-YE',{timeZone:'Asia/Aden'})} · مصافحة خلال ٣ دقائق {report.recent} من {report.total} · بيانات بالاتجاهين في العدادات {report.active} من {report.total}</p>
      <p>مجموعات عناوين ناقصة {report.missing} · إضافية أو مختلفة {report.extra}</p>
      {report.change&&<>
        <p>{report.change.mode==='rotate'?'رصد الفحص تبديل النظير ومصافحة جديدة':'رصد الفحص إزالة النظير من WireGuard'} · <bdi dir="ltr">{report.change.allowed.join(', ')}</bdi></p>
        {report.change.routeStatus==='present'&&<p>ما زال مسار عبر النفق يشمل عنوانًا مسحوبًا. راجع جداول توجيه البوابة قبل اعتماد العزل.</p>}
        {report.change.routeStatus==='unknown'&&<p>لم تُثبت إزالة المسارات. راجع جداول التوجيه محليًا وتحقق من إصدار أداة الفحص.</p>}
        {report.change.routeStatus==='clear'&&<p>لم يُرصد في جداول IPv4 مسار عبر هذه الواجهة لعناوين النظير المسحوب.</p>}
        <p>بقيت تعيينات بقية النظراء ثابتة في القراءتين. التقرير محلي غير موقّع. تحقّق بصورة مستقلة من هوية المفتاح المصرّح ومن رفض المفتاح السابق.</p>
      </>}
      {report.forwardingUnexpected&&<p>التمرير مفعّل على خادم AWS. راجع قواعد الجدار وتحقّق من عزل المواقع قبل اعتماد الربط.</p>}
      {report.forwardingMissing&&<p>التمرير بين الواجهات متوقف. راجع سياسة العبور للمواقع البعيدة قبل تفعيله.</p>}
      <p>هذه لقطة لحالة النفق. يلزم اختبار المصادقة والمحاسبة والفصل بصورة مستقلة.</p>
    </div>:!problem&&<p>لم يُستورد تقرير. حالة الربط غير معروفة.</p>}
  </div>;
}
export function CloudGatewayPanel({initialHost='',expanded=false,initialPair=false}:{initialHost?:string;expanded?:boolean;initialPair?:boolean}){
  const [form,setForm]=useState<Gateway>({...defaults,host:initialHost});
  const [mode,setMode]=useState<'planner'|'pair'|'remote'|'check'>(initialPair?'pair':'planner');
  const [chosen,setChosen]=useState('hub');
  const [reviewed,setReviewed]=useState(false);
  const [revision,setRevision]=useState(0);
  const [reveal,setReveal]=useState(false);
  const change=(patch:Partial<Gateway>)=>{
    setForm({...form,...patch});setReviewed(false);setRevision(v=>v+1);setReveal(false);
  };
  const update=(i:number,patch:Partial<Site>)=>change({sites:form.sites.map((s,j)=>i===j?{...s,...patch}:s)});
  const add=(kind:Site['kind'])=>{
    let n=3;
    while(form.sites.some(s=>s.slot===String(n)))n++;
    change({sites:[...form.sites,{slot:String(n),kind,nas:''}]});
  };
  let devices:Template[]=[],problem='';
  try{devices=planGateway(form);}catch(e){problem=message(e);}
  const aws=form.hosting==='aws';
  const radiusIndex=aws?0:1;
  const current=devices.find(item=>item.id===chosen)??devices[0];
  const field=(key:keyof Omit<Gateway,'sites'|'hosting'>,label:string,hint:string)=>
    <label>{label}<input dir="ltr" autoComplete="off" spellCheck={false} placeholder={hint} value={form[key]}
      maxLength={key==='existing'?2048:32} onChange={e=>change({[key]:normalizeAddress(e.target.value)})}/></label>;
  return <details className="hr-gateway" dir="rtl" open={expanded||undefined}>
    <summary><span className="hr-icon" aria-hidden="true">⇄</span><span><b>ربط بوابة VPS مستقلة</b>
      <small>WireGuard للمواقع مع راديوس محلي أو سحابي</small></span><span className="hr-badge">تخطيط محلي</span></summary>
    <div className="hr-inner">
      <a className="hr-button" href="/admin/network/gateways">إدارة البوابات السحابية · ربط راوتر من الجوال</a>
      <div className="hr-modes" role="group" aria-label="طريقة ربط البوابة">
        <button type="button" aria-pressed={mode==='planner'} onClick={()=>setMode('planner')}>بوابة ومواقع بعيدة</button>
        <button type="button" dir="ltr" aria-pressed={mode==='pair'} onClick={()=>setMode('pair')}>AWS Lightsail + Dell</button>
        <button type="button" aria-pressed={mode==='remote'} onClick={()=>setMode('remote')}>إضافة موقع بعيد</button>
        <button type="button" aria-pressed={mode==='check'} onClick={()=>setMode('check')}>مراجعة التشغيل السحابي</button>
      </div>
      {mode==='check'&&<><CloudHealth/><CloudReadiness/></>}
      {mode==='pair'&&<LightsailPair initialHost={initialHost} download={download} Report={Report}/>}
      {mode==='remote'&&<RemoteSiteWizard initialHost={initialHost}/>}
      <div hidden={mode!=='planner'}>
      <label>استضافة راديوس<select value={form.hosting??'gateway'} onChange={e=>{
        setChosen('hub');
        change({hosting:e.target.value==='aws'?'aws':'gateway'});
      }}>
        <option value="gateway">خادم محلي عبر بوابة VPS</option>
        <option value="aws">AWS فقط دون خادم محلي</option>
      </select></label>
      <p>{aws?'يستضيف AWS راديوس وقاعدة البيانات. اعزل المواقع عن بعضها ولا تسمح بالتمرير بينها.':'يبقى راديوس على الـMini PC.'} لا تغيّر هذه الأداة إعدادات الخادم أو الراوتر، ولا تحفظ مدخلاتك بعد مغادرة الصفحة.</p>
      {!expanded&&<a className="hr-link" rel="noreferrer" target="_blank" href="https://github.com/salehbinamrat/Hadramout-Radiusnew/blob/main/docs/RADIUSPLUS-CLOUD-GATEWAY-AR.md">دليل الإعداد وأداة الفحص على GitHub ↗</a>}
      <div className="hr-path" dir="ltr"><b>{aws?'AWS':'VPS'}<small>{devices[0]?.ip??'—'}</small></b><span>⇄</span>
        {!aws&&<><b>Mini PC<small>{devices[1]?.ip??'—'}</small></b><span>⇄</span></>}<b>RADIUS<small>UDP 1812 / 1813</small></b></div>
      <div className="hr-step">
        <h3><span>١</span> عناوين البوابة</h3>
        <div className="hr-grid">
          {field('host','عنوان IPv4 العام الثابت','IPv4')}
          {field('port','منفذ WireGuard ‏(UDP)','51820')}
          {field('subnet','شبكة النفق الخاصة /24','10.242.31.0/24')}
          {field('existing','الشبكات الحالية لفحص التداخل','192.168.0.0/16, 172.20.0.0/16')}
        </div>
        <p>الشبكة والمنفذ مقترحان. أدخل نطاقات LAN وVPN والشبكات السحابية الفعلية بفواصل. لا تفحص الأداة الشبكات تلقائيًا.</p>
      </div>
      <div className="hr-step">
        <h3><span>٢</span> المواقع البعيدة <small>{form.sites.length}</small></h3>
        <p>{!aws&&'اترك القائمة فارغة للربط الأول أو لراوتر محلي على شبكة الـMini PC. '}أضف موقعًا لكل راوتر بعيد له مسار مستقل.</p>
        {form.sites.map((site,i)=><div key={i} className="hr-site">
          <label>رقم الموقع<input dir="ltr" inputMode="numeric" maxLength={3} value={site.slot} onChange={e=>update(i,{slot:normalizeAddress(e.target.value)})}/></label>
          <label>الطرف البعيد<select value={site.kind} onChange={e=>update(i,{kind:e.target.value as Site['kind'],nas:''})}>
            <option value="v7">RouterOS مع WireGuard مباشر</option>
            <option value="relay">أي إصدار RouterOS عبر Linux</option>
          </select></label>
          {site.kind==='relay'?<label>عنوان مصدر NAS في الموقع<input dir="ltr" autoComplete="off" maxLength={15} placeholder="192.168.7.1" value={site.nas} onChange={e=>update(i,{nas:normalizeAddress(e.target.value)})}/></label>:
            <p>المصدر هو عنوان الراوتر داخل النفق.</p>}
          <button type="button" aria-label={'إزالة الموقع '+(i+1)} onClick={()=>{setChosen('hub');change({sites:form.sites.filter((_,j)=>i!==j)});}}>إزالة</button>
        </div>)}
        <div className="hr-actions">
          <button disabled={form.sites.length>=252} type="button" onClick={()=>add('v7')}>+ راوتر WireGuard مباشر</button>
          <button disabled={form.sites.length>=252} type="button" onClick={()=>add('relay')}>+ موقع عبر وسيط Linux</button>
        </div>
        {form.sites.some(s=>s.kind==='relay')&&<div className="hr-info">يشغّل جهاز Linux في الموقع النفق. اضبط مسار عنوان راديوس داخل النفق عبر هذا الوسيط ومسار العودة إلى عنوان NAS، مع الحفاظ على مصدر الحزم.</div>}
      </div>
      <div className="hr-step">
        <h3><span>٣</span> مراجعة القوالب</h3>
        {problem?<p role="alert" className="hr-warning">{problem}</p>:current&&<>
          <div className="hr-info">وجّه طلبات الراوتر البعيد إلى <bdi>{devices[radiusIndex].ip}</bdi> داخل النفق. أبقِ منافذ راديوس والإدارة خارج الإنترنت العام.
          {aws?' اسمح بخدمة راديوس من المصادر المصرح بها داخل النفق فقط وتحقق من المحاسبة والفصل.':form.sites.length>0&&' اسمح بالتمرير بين كل موقع وراديوس فقط. تجنّب NAT بينهما وراجع مسار الرد ومنفذ الفصل الفعلي.'}</div>
          <label>اختر الجهاز<select value={current.id} onChange={e=>setChosen(e.target.value)}>
            {devices.map(d=><option key={d.id} value={d.id}>{d.name} · {d.ip}</option>)}
          </select></label>
          <p>{current.router?'يُنشأ الطرف على جهاز RouterOS الداعم لـWireGuard معطّلًا. راجع الأسماء والمسارات وتبادل المفاتيح العامة قبل التفعيل. لا تكرّر الأوامر.':
            'القالب غير جاهز للتشغيل. استبدل مواضع المفاتيح على الجهاز المقصود فقط. لا تُدخل مفتاحًا خاصًا هنا.'}</p>
          <pre dir="ltr">{current.text}</pre>
          <label className="hr-confirm"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>راجعت الشبكات والعناوين الفعلية وعدم تعارضها مع المسارات القائمة.</label>
          <div className="hr-actions">
            <button type="button" disabled={!reviewed} className="hr-primary" onClick={()=>download('hrwg-'+current.id+(current.router?'.rsc.txt':'.conf.txt'),current.text)}>تنزيل قالب الجهاز</button>
            <button type="button" disabled={!reviewed} onClick={()=>setReveal(!reveal)}>{reveal?'إخفاء جدول المواقع':'عرض جدول المواقع'}</button>
          </div>
          {reveal&&reviewed&&<div className="hr-info">{devices.map((d,i)=><p key={d.id}>{d.name} · <bdi>{d.ip}</bdi>
            {i>radiusIndex&&<> · مصدر NAS <bdi>{d.router?d.ip:form.sites[i-radiusIndex-1].nas}</bdi></>}</p>)}</div>}
        </>}
      </div>
      {current&&<Report key={revision} devices={devices}/>}
      </div>
    </div>
  </details>;
}
