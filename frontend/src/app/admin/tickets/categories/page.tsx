'use client';

import { DisabledModuleNotice } from '@/components/DisabledModuleNotice';

export default function TicketCategoriesDisabledPage() {
  return (
    <DisabledModuleNotice
      title="تصنيفات التذاكر معطّلة"
      moduleKey="tickets"
      reason="تم إيقاف وحدة التذاكر وتصنيفاتها وفق سياسة حضرموت RADIUS الحالية."
    />
  );
}
