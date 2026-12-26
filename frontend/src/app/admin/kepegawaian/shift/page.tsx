'use client';

import { DisabledModuleNotice } from '@/components/DisabledModuleNotice';

export default function ShiftsDisabledPage() {
  return (
    <DisabledModuleNotice
      title="وحدة المناوبات معطّلة"
      moduleKey="shifts"
      reason="تم تعطيل وحدة المناوبات وجدولتها وفق سياسة حضرموت RADIUS الحالية مع الحفاظ على السجلات السابقة."
      backHref="/admin/kepegawaian/karyawan"
      backLabel="الانتقال إلى الموظفين"
    />
  );
}
