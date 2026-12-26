'use client';

import { DisabledModuleNotice } from '@/components/DisabledModuleNotice';

export default function TicketDetailDisabledPage() {
  return (
    <DisabledModuleNotice
      title="تفاصيل التذكرة غير متاحة"
      moduleKey="tickets"
      reason="تم إيقاف وحدة التذاكر وفق سياسة حضرموت RADIUS الحالية."
    />
  );
}
