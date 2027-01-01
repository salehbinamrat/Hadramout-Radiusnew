# حدود الأدلة وإعادة التجربة

## متابعة 1 يناير 2027

`second-*.txt` مقتطفات مفلترة من المجموعات التي انتهت برمز صفر. بصمة المرشح `54854c6f064a385ca87faab3f0d50b1f2f5e7760`. تسمي بادئة release إعادة الاختبار المحلي فقط. لم تُنشأ حزمة تشغيل للنشر. تتضمن second-load جولتين تحضيريتين سابقتين تقارنان بالقياس الأخير، ولا تستخدمان لإثبات المرشح. الأزمنة في مصفوفة القبول للمجموعات بما فيها إعداد SQL. الصف المحجوب يعرض دليل الجزء المتاح وسبب غياب دليل القبول المطلوب. لا تجمع الأزمنة أو عدد الاختبارات عبر الصفوف.

في بيئة منفصلة بالمواصفات أسفل الصفحة استخدم دليلًا مؤقتًا خاصًا وفارغًا لكل تشغيل. لا تورّث أي اتصال خارجي. اختبر قاعدة واحدة في المرة على المنافذ المحلية المتاحة. تحتاج owners-ui إلى Chromium وملف CSS المجمّع ومسار لصور المختبر. يختبر owners-ui المعالجات الفعلية بوسيط مصادقة إداري ونقل جهاز مختبريين. شغّل المرشحات التالية من جذر المشروع بأسماء القواعد المحمية في المثبّت.

```bash
unset DATABASE_URL
export V24_DISPOSABLE_DB=yes RADIUSPLUS_LAB_MARIADB=1
export CHROMIUM_PATH=/usr/bin/chromium
export LOGIN_SCREEN_DIR="$LAB_TMPDIR" OWNERS_SCREEN_DIR="$LAB_TMPDIR"
for scenario in outage owners owners-ui presence devices starlink-pressure cohort
do
  LAB_SCENARIO="$scenario" bash scripts/central-failover.lab.sh || exit 1
done
LAB_SCENARIO=scope LAB_QR_VERIFY=yes LAB_SCOPE_LABELS=yes bash scripts/central-failover.lab.sh
dir=docs/qualification/central-radius-remediation/EVIDENCE
python3 "$dir/transfer.py"
python3 "$dir/upgrade46.py"
for suite in antenna-access antenna-retention voucher-pdf voucher-access payment-receipts dashboard-financials laporan session-scope pppoe-session-sync voucher-export collector-selection collector-receipt-mariadb collector-retirement agent-stock
do
  python3 "$dir/isolated.py" "$suite" || exit 1
done
node --import ./backend/node_modules/tsx/dist/loader.mjs frontend/scripts/p0-login-browser.mjs
(cd backend && node --conditions=react-server --require tsx/cjs --test tests/manager-release.lab.cjs)
```

يختبر scope المقروئية اختياريًا بأدوات Python المدرجة في جدول المصادر في بيئة معزولة. التسجيل البصري محصور في حقل النطاق من قالب التجربة، ويحظر الملف الموجود سلفًا. تنفذ checks أوامر pnpm typecheck وlint وtest ثم build لكل حزمة مع مدير pnpm المحدد. اختبر build-policy بيانات خادم وهيئات APK مصطنعة. اختبر template ملفات البوابة في Chromium دون اتصال.

### إخفاقات قبل الإعادة

- كشف ربط محاولة R12 اختلاف دقة بدء الجلسة. بعد تصحيح المطابقة نجحت حالات المنع والعودة وإعادة الدخول. كشف فحص حد القص وجود حبر في البكسلات الطرفية مع نجاح استخراج النص وفك QR. أُعيد الاختبار بعد تصحيح الهامش.
- أوقفت حماية المنافذ مختبرًا أثناء تشغيل مستمع آخر. نُفّذ بالتتابع. صُححت بيانات الإصدار المفقودة وقيم عينة الأرشفة والتوقعات الخاصة بالبادئة في المثبّت. لا تُحتسب المحاولات المقطوعة نجاحات.
- احتاج بناء Next.js المؤقت ربط اعتمادات pnpm لتتبّع pino. واجهت إعادة البناء ENOSPC وانخفضت المساحة عن حد النسخ الاحتياطي في ستة اختبارات. بعد تنظيف قواعد التجربة المنتهية وفصل البناء عن الاختبارات تكرر الفحص دون خفض الحد. احتاج اختبار البيانات الوصفية شرط react-server واحتاج القالب محمّل tsx للحزمة الخلفية.
- تعذر الحصول على Flutter SDK عبر مسار التنزيل المتاح الذي أعاد HTTP 403. لا دليل تشغيل Flutter أو محاكي Android. قناة FCM في اختبار المحصل بديلة محلية.

