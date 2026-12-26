'use client';

import { DisabledModuleNotice } from '@/components/DisabledModuleNotice';

export default function TicketsDisabledPage() {
  return (
    <DisabledModuleNotice
      title="وحدة التذاكر والدعم الفني معطّلة"
      moduleKey="tickets"
      reason="تم إيقاف وحدة التذاكر مؤقتًا وفق سياسة حضرموت RADIUS مع إبقاء التواصل المباشر عبر واتساب وتيليجرام متاحًا."
    />
  );
}
