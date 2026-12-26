'use client';

import { DisabledModuleNotice } from '@/components/DisabledModuleNotice';

export default function TicketSystemCategoriesDisabledPage() {
  return (
    <DisabledModuleNotice
      title="تصنيفات النظام للتذاكر معطّلة"
      moduleKey="tickets"
      reason="تم إيقاف وحدة التذاكر وتصنيفاتها وفق سياسة حضرموت RADIUS الحالية."
    />
  );
}