رفض مستودع محرك Prisma طلب ملف التحقق الأصلي HTTP 403 حتى عند إعادة المحاولة. لم يُعطّل فحص البصمة. نجحت دالتا `validate({schemas: [[path, datamodel]]})` و`getDMMF({datamodel})` في `@prisma/internals` المثبت 6.19.3 باستخدام WASM بعد تصحيح شكل معامل schemas. النتيجة 191 نموذجًا و40 تعدادًا. يُسجل تشغيل CLI الأصلي محجوبًا. أكدت أداة حدود التفويض سلامة مدخلات مخطط 47 في المختبر ورفض تصريح إصدار 45.

جرى تنفيذ quiet بإعادة transfer ثلاث مرات دون تشغيل مجموعات متزامنة. تقيس pressure تنفيذ starlink-pressure بمستندات مصطنعة ومحرك الفوترة الحقيقي مع تشغيل مختبر الراديوس. تقيس load سيناريو cohort بأربع درجات حمل.

## سجل الجولة الأولى

المصدر المختبر للمنتج هو 89bbc55963b36693b9caae9f660db174003766de. تاريخ القياس 2027-01-01 UTC وفق بيئة التنفيذ. ملفات txt مقتطفات منتقاة لا تتضمن حمولات RADIUS أو بيانات جلسات مصادقة. الأزمنة المعروضة في المصفوفة زمن المجموعة بما فيه تشغيل قاعدة مؤقتة. الرمز — يعني عدم تسجيل وقت مستقل للحالة.

جرى تشغيل أوامر المشروع pnpm typecheck وpnpm lint وpnpm test وpnpm build مع الاعتماديات المثبتة وتعطيل إعادة التثبيت التلقائي لمدير الحزم. استُخدم مجلد بناء مؤقت من أرشيف بصمة Git وقفل pnpm مطابق مع سر NextAuth مولّد لحظيًا. استُخدم محول MariaDB المختبري. لم يُبنَ بيان إصدار موقّع.

في بيئة Linux معزولة استخدم مستخدمًا عاديًا، ولا تورّث DATABASE_URL. يتطلب المختبر قوالب FreeRADIUS 3.2.7 وحزم Debian وعميل radclient وMariaDB 11.8.9. يحدد FR_TEMPLATE دليل القوالب وLAB_ROOT جذر الحزم وLAB_TMPDIR دليلًا خاصًا مؤقتًا. لا تستخدم مفاتيح حقيقية. لا يشغَّل مختبر الانقطاع إلا في هذه البيئة.

```bash
export V24_DISPOSABLE_DB=yes
for scenario in remediation presence scope owners upgrade devices outage
do
  LAB_SCENARIO="$scenario" bash scripts/central-failover.lab.sh || exit 1
done
python3 docs/qualification/central-radius-remediation/EVIDENCE/upgrade46.py
python3 docs/qualification/central-radius-remediation/EVIDENCE/transfer.py
```

يستخدم upgrade46.py نفس مثبت المختبر مع عينة حالات الملكية وفحص ما قبل الترحيل. يضيف transfer.py تجربة انتقال المشترك بين جهتين بعد إعداد العينة. يوجد في preflight.txt دليل تبنٍ وحيد وثلاثة حالات مراجعة وواحدة غير مسندة. لا توجد دفعة مرتبطة بالشبكات الخمس المتعارضة في هذه العينة. كرتا الترقية قديمان واختبار الكروت المتبنّاة مستقل.

استُخدمت أسماء قواعد وحواجز الأمان المطلوبة لاختبارات dashboard-financials وlaporan وprint-stock وvoucher-access في نسخ تشغيل مؤقتة من المثبّت ذاته. تحقّق كل ملف من تطابق TEST_DATABASE_URL مع عنوان مختبره. استخدم اختبار owners-ui Chromium وCSS من البناء الحالي مع معالجات الخادم وقاعدة حقيقية ونقل HTTP بديل وجلسة مدير عام مختبرية. اختبر p0-login-browser قالبًا دون اتصال. الصور ذات المدخلات الحساسة مقنّعة. لا تحل هذه التجارب محل أجهزة ميدانية.

