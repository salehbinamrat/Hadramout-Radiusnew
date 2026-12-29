'use client';
import { useApiQuery } from '@/lib/api/hooks';
import { ServerUpdatePanel } from '@/components/admin/ServerUpdatePanel';

type SystemInfo={version:string;baseVersion:string;commit:string;commitFull:string;commitDate:string;commitMessage:string;gitBranch:string;totalCommits:number;nodeVersion:string;platform:string;uptime:number};
export default function SystemPage(){
  const {data:info,isLoading,isError,refetch}=useApiQuery<SystemInfo>('/api/admin/system/info',{staleTime:30000});
  const items=info?[['الإصدار',info.version],['التعديل الحالي',info.commit],['الفرع',info.gitBranch],['عدد التعديلات',String(info.totalCommits)],['Node.js',info.nodeVersion],['النظام',info.platform],['مدة التشغيل',Math.floor(info.uptime/3600)+' ساعة'],['تاريخ التعديل',info.commitDate],['آخر تغيير',info.commitMessage]]:[];
  return <main dir="rtl" className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6"><div className="flex items-center justify-between gap-2"><div><h1 className="text-xl font-bold">معلومات النظام والتحديثات</h1><p className="text-sm text-muted-foreground">حضرموت راديوس الحديث</p></div><button type="button" className="rounded-xl border border-border px-3 py-2 text-sm" onClick={()=>refetch()}>تحديث المعلومات</button></div>
    {isLoading&&<p>جارٍ تحميل معلومات النظام…</p>}{isError&&<p role="alert" className="text-destructive">تعذر تحميل معلومات النظام.</p>}
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{items.map(([label,value])=><div key={label} className="ao-card p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="break-words font-semibold"><bdi>{value}</bdi></p></div>)}</div>
    <ServerUpdatePanel/>
    <section className="ao-card p-4 text-sm space-y-2" aria-labelledby="update-setup">
      <h2 id="update-setup" className="font-bold">تجهيز التحديث من لوحة التحكم</h2>
      <p>تقبل اللوحة التحديثات الموقّعة من مستودع حضرموت راديوس الحديث فقط.</p>
      <bdi dir="ltr" className="block break-all font-mono">salehbinamrat/Hadramout-Radiusnew</bdi>
      <p>جهّز مشرف التحديث ومفتاح الناشر العام مرة واحدة. قبل التأكيد، راجع بصمة الإصدار والنسخة الاحتياطية.</p>
      <a href="https://github.com/salehbinamrat/Hadramout-Radiusnew/blob/main/docs/SAFE-SERVER-UPDATE.md" target="_blank" rel="noopener noreferrer" className="inline-block text-primary underline">دليل الترقية والاستعادة</a>
    </section>
  </main>;
}
