'use client';

import { DisabledModuleNotice } from '@/components/DisabledModuleNotice';

export default function LiveTrackingDisabledPage() {
  return (
    <DisabledModuleNotice
      title="وحدة التتبع الحي (GPS) معطّلة"
      moduleKey="liveTracking"
      reason="تم تعطيل وحدة التتبع الجغرافي الحي وفق سياسة حضرموت RADIUS الحالية حفاظًا على الخصوصية والموارد."
      backHref="/admin/kepegawaian/karyawan"
      backLabel="الانتقال إلى الموظفين"
    />
  );
}
