export type TransportReport={
  version?:string|null;dellVersion?:string|null;recoverySupported?:boolean;recovery?:number|null;dellRecovery?:number|null;rx:number|null;tx:number|null;age:number|null;dellAge:number|null;
  ppp?:boolean;routes:boolean;firewall:boolean;pending:boolean
};
export type GatewayCheck={
  fault?:string|null;gateway:TransportReport|null;observedAt:string;readOnly:boolean;apiPermitted:boolean;apiExpected:boolean;
  apiChecked:boolean;apiReachable:boolean;transportReady:boolean;returnRouteReady:boolean;
  handshakeAgeSec:number|null;actuallyConnected:boolean;radiusEnabled:boolean;radiusValidated:boolean;
  accountingReceivedAt:string|null
};

export function recent(at:string|null,seconds:number|null,now:number){
  const elapsed=now-Date.parse(at||'');
  return elapsed>=0 && seconds!==null && Number.isSafeInteger(seconds) && seconds>=0 && elapsed+seconds*1000<=180000;
}

function diagnosis(c:GatewayCheck){
  const g=c.gateway;
  if(!g){
    switch(c.fault){
      case 'FIREWALL_DRIFT': return 'تغيّرت قواعد العزل خارج النظام. أوقف التعديل واطلب مراجعة القواعد قبل إعادة الربط.';
      case 'ROUTE_CONFLICT': return 'تعارض مسار أو تعذّر إثبات طريق العودة. راجع تخصيص العنوان قبل إعادة الربط.';
      case 'FORWARD_DISABLED': return 'تمرير الحزم معطّل على البوابة. يلزم مراجعة تجهيزها.';
      case 'RECOVERY_REQUIRED': return 'توجد عملية لم تكتمل. راجع المعاينة وحالة الاسترداد لهذا الموقع.';
      case 'PERSISTENCE': return 'لم يثبت توافق الإعداد المحفوظ مع النفق. راجع ملف الواجهة دون استبدال النظراء.';
      case 'PEER_CONFLICT': return 'تعارضت هوية النظير أو عناوينه. طابق المفتاح العام وعنوان الموقع.';
      case 'IDENTITY': return 'لم تُثبت هوية أحد الطرفين. تحقّق من الاقتران قبل متابعة الفحص.';
      case 'BUSY': return 'هناك عملية جارية. أعد الفحص بعد انتهائها.';
      case 'HELPER_NOT_INSTALLED': return 'مساعد الخادم غير متاح. راجع اكتمال تثبيت النظام.';
      default: return 'تعذّر الحصول على حالة البوابة. افحص الوكيل واتصال Dell.';
    }
  }
  if(g.pending)return 'توجد عملية معلّقة. راجع الاسترداد قبل المتابعة.';
  if(g.dellAge===null||g.dellAge>180)return 'مصافحة Dell غير متوفرة أو قديمة. افحص نفق الخادم مع البوابة.';
  if(g.ppp===false)return 'لم يثبت اتصال PPP للموقع. راجع تفعيل النفق وعنوانه الثابت وحماية IPsec.';
  if(g.ppp===undefined&&(g.age===null||g.age>180))return 'مصافحة الموقع غير متوفرة أو قديمة. راجع تشغيل النفق لدى الفني.';
  if(!g.routes)return 'راجع مسارات الذهاب والعودة على الطرفين.';
  if(!c.readOnly&&!g.firewall)return 'لم تثبت قواعد العزل على الطرفين.';
  if(!c.transportReady||!c.returnRouteReady)return 'لم يثبت مسار الإدارة. راجع هوية النظير والنفق.';
  if(!c.apiPermitted)return 'اقتصر الفحص على النفق. يتطلب فحص النظير القائم RouterOS v7 مباشرًا مع API-SSL على 8729.';
  if(!c.apiExpected)return 'أضف بيانات حساب الإدارة المحدود ثم أعد الفحص.';
  if(!c.apiChecked)return 'لم تُرسل بيانات الدخول. راجع تطابق عنوان الراوتر وهويته ومنفذه.';
  if(!c.apiReachable||!c.actuallyConnected)return 'تعذّرت المصادقة. راجع الحساب وشهادة الاتصال وهوية الراوتر.';
  if(c.radiusEnabled&&!c.radiusValidated)return 'ثبت اتصال الإدارة. انتظر وصول محاسبة جديدة من هذا الراوتر بعد نجاح المزامنة ثم أعد الفحص.';
  return c.radiusValidated?'ثبت الاتصال ووصول المحاسبة. تحقّق من دخول البطاقة والفصل باختبار مستقل.':'ثبت اتصال الإدارة وقت الفحص.';
}

