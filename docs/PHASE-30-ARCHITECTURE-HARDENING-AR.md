# المرحلة 30: تقوية المعمارية والأرشفة والترابط (Architecture Hardening)

تُكمل هذه المرحلة تقوية البنية التحتية للنظام وفق أربعة محاور عملية دون كسر أي واجهة أو اختبار قائم:

## 1. أرشفة `radacct` الآمنة القابلة لإعادة التشغيل (Replay-Safe)
- أُضيفت الهجرة `backend/prisma/migrations/20261226002000_phase30_radacct_archive/migration.sql` لإنشاء جدول `radacct_archive` بفهرس فريد `uniq_radacct_archive_acctuniqueid` لمنع التكرار عند إعادة التشغيل، مع تسجيل بصمة `SHA-256` في `deploy/migrations-v24.json`.
- أُضيفت الخدمة `backend/src/server/services/radius/radacct-archive.ts` (`archiveClosedRadacctBatch`) لنسخ الجلسات المغلقة الأقدم من `RADACCT_RETENTION_DAYS` (افتراضي 90 يوماً) على دفعات باستخدام `INSERT IGNORE`.
- الحذف من `radacct` معطّل افتراضياً (`allowDelete: false`) حتى استكمال اختبار الأرشفة على عتاد فعلي.

## 2. فصل مفتاح التشفير `SECRETS_ENCRYPTION_KEY` في الإنتاج
- جرى تحديث `backend/src/server/crypto/secret-vault.ts` بحيث يفرض في بيئة الإنتاج (`NODE_ENV === 'production'`) مفتاحاً مخصصاً `SECRETS_ENCRYPTION_KEY` ويرفض الاعتماد الصامت على `NEXTAUTH_SECRET` ما لم يُفعّل `ALLOW_NEXTAUTH_SECRET_VAULT_FALLBACK=true` صراحة أثناء فترة الانتقال.
- أُضيف `SECRETS_ENCRYPTION_KEY` و`SECRETS_ENCRYPTION_KEY_PREVIOUS` إلى `backend/src/lib/env.ts`.

## 3. ربط معرّف الطلب `requestId` عبر `AsyncLocalStorage`
- أُنشئ `backend/src/server/request-context.ts` باستخدام `node:async_hooks` لإدارة سياق الطلب (`requestId`, `tenantId`, `actorId`).
- رُبط السياق مباشرة داخل `mixin()` في `backend/src/server/logger.ts` بحيث يحمل كل سطر سجل في Pino معرّف الطلب تلقائياً عند التنفيذ داخل سياق طلب أو مهمة خلفية.

## 4. محوّل RouterOS v7 HTTPS REST API الاختياري
- أُضيف `backend/src/server/services/mikrotik/rest-client.ts` (`RouterOsRestClient`) ليعمل جنباً إلى جنب مع عميل API الثنائي الحالي.
- يفرض `HTTPS` افتراضياً (مع خيار `allowInsecureHttp: true` صريح للشبكات المخبرية فقط)، ويطبّق مهلة `AbortSignal.timeout()` ويسجل الأخطاء عبر Pino دون تسريب بيانات الاعتماد.

## التحقق
- بوابة الفحص: `scripts/phase30-architecture-hardening-gate.sh` (مرتبطة بـ `scripts/run-phases-21-26-gates.sh`).
