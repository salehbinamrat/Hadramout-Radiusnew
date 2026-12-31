'use client';

import { useState } from 'react';
import { createHotspotLoginHtml, type HotspotLoginMode } from '@/lib/hotspot-login-template';

export function HotspotLoginExport() {
  const [mode, setMode] = useState<HotspotLoginMode>('same');
  const [choice, setChoice] = useState(false);

  function download() {
    const html = createHotspotLoginHtml(mode, choice);
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'login.html';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <details className="ao-card p-4">
      <summary className="cursor-pointer font-bold">صفحة دخول الهوتسبوت</summary>
      <p className="my-3 text-sm text-muted-foreground">اختر نمط الدخول المطابق للكروت. التنزيل يحفظ الملف محليًا ولا يغيّر إعدادات الراوتر. احتفظ بنسخة القالب الحالي وتحقق من صفحة فشل الدخول وملف الأخطاء قبل تطبيق الرسائل.</p>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <select aria-label="نمط الدخول" className="max-w-full rounded-lg border p-2"
          value={mode} onChange={e => setMode(e.target.value as HotspotLoginMode)}>
          <option value="username-only">اسم المستخدم فقط</option>
          <option value="same">الاسم وكلمة المرور متطابقان</option>
          <option value="different">الاسم وكلمة المرور مختلفان</option>
        </select>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={choice} onChange={e => setChoice(e.target.checked)} />
          السماح باختيار نمط الدخول
        </label>
        <button type="button" className="rounded-lg bg-primary px-4 py-2 text-primary-foreground" onClick={download}>
          تنزيل <bdi>login.html</bdi>
        </button>
      </div>
    </details>
  );
}
