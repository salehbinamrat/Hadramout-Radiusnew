export type TransportReport={
  version?:string|null;rx:number|null;tx:number|null;age:number|null;dellAge:number|null;
  routes:boolean;firewall:boolean;pending:boolean
};
export type GatewayCheck={
  gateway:TransportReport|null;observedAt:string;readOnly:boolean;apiPermitted:boolean;apiExpected:boolean;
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
  if(!g)return 'تعذّر الحصول على حالة البوابة. افحص الوكيل واتصال Dell.';
  if(g.pending)return 'توجد عملية معلّقة. راجع الاسترداد قبل المتابعة.';
  if(g.dellAge===null||g.dellAge>180)return 'مصافحة Dell غير متوفرة أو قديمة. افحص نفق الخادم مع البوابة.';
  if(g.age===null||g.age>180)return 'مصافحة الموقع غير متوفرة أو قديمة. راجع تشغيل النفق لدى الفني.';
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
    ['مصافحة الموقع',quantity(g?.age,' ث')],['مصافحة Dell',quantity(g?.dellAge,' ث')],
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
