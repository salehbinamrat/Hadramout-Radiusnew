"use client";
import { MobileCertificate } from '@/components/admin/MobileCertificate';
import { MobilePairing } from '@/components/admin/MobilePairing';
import { useEffect, useState } from 'react';
import { localAddress, PORTALS, type PortalKey } from '@/lib/mobile-portal';
import Link from 'next/link';

import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
const roles = [
  ['الإدارة', 'اسم المستخدم وكلمة المرور لحساب الإدارة المخول، والتحقق الثنائي عند تفعيله.'],
  ['المشترك', 'اسم مستخدم المشترك وكلمة مروره عند تعطيل OTP، أو رقم الهاتف/معرف المشترك ثم رمز التحقق. ربط كروت Hotspot مستقل وغير متاح حاليًا.'],
  ['الوكيل', 'سجّل رقم الهاتف من الموزعون ← قائمة الموزعين ← إضافة موزع أو تعديل الموزع. عيّن كلمة مرور وخيار التحقق. يدخل الموزع بالرقم الدولي وكلمة المرور، ثم رمز واتساب إذا اشترطته الإدارة.'],
  ['مسؤول الشبكة', 'حساب مستقل مع عضوية سارية وإذن التطبيق. يتطلب التحديث تسجيل الدخول من جديد.'],
  ['الفني', 'اسم المستخدم وكلمة المرور لحساب الفني.'],
] as const;
const routes = [
  ['lan', 'الشبكة المحلية', 'اختر عنوانًا ثابتًا يمكن للهواتف الوصول إليه. تستخدم التطبيقات الخمسة شهادة واحدة ورمزًا خاصًا بكل دور.'],
  ['vpn', 'شبكة خاصة VPN', 'شغّل اتصال VPN على الهاتف أولًا. استخدم العنوان الذي تصل إليه عبر الشبكة الخاصة ويطابق الشهادة.'],
  ['direct', 'HTTPS مباشر', 'أدخل عنوان الخدمة بشهادة يثق بها الهاتف. يمكنك تحديد منفذ HTTPS إذا كانت الخدمة تستمع عليه.'],
  ['cloudflare', 'نفق Cloudflare', 'أدخل اسم النطاق المنشور للنفق. يجب أن تصل طلبات التطبيق إلى واجهة النظام دون صفحة تحقق تفاعلية وسيطة.'],
] as const;
type Route = typeof routes[number][0];

function tunnelName(value: string) {
  try {
    const url = new URL(value.includes('://') ? value : 'https://' + value);
    return url.protocol === 'https:' && !url.port && url.hostname.includes('.') && /[a-z]/i.test(url.hostname) && !url.hostname.includes(':');
  } catch { return false; }
}

export default function MobileAppsPage() {
  const [origin, setOrigin] = useState('');
  const [role, setRole] = useState<PortalKey>('admin');
  const [generated, setGenerated] = useState(false);
  const [route,setRoute] = useState<Route>('lan');
  const needsDomain = route==='cloudflare' && !!origin.trim() && !tunnelName(origin.trim());
  useEffect(()=>{setOrigin(window.location.origin)},[]);
  function changeRoute(next:Route){
    setRoute(next);
    setGenerated(false);
    if(next==='cloudflare'&&!tunnelName(origin.trim()))setOrigin('');
  }
  return <main dir="rtl" className="mx-auto max-w-5xl space-y-5 p-4">
    <header><h1 className="text-2xl font-bold text-foreground">تطبيقات الهاتف والربط بالخادم</h1><p className="mt-2 text-muted-foreground">دليل تثبيت وربط تطبيقات حضرموت راديوس</p></header>
    <Card className="py-5"><CardHeader><CardTitle>بيانات الاتصال</CardTitle></CardHeader><CardContent className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">طريقة وصول الهاتف إلى الخادم</legend>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {routes.map(([id, label]) => <label key={id} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-3 text-sm text-foreground ${route === id ? 'border-primary bg-muted font-semibold' : 'border-border'}`}>
            <input type="radio" name="mobile-route" checked={route === id} onChange={() => changeRoute(id)} className="shrink-0 accent-brand-500"/>{label}
          </label>)}
        </div>
        <p className="text-sm" aria-live="polite">{routes.find(([id]) => id === route)?.[2]}</p>
        {route === 'cloudflare' && <Link href="/admin/settings/cloudflare-tunnel" className="inline-block text-sm underline">فحص حالة النفق وإعداده</Link>}
      </fieldset>
      {route==='lan'?<MobileCertificate/>:<>
        <p>أدخل عنوان الخدمة المشفّر أو رابط البوابة. للنطاقات العامة استخدم شهادة موثوقة دون بصمة محلية.</p>
        <label className="block">التطبيق
          <select className="mt-1 block min-h-11 w-full rounded-md border border-border bg-card px-3 text-foreground" value={role}
            onChange={e=>{setRole(e.target.value as PortalKey);setGenerated(false)}}>
            {Object.entries(PORTALS).map(([id,item])=><option key={id} value={id}>{id==='collector'?'مسؤول الشبكة':item.label}</option>)}
          </select>
        </label>
        <label htmlFor="mobile-origin">عنوان الخادم</label>
        <Input id="mobile-origin" dir="ltr" type="url" value={origin} onChange={e=>{setOrigin(e.target.value);setGenerated(false)}}/>
        {needsDomain&&<p role="alert">أدخل اسم النطاق المربوط بالنفق بشهادة HTTPS موثوقة.</p>}
        <Button onClick={()=>setGenerated(true)} disabled={!origin.trim()||needsDomain||generated}>إنشاء رمز الربط</Button>
        {generated&&<MobilePairing portal={role} url={origin} local={route==='vpn'&&localAddress(origin.trim())}/>}
      </>}
    </CardContent></Card>
    <section className="grid gap-3 sm:grid-cols-2">{roles.map(([name,login])=><Card key={name} className="py-4"><CardHeader><CardTitle>حضرموت راديوس — {name}</CardTitle></CardHeader><CardContent><p>{login}</p><p className="mt-2 text-muted-foreground">حالة APK والإصدار والتنزيل: راجع صفحة إدارة التطبيقات؛ لا يعني وجود التطبيق أن بناءه معتمد.</p><Link className="mt-3 inline-block font-semibold text-primary underline" href="/admin/download-apk">إدارة حزم التطبيقات</Link></CardContent></Card>)}</section>
    <Card className="py-4"><CardHeader><CardTitle>حل مشكلات الاتصال</CardTitle></CardHeader><CardContent className="space-y-2"><p>إذا فشل الاختبار، تحقق من الاتصال بالشبكة أو VPN والعنوان والشهادة وتوافق API. إذا لم تتوفر خدمة OTP فاطلب من المسؤول تهيئتها؛ لا يمكن الدخول بالرقم وحده.</p><p>لا تثبت APK من مصدر غير موثوق، ولا تشارك رمز التحقق أو كلمة المرور. عند تغيير الخادم، يجب تسجيل الدخول مرة أخرى.</p></CardContent></Card>
  </main>;
}
