'use client';

type Service = {
  state:'waiting'|'complete'|'partial'|'unavailable'|'disconnected';
  canCount:boolean; registered:number; linked:number; ready:number; waiting:number; disabled:number;
  issues:Array<{name:string;reason:string;lastSuccess:string|null}>;
};
export type Coverage = Service & {measuredAt:string; hotspot:Service; pppoe:Service};
const labels = {waiting:'لا توجد شبكات مرتبطة',complete:'الرصد مكتمل',partial:'الرصد جزئي',
  unavailable:'تعذّر التحقق',disconnected:'منقطعة · 0 مؤكد'};
function aden(value:string) {
  return new Date(value).toLocaleString('ar-YE',{timeZone:'Asia/Aden',hour12:false});
}
export function PresenceCoverage({value:c,retry}:{value:Coverage;retry:()=>void}) {
  return <section dir="rtl" className="rounded-xl border border-border bg-card p-3 text-sm space-y-2">
    <div role="status" className="flex flex-wrap items-center gap-3">
      <strong>{c.disabled===c.registered && c.disabled?'معطلة إداريًا':c.registered===1&&c.waiting?'بانتظار الربط':labels[c.state]}</strong>
      {!!c.linked && <span>تغطية الشبكات {c.ready} من {c.linked}</span>}
      <span>بانتظار الربط {c.waiting} · معطلة {c.disabled}</span>
      <time dateTime={c.measuredAt}>{aden(c.measuredAt)} عدن</time>
      <button className="ms-auto font-medium text-primary underline" type="button" onClick={retry}>إعادة المحاولة</button>
    </div>
    <div className="flex flex-wrap gap-4 text-xs">
      {(['hotspot','pppoe'] as const).map(k=><span key={k}>{k==='hotspot'?'Hotspot':'PPPoE'} · {c[k].linked?
        <>{labels[c[k].state]} ({c[k].ready} من {c[k].linked})</>:'لا توجد مصادر مرتبطة'}</span>)}
    </div>
    {c.registered===1&&c.waiting===1&&<p>هذه الشبكة مضافة إلى النظام ولم يثبت ارتباطها بعد.</p>}
    {c.state==='partial' && <p>الأعداد تخصّ القراءات المؤكدة فقط.</p>}
    {c.issues.map((issue,i)=><p key={i}>{issue.name} · {issue.reason} {issue.lastSuccess&&'· آخر نجاح '+aden(issue.lastSuccess)}</p>)}
  </section>;
}