معايير القراءة في المصفوفة هي نتيجة إعادة تشغيل الحالة ضمن طبقتها. لا توجد نتائج تشغيل للدور على خادم خارجي. لا توجد حالة اعتماد أو دمج مرتبطة تلقائيًا بنجاح pnpm.

آخر بصمة اختبارات قبل جمع الأدلة هي `210e44ec78723cd3ff785941e846844bca01a263`. التغيير منذ بصمة شفرة المنتج يخص ملفي المختبر فقط. أعيد تشغيل owners-ui وremediation وtransfer.py. سجّل المتصفح تجربة R36 بزمن مجموعة 12.803 ثانية واستمرت مجموعة اختبار R30 المستقلة 15.159 ثانية. تخص الأزمنة السابقة في duration.txt الجولة الأساسية.

أُعيد تشغيل [مجموعات المشروع](retest.txt) عند بصمة الاختبارات. في المحاولة الأولى توقّف مدير الحزم قبل أي اختبار عند فحص إعادة التثبيت. عند استخدام الحزم المثبتة تعطل 6 اختبارات نسخ احتياطي بسبب انخفاض مساحة الدليل المؤقت إلى 461 MiB دون حد 512 MiB، وفشل تحميل v24-runtime لغياب محوّل Prisma في بيئة تلك المحاولة. بعد إنهاء قواعد المختبر المؤقتة وتحرير مساحتها وتحديد RADIUSPLUS_LAB_MARIADB=1 في العملية، نجحت المجموعات دون تعديل اختبارات النسخ الاحتياطي أو تعطيل شرط المساحة. استُخدم الأمر التالي مع حزم مساحة العمل المثبتة مسبقًا.

```bash
unset DATABASE_URL
RADIUSPLUS_LAB_MARIADB=1 pnpm --config.verify-deps-before-run=false test
```

## إعادة تجربة المتابعة الثالثة

المقتطفات `third-*.txt` من آخر تشغيل ناجح لكل مجموعة. الأوقات مدد مجموعات مستقلة ولا تُجمع عند التداخل. البصمة الوظيفية `38c3eeeaf0700da8cdddc7107208746c18291de5`، واختبار طبقات الخريطة الإضافي في `8fb834c942fb0cab586745a7de1bd6ab65f4037e`. لا تضم الملفات أسرار الاختبار ولا تعني لقطات Chromium هاتفًا حقيقيًا. صور origin-admin وorigin-manager وtransfer-preview من هذه الجولة. صور الجولة السابقة شواهد مساندة.

استعمل بيئة المختبر أعلاه مع قاعدة منفصلة لكل تشغيل ومنافذ loopback شاغرة. اختبر مسار النقل بعد اكتمال إنشاء المخطط، ثم أعد التجربة من قاعدة مأهولة. اشترط `LAB_QR_VERIFY=yes` مع zxing-cpp عند التحقق من طباعة النطاق في scope. شغّل اختبار الحمل منفردًا.

```bash
D=docs/qualification/central-radius-remediation/EVIDENCE
for scenario in owners owners-ui scope presence devices outage remediation
do
  LAB_SCENARIO="$scenario" bash scripts/central-failover.lab.sh || exit 1
done
python3 "$D/transfer.py"
python3 "$D/upgrade46.py"
for suite in agent-stock antenna-access antenna-retention audit-finance collector-receipt-mariadb collector-retirement collector-selection dashboard-financials import-stock invoice-retention laporan payment-receipts pppoe-session-sync session-scope voucher-access voucher-export voucher-pdf
do
  python3 "$D/isolated.py" "$suite" || exit 1
done
LAB_SCENARIO=cohort LAB_MIXED=yes bash scripts/central-failover.lab.sh
(cd backend && node --conditions=react-server --import tsx --test tests/manager-release.lab.cjs)
node deploy/check-migration-history.mjs files
node scripts/delegation-boundary-lab.mjs "$(git rev-parse HEAD)"
```

أُعيد التحقق ببناء الحزم بعد اختبارات القبول. شُغّل كل بناء في مجلد مخرجات مؤقت لضيق مساحة التخزين ثم أُزيل المجلد المؤقت. احتفظت تقارير الأحمال بمقاييس المئينات والمعدلات الفعلية. المصادقة في اختبارات التحمل تتم عبر FreeRADIUS، وقراءات مسؤول الشبكة تستخدم معالج الطلب داخل عملية المختبر.
