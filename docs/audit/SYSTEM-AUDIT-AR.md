# الجولة السابعة · تدقيق حضرموت راديوس

> [الجولة الثانية عشرة](ROUND-12-AR.md) · بقي main عند `234b345`. نجحت فحوص [الطلب 6](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/6) الـ69 عند `0ef2809`. [تغييرات المراحل 57–60](round-12-local.tsv) حتى `9c86c4b` محلية. الدمج بانتظار موافقة المالك. لم يثبت تشغيل AWS الميداني والإنتاج معلّق.

> [تحديث الجولة الثامنة وأدلة الإصلاحات حتى d636047](ROUND-8-AR.md). السجل أدناه يخصّ بصمة الجولة السابعة.

**PARTIALLY_IMPLEMENTED** · حضرموت راديوس 24.0.9 · 27 ديسمبر 2026 · قرار الإنتاج **HOLD**

|المرجع|النسخة|
|---|---|
|كود المراجعة قبل تقارير التدقيق|f70e13d3a59141233311a72555f940455666b99e|
|آخر main مراجع|2ba2ea6f732623e901dca0ba4184346c683e5dfc|
|رأس الطلب 4 على GitHub|ef2020e42739ef084d31607616b247bfb6afaeb4|

## الملفات

- [مصفوفة الوظائف](FUNCTIONAL-COVERAGE-AR.md)
- [الأعطال](CONFIRMED-DEFECTS-AR.md)
- [المحاسبة](RADIUS-ACCOUNTING-AR.md)
- [استقلال AWS](AWS-INDEPENDENCE-AR.md)
- [الكروت والمالية](VOUCHER-FINANCIAL-INTEGRITY-AR.md)
- [الأجهزة](DEVICE-COMPATIBILITY-AR.md)
- [التفويض](AUTHORIZATION-REVIEW-AR.md)
- [الاستعادة والأداء](DATABASE-PERFORMANCE-AR.md)
- [التطبيقات](MOBILE-APPLICATIONS-AR.md)
- [قائمة الميدان](FIELD-QUALIFICATION-AR.md)
- [قرار الإنتاج](PRODUCTION-READINESS-AR.md)

## تاريخ الطلبات

