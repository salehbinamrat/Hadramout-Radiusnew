# توافق التطبيقات

عمل GitHub Actions على b5601c7. [تثبيت وتحليل واختبارات Flutter](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/53255818578) و[حزم المعاينة](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/53255818577). تحتاج روابط الحزم صلاحية GitHub وتخضع لانقضاء التخزين. هذه حزم اختبار، ولا تدل على اعتماد التوقيع أو نجاح تحديث جهاز مثبت.

| التطبيق | الحزمة | التحقق |
|---|---|---|
| admin_app | [hadramout-admin-preview](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/53255818577/artifacts/18448144298) | Flutter وAPK نجحا، الجهاز BLOCKED |
| agent_app | [hadramout-agent-preview](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/53255818577/artifacts/18449565047) | Flutter وAPK نجحا، الجهاز BLOCKED |
| collector_app | [hadramout-collector-preview](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/53255818577/artifacts/18448547359) | Flutter وAPK نجحا، الجهاز BLOCKED |
| customer_app | [hadramout-customer-preview](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/53255818577/artifacts/18449211984) | Flutter وAPK نجحا، الجهاز BLOCKED |
| technician_app | [hadramout-technician-preview](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/53255818577/artifacts/18449320655) | Flutter وAPK نجحا، الجهاز BLOCKED |

## تغير العقد

- الإدارة تستخدم مهمة طباعة ثنائية من print-jobs لورقة A4 مع فحص النوع والتوقيع ومعرّف المهمة والجزء والتحقق من الملف عبر Printing. بقيت وظائف الطباعة الحرارية والبلوتوث مستقلة. لم يُلغ مسار HTML القديم للعملاء السابقين.
- في تطبيق مسؤول الشبكة collector_app بقيت الهوية الحالية. يصل لكل وجهة profileId وكمية في lines. العودة من معاينة الخادم تتضمن issueKey وbatchCode. تعيد التطبيقات المحدّثة القيم نفسها عند التأكيد، ويعاد التحقق من مرجع الجهة والفاعل ونوع العملية. يدعم الخادم عقد العميل السابق الذي يرسل batchCode فقط. يُحدّث الخادم قبل العميل الجديد، فغياب المرجع عند المعاينة يوقف التأكيد.
- تم تصحيح مدة الاستخدام وعمولة الخطة ووحداتها. عند تعدد البنود يفتح أول ملف مؤهل ويظل الملف تابعًا للدفعة نفسها. غياب ربط كل الإمكانات مثل تحرير التصميم المتقدم وتصدير السجل واستعادة طلب غير مؤكد بعد إعادة تشغيل الهاتف يمنع إعلان التكافؤ الكامل.
- استُخدم Flutter من CI. لم تتوفر محليًا عدة تشغيل أجهزة Android. لا إقرار لسلامة الطباعة الحرارية أو Bluetooth أو الترقية الموقعة فوق الإصدار السابق أو إزالة جميع نسخ ملفات العارض من جلسة سابقة. راجع [فحوص التطبيقات](evidence/flutter.txt).
