'use client';

import { useState } from 'react';
import { apiAdmin } from '@/lib/api';

type Health = {
  scope: {isGlobal:boolean};
  checkedAt: string;
  resources?: {cpuCores:number; loadAvg1m:number; ramUsedPercent:number; disk?:{usedPercent:number}};
  services: {
    database: {status:string; latencyMs:number|null};
    freeradius: {status:string; activeSessionsTotal:number|null};
    backendApi: {version:string};
    backup?: {status?:string; createdAt?:string; encrypted?:boolean};
  };
  cloud?: {
    host?: {mode:string; radiusBound?:boolean|null; vaultReady?:boolean; localDatabase?:boolean; publicWeb:boolean; publicApi:boolean; certificateDays:number|null; interfaces:number};
    worker?: {status:string; startedAt:string};
    lastSync?: string;
  };
};

// Export only the displayed, allow-listed measurements. Never serialize the
// full health payload (it can contain router identities and backup paths).
function measurements(data:Health) {
  const {database,freeradius,backendApi,backup} = data.services;
  const {host,worker,lastSync} = data.cloud ?? {};
  const r = data.resources;
  const absent = 'غير متاح';
  const value = (n:number|null|undefined,unit='') => n==null ? absent : String(n)+unit;
  const state = (key?:string) => ({
    healthy:'سليم',critical:'حرج',unreachable:'غير متصل',degraded:'يحتاج مراجعة',
    success:'نجاح',completed:'مكتمل',failed:'فشل',error:'خطأ',running:'قيد التنفيذ',
  }[key?.toLowerCase() ?? ''] ?? absent);
  return {
    'وقت القراءة':data.checkedAt,
    'الوضع المحدد على الخادم':host?.mode==='aws'?'AWS فقط':host?.mode==='gateway'?'بوابة':host?.mode==='hybrid'?'هجين':'غير محدد',
    'إصدار الخادم':backendApi.version,
    'عنوان RADIUS الخاص على AWS':host?.mode!=='aws'?'خارج نطاق الفحص':host.radiusBound?'مضبوط على واجهة الخادم':'راجع عنوان الخدمة الخاص وواجهة النفق',
    'مفتاح حفظ بيانات الإدارة':host?.vaultReady==null?absent:host.vaultReady?'مفتاح مستقل مضبوط':'اضبط مفتاح التشفير المستقل قبل تسجيل الراوتر',
    'اتصال MariaDB':host?.localDatabase==null?absent:host.localDatabase?'على الخادم نفسه':'تحقق من مكان قاعدة البيانات واستقلالها عن الشبكة المحلية',
    'حمل الدقيقة / عدد الأنوية':value(r?.loadAvg1m)+' / '+value(r?.cpuCores),
    'الذاكرة المستخدمة':value(r?.ramUsedPercent,'%'),
    'القرص المستخدم':value(r?.disk?.usedPercent,'%'),
    'واجهات الشبكة الخارجية عن الحلقة المحلية':value(host?.interfaces),
    'قاعدة البيانات':state(database.status)+' · '+value(database.latencyMs,' ms'),
    'حداثة محاسبة RADIUS':state(freeradius.status),
    'الجلسات المفتوحة':value(freeradius.activeSessionsTotal),
    'آخر مهمة مجدولة':worker?state(worker.status)+' · '+worker.startedAt:absent,
    'آخر مزامنة PPPoE ناجحة':lastSync ?? absent,
    'آخر نسخة':backup?.createdAt?state(backup.status)+' · '+backup.createdAt+(backup.encrypted?' · مشفّرة':' · راجع التشفير'):absent,
    'إعداد عنوان الويب وواجهة التطبيقات':!host?absent:host.publicWeb && host.publicApi?'عنوان HTTPS عام حسب الإعداد':'راجع العنوان العام وتجنب العناوين المحلية',
    'الأيام المتبقية للشهادة المحلية':value(host?.certificateDays)+(host?.certificateDays!=null && host.certificateDays<21?' · راجع التجديد فورًا':''),
  };
}

export function CloudHealth() {
  const [snapshot,setSnapshot]=useState<ReturnType<typeof measurements>|null>(null);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  async function inspect() {
    setPending(true); setSnapshot(null); setError('');
    try {
      const data=await apiAdmin<Health>('/api/admin/system/health-center');
      if (!data.scope.isGlobal) setError('قراءة موارد الخادم متاحة للإدارة العامة فقط.');
      else setSnapshot(measurements(data));
    } catch { setError('تعذرت قراءة حالة الخادم. تحقق من الاتصال والصلاحيات ثم أعد المحاولة.'); }
    finally { setPending(false); }
  }
  function download() {
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'}));
    a.download='radiusnew-health.json'; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  return <section className="hr-step" aria-label="صحة الخادم">
    <h3>صحة الخادم المتصل</h3>
    <p>قراءة عند الطلب للخادم الحالي. تحقّق من الشهادة العامة ومن عمل الموقع دون Dell بصورة مستقلة.</p>
    <div className="hr-actions">
      <button type="button" className="hr-primary" disabled={pending} onClick={inspect}>{pending?'جارٍ الفحص…':'فحص الخادم الآن'}</button>
      {snapshot && <button type="button" onClick={download}>تنزيل تقرير منقّح</button>}
    </div>
    {error && <p role="alert" className="hr-warning">{error}</p>}
    {snapshot && <dl className="hr-grid" aria-live="polite">{Object.entries(snapshot).map(([key,item])=>
      <div key={key} className="hr-status-box" style={{minWidth:0,overflowWrap:'anywhere'}}><dt>{key}</dt><dd style={{margin:0}}><bdi>{item}</bdi></dd></div>)}</dl>}
    <nav aria-label="أدوات الخادم" className="hr-actions">
      <a href="/admin/network/health">حالة الشبكة</a>
      <a href="/admin/freeradius/status">إدارة FreeRADIUS</a>
      <a href="/admin/settings/database">النسخ والاستعادة</a>
      <a href="/admin/system">الإصدار والتحديثات</a>
      <a href="/admin/settings/cron">المهام المجدولة</a>
    </nav>
  </section>;
}
