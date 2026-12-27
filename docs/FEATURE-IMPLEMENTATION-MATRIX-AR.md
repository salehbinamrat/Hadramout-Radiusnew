# مصفوفة تنفيذ المراحل 53–60

هذه ثماني مجموعات قبول إلزامية في [سجل الاختبارات](qualification/acceptance.json). لا تمثل عدد وظائف التطبيق. لم تستبعد أي مجموعة. اجتازت 8 من 8 عينة الانحدار المحلية. الاعتماد الكامل 0 من 8. المراحل الثماني جزئية وتبقى اختبارات التشغيل معلّقة.

نسخة العمل 24.0.9. تسجّل البصمة أدناه آخر إيداع هندسي لكل فرع قبل جمع التقرير. يرتبط تشغيل الاختبارات بالنسخة المفحوصة في `candidate.json` ضمن حزمة الأدلة، وقد تتضمن تحديثات التوثيق اللاحقة. لا تَرِث نسخة جديدة نتائج نسخة سابقة. [دليل المراجع](qualification/combined-references.csv) يبيّن مواضع الاستخدام والقيود. [تقرير التحقق](FINAL-VERIFICATION-REPORT-AR.md) يشرح حدود التغطية.

| المعرّف | المرحلة | المجموعة | الأولوية | الحالة | اختبارات العينة الناجحة | المراجع |
|---|---|---|---|---|---|---|
|QA-53|53|[AAA وهوية الراوتر](qualification/53.md)|P0|PARTIAL|5|S01, S02, S03, S04, S05, S06, S08, S23, S24, G03, C18, C27, C49|
|QA-54|54|[السحابة والربط](qualification/54.md)|P0|PARTIAL|6|S06, S07, S14, S25, G04|
|QA-55|55|[الكروت والفواتير](qualification/55.md)|P0|PARTIAL|4|S02, S09, S12, S13, R004, R006, R008, R011, R175, R176, R182|
|QA-56|56|[حالة الأجهزة](qualification/56.md)|P0|PARTIAL|2|S06, S08, R018, R054, R055, R076, R078, R211|
|QA-57|57|[فصل الصلاحيات](qualification/57.md)|P0|PARTIAL|7|S08, S09, S16, S20|
|QA-58|58|[الاستعادة](qualification/58.md)|P0|PARTIAL|2|S12, S13, S17, S21, S22|
|QA-59|59|[التشخيص والتجربة العربية](qualification/59.md)|P0|PARTIAL|4|S10, S11, S15, S18|
|QA-60|60|[مرشح الإصدار](qualification/60.md)|P0|PARTIAL|5|S16, S19, S20, S23, G01, G05, G06|

## QA-53 · AAA وهوية الراوتر

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-53-central-radius` عند `e4dfa5e8396d1f0f69400fbc5e7a6ef0d88a0514`.
- سيناريو القبول — لا تربط محاولة الدخول بجلسة دون Class متطابق ومصدر موثوق.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [backend/src/server/services/radius/attempts.ts](../backend/src/server/services/radius/attempts.ts).
- عينة الانحدار [backend/tests/central-radius.test.mjs](../backend/tests/central-radius.test.mjs)، وملف النتيجة `QA-53.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — جهازا NAS وفشل المسار الاحتياطي وإثبات الفصل.

## QA-54 · السحابة والربط

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-54-cloud` عند `7aa4409d88a8d2deade0975094a12a8fd388ff0c`.
- سيناريو القبول — افحص تداخل المسارات واختلاف صلاحيات الكاتب وسحب مرحلة سابقة.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [frontend/src/lib/lightsail-pair.ts](../frontend/src/lib/lightsail-pair.ts).
- عينة الانحدار [frontend/scripts/lightsail-pair.test.mjs](../frontend/scripts/lightsail-pair.test.mjs)، وملف النتيجة `QA-54.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — AWS دون Dell وتجربة إبطال النظير خارج المحاكاة.

