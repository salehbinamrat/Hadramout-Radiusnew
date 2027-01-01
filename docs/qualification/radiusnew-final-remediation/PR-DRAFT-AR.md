# مقترح مراجعة حماية الأرشيف وفصل صلاحيات السحب وتقييد الطباعة وتتبع الفصل

> [نتيجة متابعة الحالات الـ66](FOLLOWUP-66-AR.md) · [فحص الحماية المحدّث](BOUNDARY-66-AR.md) · [قرار الجاهزية الحالي](RELEASE-READINESS-AR.md). مسودة محلية بلا رفع.

المصدر المحلي fix/archive-protection-and-removal-scope والهدف المقترح main عند 013925a. لا طلب منشور بهذا التغيير. تؤجّل الإجازة إلى حين استيفاء [ضوابط القبول](RELEASE-READINESS-AR.md).

## ما يراجعه الفريق

- راجع قرار الحماية [قبل](evidence/B02-before.txt) وبعد [الإصلاح](evidence/removal.txt). وجود سجل مانع مستقل عن صحة جمعه. دقق في التغطية والهوية عند تكرار الجلسة.
- راجع استعمال RETIRE_ONLY والحقوق الإضافية والرفض عند نقص تفويض وجهة أو عند تغيير الجلسة. قارن المعاينة بالتثبيت والإيصال بعد انقطاع الاستجابة.
- راجع طبعة ألف كرت في جزأين، وإعادة فحص الشبكة ومراجعة المخزون عند تغير الدفعة. راجع صلاحيات الأجهزة والتوافق مع الهويات الخمس.
- تتبع تنفيذ الفصل من الإزالة إلى الالتزام، ثم الحجز والإرسال وانتظار Stop والمراجعة. لا اعتماد لإنهاء يدوي عند فقد الاتصال.
- افحص [التعديلات](CHANGED-FILES.tsv) و[نتائج التحقق](IMPLEMENTATION-REPORT-AR.md) و[سجل الموانع](FIELD-ACCEPTANCE-AR.md). لا تغيير على VERSION أو الترحيلات أو تصريح الصيانة. لا تنفّذ ترقية أو إعادة نشر كجزء من المراجعة.

## تحقق محلي قابل للإعادة

استخدم بيئة مشروع منعزلة واعتماديات القفل ومحركات Prisma الموثوقة. افصل اختبارات النظام عن قاعدة الإنتاج. يحتاج مشغل الراديوس نسخة محلية لحزمة FreeRADIUS وقالبها ومنافذ المختبر المتاحة ومستخدمًا غير جذر. يتوقف المشغل عند وجود DATABASE_URL موروث. شغّل السيناريوهات تباعًا. يفترض مثال الاختبارات أن FR_TEMPLATE وLAB_ROOT قد عُرّفا في بيئة المختبر. تتطلب تجربة المتصفح أيضًا VOUCHER_TEST_SHOTS وOWNERS_CSS وCHROMIUM_PATH.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
RADIUSPLUS_LAB_MARIADB=1 pnpm test
node deploy/check-migration-history.mjs files
pnpm --dir backend exec prisma validate --schema=prisma/schema.prisma
V24_DISPOSABLE_DB=yes LAB_SCENARIO=removal bash scripts/central-failover.lab.sh
V24_DISPOSABLE_DB=yes LAB_SCENARIO=owners bash scripts/central-failover.lab.sh
V24_DISPOSABLE_DB=yes LAB_SCENARIO=failover bash scripts/central-failover.lab.sh
V24_DISPOSABLE_DB=yes LAB_SCENARIO=outage bash scripts/central-failover.lab.sh
V24_DISPOSABLE_DB=yes V24_CHECKPOINTS=yes LAB_SCENARIO=upgrade bash scripts/central-failover.lab.sh
node scripts/delegation-boundary-lab.mjs "$(git rev-parse HEAD)"
```

أعيد تأهيل مدخلات الفحص المختبري محليًا. شغّل أيضًا `node scripts/test-delegation-boundary-lab.mjs` و`node scripts/check-mobile-lineage.mjs` واختبر سيناريو `coa` على حلقة محلية. راجع تغييرات السماح بدعوات الهوائيات وفحص القراءة وصلاحية الصحن وإعادة إثبات الهوية قبل الحفظ. لا تُصدر تصريح صيانة أو تحرك وسمًا.
