'use client';

import { DisabledModuleNotice } from '@/components/DisabledModuleNotice';

export default function AttendanceDisabledPage() {
  return (
    <DisabledModuleNotice
      title="وحدة الحضور والانصراف معطّلة"
      moduleKey="attendance"
      reason="تم تعطيل وحدة الحضور والانصراف وفق سياسة حضرموت RADIUS الحالية مع بقاء الرواتب والسُلف والموظفين نشطة."
      backHref="/admin/kepegawaian/karyawan"
      backLabel="الانتقال إلى الموظفين"
    />
  );
}