## QA-55 · الكروت والفواتير

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-55-vouchers-finance` عند `02b6417fd7f77462125b99f8ec5eac5ae857b882`.
- سيناريو القبول — ارفض الاستيراد الغامض وحافظ على الأصفار البادئة.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [backend/src/server/services/radius/voucher-file.ts](../backend/src/server/services/radius/voucher-file.ts).
- عينة الانحدار [backend/tests/voucher-files.test.mjs](../backend/tests/voucher-files.test.mjs)، وملف النتيجة `QA-55.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — الطابعة الفعلية ومطابقة دفتر مالي مستقل.

## QA-56 · حالة الأجهزة

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-56-device-health` عند `f10194b54d57a4a7ba611c43cb5ee982b9249cfc`.
- سيناريو القبول — افصل القياس المجهول والقديم عن الصفر.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [frontend/src/lib/device-observation.ts](../frontend/src/lib/device-observation.ts).
- عينة الانحدار [frontend/scripts/device-observation.test.mjs](../frontend/scripts/device-observation.test.mjs)، وملف النتيجة `QA-56.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — airOS وStarlink بإذن مالك الأجهزة.

## QA-57 · فصل الصلاحيات

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-57-authorization` عند `b176f9ff99d36f55a6da46f01b110916541c82df`.
- سيناريو القبول — ارفض الوصول إلى موقع آخر واعزل النطاق.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [backend/src/server/auth/tenant-scope.ts](../backend/src/server/auth/tenant-scope.ts).
- عينة الانحدار [backend/tests/p0-tenant-scope-isolation.test.mjs](../backend/tests/p0-tenant-scope-isolation.test.mjs)، وملف النتيجة `QA-57.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — إعادة تقييم كامل الأعمال المؤجلة في بيئة مماثلة للتشغيل.

## QA-58 · الاستعادة

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-58-continuity` عند `ceeb502ca71692e6090875e20e46e3b805318a89`.
- سيناريو القبول — تحقق من سلامة النسخ المشفرة ورفض التعديل.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [backend/src/server/crypto/backup-stream.ts](../backend/src/server/crypto/backup-stream.ts).
- عينة الانحدار [backend/tests/backup-stream.test.mjs](../backend/tests/backup-stream.test.mjs)، وملف النتيجة `QA-58.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — Drive والضغط على أجهزة الخدمة وخطة انقطاع الطاقة.

## QA-59 · التشخيص والتجربة العربية

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-59-arabic-ui` عند `b0a8aedfb2d79c50eee4cf70326c89b68147e60c`.
- سيناريو القبول — احفظ عزل الموقع ومجموع الريالات واحجب التقدير الناقص.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [frontend/src/lib/operations-review.ts](../frontend/src/lib/operations-review.ts).
- عينة الانحدار [frontend/scripts/operations-review.test.mjs](../frontend/scripts/operations-review.test.mjs)، وملف النتيجة `QA-59.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — بناء التطبيقات الخمسة ومقارنة التصاميم وتجربة المشغل.

## QA-60 · مرشح الإصدار

- المسؤول فريق حضرموت راديوس، الإصدار 24.0.9، الفرع المحلي `feat/phase-60-release` عند `efcdcc03d01920faaebc4d2386a055b0accc2e23`.
- سيناريو القبول — ارفض الدليل الناقص والمكرر وغير المطابق.
- القرار — اختبار محلي ثم تحقق مستقل قبل الإصدار.
- مواضع الفحص — [scripts/acceptance.mjs](../scripts/acceptance.mjs).
- عينة الانحدار [scripts/acceptance.test.mjs](../scripts/acceptance.test.mjs)، وملف النتيجة `QA-60.tap`.
- التأهيل الميداني **BLOCKED**. لا يتوفر دليل ميداني مرتبط بالمرشح. يبقى الخطر مفتوحًا لحين التحقق من المتطلب التالي — تثبيت وترقية وتراجع Debian 12 و13 وموافقة المالك.
