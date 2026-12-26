# المرحلة 38 — منظومة النسخ الاحتياطي الاحترافية (3-2-1-1-0 + Google Drive + تيليجرام)

## ما تم تنفيذه
1. **إصلاح الأخطاء البرمجية والأمنية**:
   - تفعيل مسار اختبار تيليجرام الفعلي `/api/backup/telegram/test` (كان Placeholder).
   - إضافة `--events` ونطاق `full | critical` في `mariadb-dump` (`backup-mariadb.ts`).
   - معالجة حد `50 MB` في تيليجرام عبر منع إعادة ضغط `.gz`/`.enc`، تصحيح `MIME type`، والتقسيم التلقائي لأجزاء `45 MB` مع بصمة `SHA-256` ودعم `Local Bot API` حتى `2 GB`.
   - تحويل حفظ إعدادات النسخ الاحتياطي إلى `prisma.$transaction` ذرّي مع إخفاء التوكن وتشفير Service Account JSON بـ `AES-256-GCM` و`Cache-Control: private, no-store`.
   - تأمين `/api/telegram/send-backup` بـ `requireGlobalOperation` و`workloadGuard` و`logActivity` وتحديث سجل النسخ.
2. **فصل الجدولة التلقائية وسياسة الاحتفاظ GFS**:
   - جدولة تلقائية محلية مستقلة (`autoLocalEnabled`) لا تتوقف عند تعطيل تيليجرام، مع سياسة GFS (`يومي + أسبوعي + شهري`).
3. **تكامل Google Drive API v3 (Resumable Chunked Upload)**:
   - خدمة `backup-gdrive.ts` بدون تبعيات خارجية، ترفع بأجزاء `4 MB` قابلة للاستئناف مع إعادة المحاولة عند أخطاء `5xx` وتنظيف النسخ القديمة سحابياً.
4. **واجهات الويب وتطبيق الأدمن + إصلاحات الفحص**:
   - تحديث `/admin/settings/database` وتطبيق `admin_app` بالجدولة وGoogle Drive وتيليجرام وفحص الاستعادة المعزول (`/api/backup/drill`).
   - إصلاح خطأ `404` في تسجيل خروج الأدمن (`/api/admin/auth/logout-log`) وتوحيد الألوان غير المتناسقة مع الهوية العنابية.
