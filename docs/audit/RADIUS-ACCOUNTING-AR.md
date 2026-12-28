# الدخول المركزي والمحاسبة والفصل

> [الجولة الثانية عشرة](ROUND-12-AR.md) · بقي main عند `234b345`. نجحت فحوص [الطلب 6](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/6) الـ69 عند `0ef2809`. [تغييرات المراحل 57–60](round-12-local.tsv) حتى `9c86c4b` محلية. الدمج بانتظار موافقة المالك. لم يثبت تشغيل AWS الميداني والإنتاج معلّق.

> [تحديث الجولة الثامنة وأدلة الإصلاحات حتى d636047](ROUND-8-AR.md). السجل أدناه يخصّ بصمة الجولة السابعة.

**PARTIALLY_IMPLEMENTED** · حضرموت راديوس 24.0.9 · 27 ديسمبر 2026 · قرار الإنتاج **HOLD**

|المرجع|النسخة|
|---|---|
|كود المراجعة قبل تقارير التدقيق|f70e13d3a59141233311a72555f940455666b99e|
|آخر main مراجع|2ba2ea6f732623e901dca0ba4184346c683e5dfc|
|رأس الطلب 4 على GitHub|ef2020e42739ef084d31607616b247bfb6afaeb4|



## مسار المراجعة والنتيجة

**نطاق الفحص** — من حالة FreeRADIUS والجلسات إلى API والصلاحيات، وصولًا إلى قراءة NAS وصف radacct ومطابقة هوية الفصل. ملفات الدفعة وسجل الملفات يشملان تغيير الهجرة وتوافق الاستعادة.

**المثبت ضمن هذا النطاق** — LAB_VERIFIED لدخول PAP وCHAP ورفض كلمة غير صحيحة ورفض التزامن المعلّق. احتفظ مصدران محليان بمعرّف الجلسة نفسه وعدّادين 95 و75. اجتاز عداد 64 بت القيمة 4294967338. بقيت النهاية مغلقة بعد تكرار Stop وInterim متأخر. تكرر الدخول بعد إعادة تشغيل الخدمة مع إيراد وحيد لكل سيناريو.

**الخلل وسببه** — كان تقدير الغياب يعتمد على توقيت الجهاز وعمر السجل وحد أعلى 720 ساعة، مع إمكان الخلط بين قبول أمر الفصل وغياب الجلسة وبين الصف الحديث والقديم.

**الإجراء المنفذ** — الهجرة 40 تضيف receivedAt بتوقيت UTC للكتابات الحية من الخادم. لا تعبئة مخترعة للقديم. تضبط RADIUS_STALE_SESSION_MINUTES فترة السماح من 15 إلى 43200 دقيقة، والافتراضي 10080. تراعي المطابقة ثلاثة أضعاف الفاصل المسجل. يحتاج التنظيف اليدوي إلى غياب في قراءتين ناجحتين لنفس الراوتر وهوية صالحة وتطابق القيم لحظة التعديل. بقيت السجلات الملتبسة دون تغيير. يطلب الفصل سجلًا محددًا وتعرض الواجهة النقل والمحاسبة بصورة منفصلة.

## الأدلة

|البند|النتيجة|
|---|---|
|التشغيل والنجاح|FreeRADIUS 3.2.7 وMariaDB على loopback. نجحت تجربة الخدمة الحقيقية ومطابقة PPPoE على MariaDB في 13 حالة منها 502 صف، ومجموعة الجلسات المستهدفة 83 وتجربة تجميد الكرت 8. نجحت سيناريوهات المتصفح الستة بعد تصحيح التوقع.|
|الفشل والتحقق اللاحق|ظهر فشلان قبل إصلاح المطابقة. كشف المتصفح توقع نجاح عند قبول الأمر دون Stop، وصُحح بإضافة أدلة الحالات الثلاث.|
|المتخطى وغير المنفذ|لم تُجرّب أجهزة حقيقية أو انقطاع راوتر فعلي أو التحويل إلى الاحتياطي.|

تغطي النتائج كود المراجعة المبين أعلاه. [سجل الدفعات](changes.tsv) يفصل التعديلات حسب النسخة. اختبارات الأجهزة والبيانات الاصطناعية تبقى مختبرية. [نتائج GitHub](pr4-checks.tsv) تخص رأس الطلب السابق فقط.

## الملفات المراجعة والتغييرات

- `backend/prisma/migrations/20261227000400_radacct_receipt/migration.sql`
- `backend/prisma/schema.prisma`
- `backend/src/app/api/freeradius/cleanup-stale/route.ts`
- `backend/src/app/api/freeradius/status/route.ts`
- `backend/src/app/api/radius/coa/route.ts`
- `backend/src/app/api/sessions/disconnect/route.ts`
- `backend/src/server/services/radius/accounting-evidence.ts`
- `backend/src/server/services/radius/pppoe-session-sync.ts`
- `backend/src/server/services/radius/stale-sessions.ts`
- `backend/src/server/services/radius/verified-disconnect.ts`
- `backend/tests/central-radius.lab.cjs`
- `backend/tests/p0-stabilization.test.mjs`
- `backend/tests/phase8-production-hardening.test.ts`
- `backend/tests/session-reconciliation.test.mjs`
- `backend/tests/v24-local-update.test.mjs`
- `backend/tests/voucher-access.lab.cjs`
- `deploy/check-migration-history.mjs`
- `deploy/migrations-v24.json`
- `frontend/scripts/session-disconnect.test.mjs`
- `frontend/scripts/session-sync-browser.mjs`
- `frontend/src/app/admin/freeradius/status/page.tsx`
- `frontend/src/app/admin/hotspot/voucher/_components/VoucherAccess.tsx`
- `frontend/src/app/admin/sessions/disconnect.ts`
- `frontend/src/app/admin/sessions/useSessionDisconnect.ts`
- `scripts/phase5a/database-restore.py`
- `scripts/phase5a/populated-upgrade.py`
- `scripts/radiusplus-ci-summary.test.mjs`
- `scripts/radiusplus-maintenance-db-lab.sh`
- `scripts/radiusplus-switch-lab.sh`

- `backend/tests/pppoe-session-sync.lab.cjs`
- `backend/tests/import-wire.lab.cjs`
- `backend/tests/voucher-files.test.mjs`

## قبل الاعتماد

- الخطر المتبقي — أي كتابة على سجل حي قد تؤخر أهليته. ساعة مستقبلية أو غياب هوية موثوقة يستلزمان مراجعة. الإغلاق الإداري ليس برهانًا كافيًا على انقطاع الشبكة. العملاء القدامى الذين يرسلون اسمًا فقط يحتاجون تحديثًا.
- الدليل الخارجي — نموذج A وB مع Hotspot وPPPoE والتجوال والحصص والسرعة وCoA والفقد الحقيقي والتبديل للاحتياطي.
- التراجع — أوقف المطابقة اليدوية أولًا. اختبر عودة التطبيق السابق على نسخة مستعادة مع إبقاء العمود القابل للإفراغ والمشغّلات وعدم إعادة فتح السجلات المغلقة.
- الخطوة التالية — اختبر بدقة توجيه راوترين وصلاحية الحساب المشترك بمدد وتأخيرات متعددة. طبّق الخطوات 4–10 من قائمة الميدان.
