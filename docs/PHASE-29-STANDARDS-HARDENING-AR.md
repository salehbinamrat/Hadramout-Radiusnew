# المرحلة 29 — تحصين المعايير الدولية (BlastRADIUS وCSP وbcrypt 12 والإغلاق السلس)

## ما تم إنجازه وفق المرجعيات الرسمية
1. **تخفيف ثغرة BlastRADIUS (`CVE-2024-3596`) في `backend/freeradius-config/clients.conf`**:
   - ترقية `require_message_authenticator` من `no` إلى `auto` في عميلي `localhost` و`localhost_ipv6`.
   - ترقية `limit_proxy_state` من `no` إلى `auto` وفق توصية FreeRADIUS الرسمية، مما يحمي راوترات RouterOS v7 فورًا مع بقاء التوافق مع عملاء v6 الأقدم.
   - *(خطوة ميدانية موصى بها لاحقًا)*: بعد التأكد من تحديث كل راوتر، حوّل العميل إلى `yes` وفعّل RadSec (RFC 6614 / TCP 2083) عبر الروابط غير الموثوقة.
2. **تشديد سياسة أمان المحتوى (`CSP`) في `frontend/next.config.ts`**:
   - إزالة `'unsafe-eval'` تلقائيًا في بيئة الإنتاج (`NODE_ENV === 'production'`) وفق دليل Next.js 16 الرسمي وOWASP.
3. **توحيد تكلفة التشفير `bcrypt` إلى `12`**:
   - رفع عامل التكلفة من `10` إلى `12` في كافة مسارات إنشاء/تعديل كلمات المرور تحت `backend/src` (`users` و`technicians` و`technician/profile`) لتتطابق مع `agent-login.ts`.
4. **الإغلاق السلس لـ Prisma (`SIGTERM`/`SIGINT`) في `backend/src/server/db/client.ts`**:
   - إضافة معالجي `process.once('SIGTERM')` و`process.once('SIGINT')` لاستدعاء `prisma.$disconnect()` بأمان عند إعادة التشغيل أو النشر المتدرج في Docker/PM2.

## أمر التحقق
```bash
bash scripts/phase29-standards-security-gate.sh
```