const quantity=(value:unknown,unit='')=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value+unit:'غير متوفر';
const instant=(value:string|null)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():'لا يوجد';
const result=(ok:boolean)=>ok?'مؤكد':'غير مثبت';

export function GatewayEvidence({checks:c,slot,now}:{checks:GatewayCheck;slot:number;now:number}){
  const g=c.gateway;
  const expired=c.actuallyConnected&&!recent(c.observedAt,c.handshakeAgeSec,now);
  const note=diagnosis(c);
  const rows=[
    g?.ppp===undefined?['مصافحة الموقع',quantity(g?.age,' ث')]:['اتصال PPP',result(g.ppp)],['مصافحة Dell',quantity(g?.dellAge,' ث')],
    ['مسار العودة',result(c.returnRouteReady)],['قواعد العزل',c.readOnly?'خارج الإدارة':result(g?.firewall===true)],
    ['مصادقة API',c.apiChecked?result(c.apiReachable):'لم تُجرَ'],
    ['وصول المحاسبة',c.radiusEnabled?result(c.radiusValidated):'غير مفعّلة'],
    ['استلام',quantity(g?.rx,' بايت')],['إرسال',quantity(g?.tx,' بايت')]
  ];
  function download(){
    // Explicit fields only. Never serialize the API payload, addresses, keys or labels.
    const text=['حضرموت راديوس · نتيجة الفحص · الموقع رقم '+quantity(slot),
      'وقت الفحص UTC  '+instant(c.observedAt),c.readOnly?'للقراءة فقط':'موقع مُدار',note,
      ...rows.map(row=>row.join(' — ')),'آخر إيصال مقبول UTC  '+instant(c.accountingReceivedAt)].join('\n');
    const url=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='radius-site-check.txt';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  return <div className="hr-snippet-card hr-evidence" aria-live="polite">
    <h4>نتيجة الفحص · {new Date(c.observedAt).toLocaleString('ar')}</h4>
    {c.readOnly&&<small>فحص للقراءة فقط. لم تتغير إعدادات النظير أو الصلاحيات.</small>}
    <div className={!expired&&c.actuallyConnected&&(!c.radiusEnabled||c.radiusValidated)?'hr-good':'hr-warning'}>
      {expired?'انتهت صلاحية الفحص. أعد التحقق قبل المتابعة.':note}
    </div>
    <div className="hr-status-grid">{rows.map(([key,value])=><div key={key} className="hr-status-box">
      <small>{key}</small><strong>{value}</strong></div>)}</div>
    {c.accountingReceivedAt&&<small>آخر إيصال محاسبة مقبول عند الفحص · {new Date(c.accountingReceivedAt).toLocaleString('ar')}</small>}
    <button onClick={download}>تنزيل تقرير الفحص</button>
    <small>التقرير يعرض لحظة الفحص فقط ويستبعد أسماء المواقع والعناوين وبيانات الدخول والمفاتيح.</small>
  </div>;
}


export function AgentHealth({info,at,now}:{info:TransportReport;at:number;now:number}){
  const unknown=info.recovery==null||info.dellRecovery==null;
  const failed=Number(info.recovery)>0||Number(info.dellRecovery)>0;
  const warning=failed?'تعذّرت استعادة بعض المواقع. افحص كل موقع متأثر قبل إعادة الربط. لا تستبدل قواعد خارج إدارة النظام.':
    unknown?'بيانات الاستعادة غير مكتملة. راجع إصدار الوكيل ومساعد الخادم.':
    !info.dellVersion||!info.version?'لم يصل إصدار الطرفين. تحقّق من تجهيز المساعد والوكيل قبل التجربة.':
    !info.recoverySupported?'لم يتأكد دعم الاستعادة على الطرفين. راجع توافق الإصدارين قبل التجربة.':
    !recent(new Date(at).toISOString(),info.age,now)?'مصافحة البوابة قديمة أو غير متاحة. أعد فحص الوكيل قبل الربط.':
    !recent(new Date(at).toISOString(),info.dellAge,now)?'مصافحة الخادم قديمة أو غير متاحة. تحقّق من النفق وإصدار مساعد الخادم.':'';
  return <div className="hr-snippet-card hr-evidence" role="status">
    <h4>استجابة الوكيل · {new Date(at).toLocaleTimeString('ar')}</h4>
    <div className={warning?'hr-warning':'hr-good'}>
      {warning||'ردّ الوكيل ولم يسجّل تعثّرًا في الاستعادة.'}
    </div>
    <small>حالات الاستعادة غير المحسومة على هذه البوابة فقط</small>
    <div className="hr-status-grid">
      <div className="hr-status-box"><small>على Dell</small><strong>{quantity(info.dellRecovery)}</strong></div>
      <div className="hr-status-box"><small>على البوابة</small><strong>{quantity(info.recovery)}</strong></div>
      <div className="hr-status-box"><small>عمر مصافحة الخادم</small><strong>{quantity(info.dellAge,' ث')}</strong></div>
      <div className="hr-status-box"><small>عمر المصافحة عند الفحص</small><strong>{quantity(info.age,' ث')}</strong></div>
      <div className="hr-status-box"><small>إصدار مساعد Dell</small><strong>{info.dellVersion||'غير متوفر'}</strong></div>
      <div className="hr-status-box"><small>إصدار الوكيل</small><strong>{info.version||'غير متوفر'}</strong></div>
    </div>
    <small>{info.rx!=null&&info.tx!=null&&<>استلام {quantity(info.rx,' بايت')} · إرسال {quantity(info.tx,' بايت')}. </>}تحقّق من اتصال كل موقع بشكل مستقل.</small>
  </div>;
}

export type HostSetup={
  helper:boolean;host:boolean;dellVersion:string|null;tools:{wg:boolean;ip:boolean;nft:boolean}|null;
  vault:boolean;enrollment:boolean;complete:boolean;
};

export function HostSetupReport({setup}:{setup:HostSetup & {started:number}}){
  const tools=setup.tools;
  const missing=tools?(['wg','ip','nft'] as const).filter(name=>!tools[name]):[];
  const rows=[
    ['مساعد Dell',setup.helper?setup.dellVersion:'يلزم التحقق من التثبيت أو الإصدار'],
    ['دور الخادم',setup.host?'خادم Dell الهجين':'غير مؤكّد'],
    ['أدوات الشبكة',!tools?'تعذّر الفحص':missing.length?'ينقص الخادم '+missing.join('، '):'wg · ip · nft'],
    ['مفتاح التشفير المخصص',setup.vault?'مضبوط':'يلزم إعداد آمن'],
    ['التسجيل بالسكربت',setup.enrollment?'الإعداد المحلي مكتمل':'راجع إعداد نطاق التسجيل'],
    ['بداية الفحص بتوقيت جهازك',new Date(setup.started).toLocaleString('ar',{dateStyle:'short',timeStyle:'short'})],
  ];
  return <section className="hr-step" aria-label="نتيجة فحص الخادم" role="region">
    <p role="status" className={setup.complete?'hr-good':'hr-warning'}>
      {setup.complete?'اكتملت متطلبات الخادم المحلية للسكربت':'تجهيز الخادم للسكربت غير مكتمل'}
    </p>
    <div className="hr-status-grid">
      {rows.map(([name,value])=><div key={name} className="hr-status-box"><small>{name}</small><strong>{value}</strong></div>)}
    </div>
    {(!setup.host||!setup.helper||!tools||missing.length>0)&&<p>اطلب مراجعة حزمة التثبيت المصرّح بها على Dell قبل الربط. أبقِ النفق القائم كما هو.</p>}
    {!setup.vault&&<p>راجع إعداد التشفير مع مسؤول الخادم. لا تستبدل المفتاح المستخدم لحفظ البيانات السابقة.</p>}
    {!setup.enrollment&&<p>يتطلب التسجيل الآلي نطاق HTTPS منفصلًا عن اللوحة وإعدادات جلسة صالحة. يظل التسجيل بالمفتاح العام متاحًا عند استيفاء بقية المتطلبات.</p>}
    <small>هذا فحص محلي عند الطلب. لم يُختبر الوصول العام وشهادة التسجيل أو اتصال البوابة والراوتر أو RADIUS.</small>
  </section>;
}
