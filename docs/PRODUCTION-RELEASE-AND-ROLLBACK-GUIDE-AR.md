# دليل الإطلاق الإنتاجي والاسترجاع الآمن — Hadramout-RadiusPlus v24.0.9 (Phases 1–18)

## 1. ملخص الجاهزية المنجزة (المراحل 1–18)
- **الأمن والتحصين**: استبدال `Math.random()` بـ CSPRNG (`secure-random.ts`)، إزالة الاستعلامات الخام غير الممرّرة، تشغيل `wg`/`l2tp`/`radclient` عبر `argv` فقط بدون `shell` أو ملفات `/tmp`، فرض `TLSv1.2`، ومقارنة الأسرار بزمن ثابت (`timingSafeSecretEqual`)، وطبقة تحقق مركزية بـ `Zod`.
- **الرصد والتسجيل**: ترحيل السجلات إلى `pino` مع حجب الأسرار (`logInfo`/`logWarn`/`logError`) وإضافة قياسات الذاكرة في `/api/health`.
- **الهوية البصرية (الويب والجوال)**: توحيد الوضع النهاري على **التركوازي الزيتي اللماع والأبيض الناصع** (`#0F6B66 → #3F6B35` + `#FFFFFF`) مع حواف إطارات بارزة (`#6E9A94`/`#5B8A84` بسمك `1.5px`) وخلفيات خيارات متناسقة (`#E6F3F0`/`#CEE8E3`) ونصوص AAA (`#0A2423`) في `globals.css` و`mobile/shared_ui/lib/src/hadramout_theme.dart`.
- **الهيكلة والعقود**: تفكيك الصفحات العملاقة (`pppoe/users`، `vpn-client`، `vpn-server`، `invoices`)، وتوسيع `packages/shared-types`، وتصفير النصوص الإندونيسية المتبقية في الواجهة.

## 2. خطوات الإطلاق الإنتاجي عبر Docker Compose
1. أخذ نسخة احتياطية مشفرة لقاعدة البيانات MariaDB قبل أي ترقية:
   ```bash
   mariadb-dump --single-transaction --routines --triggers hadramout_radius | gzip > /backups/radius_$(date +%F_%H%M).sql.gz
   ```
2. التحقق من ملفات البيئة `backend/.env` و`frontend/.env` (بما فيها `DB_PASSWORD`, `DB_ROOT_PASSWORD`, `L2TP_PSK`, `CRON_API_KEY`).
3. تشغيل البناء والترحيل الآمن:
   ```bash
   docker compose -f deploy/docker-compose.prod.yml build
   docker compose -f deploy/docker-compose.prod.yml up -d
   docker compose -f deploy/docker-compose.prod.yml exec backend npx prisma migrate deploy
   ```
4. التحقق من الجاهزية والصحة:
   ```bash
   curl -fsS http://127.0.0.1:3001/api/health
   ```

## 3. خطوات الاسترجاع السريع (Rollback)
1. إيقاف الحاويات الجديدة واستعادة الوسم السابق (أو النسخة السابقة):
   ```bash
   docker compose -f deploy/docker-compose.prod.yml down
   ```
2. عند وجود تعديل مخطط قاعدة بيانات، استرجاع النسخة الاحتياطية:
   ```bash
   gunzip -c /backups/radius_<TIMESTAMP>.sql.gz | mariadb hadramout_radius
   ```
3. إعادة تشغيل النسخة المستقرة والتحقق من `/api/health` وحالة جلسات FreeRADIUS النشطة.