|الطلب|الحالة|نسخة الدمج أو الرأس المفتوح|
|---|---|---|
|[#1](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/1)|مدمج|48c3f24be59c4bf453f13f8de31ec55541992d88|
|[#2](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/2)|مدمج|6ad60bf125050ee848ca495c19dcf3e7ea42e4bc|
|[#3](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/3)|مدمج|2ba2ea6f732623e901dca0ba4184346c683e5dfc|
|[#4](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/4)|مفتوح|ef2020e42739ef084d31607616b247bfb6afaeb4|

[كل أعمال الطلب 4](pr4-checks.tsv) · [سجل الأعمال المتعثرة](actions-history.tsv) · [الأثر حسب الدفعة](changes.tsv)

## نتيجة المراحل ومراجع التشغيل

|الدفعة|البصمة المحلية|أبرز ما أُعيد فحصه|
|---|---|---|
|1|c3b3695|المحاسبة والمطابقة والفصل والتجميد|
|2|17c12f4|مخطط AWS وحجب الأسرار وصحة الخادم|
|3|cf71d0c|الشحن المكرر والطباعة|
|4|c9b622d|العدادات وأوقات القياس|
|5|e339372|صلاحيات تشغيل المؤجل|
|6|fa331ef|واجهة الجلسات وعقود الجوال|
|7|ce5d8dc إلى f70e13d|أدلة الجلسات وسحب الدور وضبط تجارب التأهيل|

[مخرجات مختصرة](lab-summary.txt) · [جدول المراجع الأساسي](../qualification/combined-references.csv) · [المعايير](../qualification/standards.csv). للمراجعة الفنية عند استعادة الإتاحة المباشرة راجع توثيق [FreeRADIUS](https://www.freeradius.org/documentation/) و[المحاسبة](https://www.rfc-editor.org/rfc/rfc2866) و[الفصل](https://www.rfc-editor.org/rfc/rfc5176) و[التكرار](https://www.rfc-editor.org/rfc/rfc5080) و[RouterOS](https://help.mikrotik.com/docs/) و[Lightsail](https://docs.aws.amazon.com/lightsail/) و[Prisma](https://www.prisma.io/docs/) و[MariaDB](https://mariadb.com/docs/) و[Flutter](https://docs.flutter.dev/) و[GitHub Actions](https://docs.github.com/actions).

## مسار المراجعة والنتيجة

**نطاق الفحص** — شجرة المشروع الحصري والخطة ودليل التثبيت والتحديث ومراجع الجولة السادسة وما قبلها. جرد الملفات آلي حيث ذُكر. أعيد جلب main وفحص النسب عند بدء الدفعات. لم يُعد بناء المشروع من الصفر أو يُعدّل مستودع أو خادم خارجي.

**المثبت ضمن هذا النطاق** — جرى فصل نتائج 278 تشغيلًا تاريخيًا. تضم قائمة الأعمال غير الناجحة 41 فشلًا و35 إلغاء و72 تخطيًا. بينها 23 نشرًا مشروطًا و16 مهمة main و30 تأهيلًا مشروطًا بنوع الحدث، و3 اختبارات إلزامية غير منفذة في محاولات سابقة. يورد السجل الخطوة المتعثرة والرابط، ولا يثبت السبب الداخلي لكل فشل تاريخي. في الطلب 4 نجح 69 عملًا على pull_request، ونجح sync-readme يدويًا، وتخطى المسار publish وradiusplus-main وفق الشرط.

**الخلل وسببه** — اختلطت مؤشرات نسخ تاريخية بنطاق الميدان الحالي. تكرر وصف النجاح عبر أحداث مختلفة. وأظهر التدقيق عيوب المطابقة والتفويض والتخطيط المذكورة في سجل الأعطال.

**الإجراء المنفذ** — حُفظت متابعة f9547d3، وتتابعت الدفعات على تاريخ واحد. قُيّدت المؤشرات ببصماتها من دون تعديل نصوص القبول. ترد جميع الملفات المعدلة والبصمات في changes.tsv.

## الأدلة

|البند|النتيجة|
|---|---|
|التشغيل والنجاح|نجحت مجموعات pnpm test المحلية (864 و115 و1 و36 و228 بحسب مشغّل الاختبار) دون جمعها مع نتائج الاختبارات المتداخلة. اجتاز الطرفان TypeScript وESLint للملفات المصدرية المتغيرة. نجحت مراجعة الاعتماديات النظيرة والهجرات ومصدر نظيف وبوابات 21–26 و35 اختبار قبول موزعة على 8 مجموعات. نجحت 43 تجربة متصفح من ملفات الاختبار بعد استيفاء متطلبات التشغيل. شغّلت البوابة بخادم Next.js محلي وبيانات اختبار، وولدت حالات تشخيص الراوتر في Vitest. تُحاكي اختبارات كثيرة الواجهات الخارجية.|
|الفشل والتحقق اللاحق|أُعيد فحص حالات التعثر وسُجلت الخطوات في [تاريخ الأعمال](actions-history.tsv). فشلت محاولتا بناء الصورتين محليًا عند جلب فهرس Alpine برمز 403.|
|المتخطى وغير المنفذ|لم يُرفع هذا الكود. اختبارات GitHub اللاحقة تنتظر إذن الرفع إلى نفس فرع الطلب 4. لم يتوفر تحقق حي لبعض المواقع المرجعية الرسمية بسبب 403. استُخدمت سجلات المشروع والنسخ المتاحة ولم يُبدل إصدار مكتبة بناء على افتراض.|

تغطي النتائج كود المراجعة المبين أعلاه. [سجل الدفعات](changes.tsv) يفصل التعديلات حسب النسخة. اختبارات الأجهزة والبيانات الاصطناعية تبقى مختبرية. [نتائج GitHub](pr4-checks.tsv) تخص رأس الطلب السابق فقط.

## الملفات المراجعة والتغييرات

- `.github/workflows/agent-vouchers.yml`
- `.github/workflows/build-apk.yml`
- `.github/workflows/canonical-main-qualification.yml`
- `.github/workflows/check-web.yml`
- `.github/workflows/ci-workflow-validation.yml`
- `.github/workflows/customer-native-backend-lab.yml`
- `.github/workflows/flutter-ci.yml`
- `.github/workflows/invoice-arabic-browser.yml`
- `.github/workflows/phase21-26-governance-gates.yml`
- `.github/workflows/phase5a.yml`
- `.github/workflows/radius-p0-checks.yml`
- `.github/workflows/sync-readme-changelog.yml`
- `INSTALLATION_GUIDE.md`
- `NEXT-TASK.md`
- `README.md`
- `UPGRADE_GUIDE.md`
- `docs/FEATURE-IMPLEMENTATION-MATRIX-AR.md`
- `docs/FIELD-QUALIFICATION-AR.md`
- `docs/FINAL-VERIFICATION-REPORT-AR.md`
- `docs/MASTER-DEVELOPMENT-PLAN-AR.md`
- `docs/RADIUSPLUS-APPROVAL-AR.md`
- `docs/RADIUSPLUS-PROGRESS-AR.md`
- `docs/qualification/acceptance.json`
- `docs/qualification/combined-references.csv`
- `docs/qualification/round-5-ar.md`
- `docs/qualification/round-5-main-ar.md`
- `docs/qualification/round-5-routeros-ar.md`
- `docs/qualification/round-6-ar.md`
- `docs/qualification/standards.csv`

## قبل الاعتماد

- الخطر المتبقي — الباقي يشمل التشغيل المستقل الكامل ودورة أوامر الإدارة والعمال والأجهزة والتطبيقات والتعافي على العتاد الفعلي. لا يوجد اعتماد إنتاج.
- الدليل الخارجي — الحزمة الميدانية وأدلة CI على نفس الرأس وموافقة المالك المنفصلة.
- التراجع — ارجع في مختبر منفصل إلى حزمة آخر نسخة سليمة مع حفظ الأدلة. لا تعدّل سجل main ولا تعكس قيدًا ماليًا أو تحذف هجرة مطبّقة.
- الخطوة التالية — راجع فرق الفرع كاملًا ثم ارفع بإذن المالك إلى فرع الطلب 4 فقط. بعد الفحص يلزم قرار منفصل للدمج بعملية squash واحدة.
