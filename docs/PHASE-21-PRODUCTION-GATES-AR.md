# المرحلة 21 — إغلاق موانع النشر الإنتاجي (P0)

## ما تم إصلاحه في الشيفرة
1. **إصلاح `deploy/Dockerfile.backend` و`deploy/Dockerfile.frontend`**:
   - الترقية من `node:20-alpine` إلى `node:22-alpine` لتطابق شرط `engines.node >= 22`.
   - استبدال `npm ci --workspace` المعطوب بـ `corepack enable && corepack prepare pnpm@11.21.0 --activate` مع `pnpm install --frozen-lockfile`.
   - نسخ مخرجات Next.js `.next/standalone` فقط إلى صورة التشغيل غير الجذرية (`USER node`) لتقليل الحجم، وإضافة مرحلة `worker` لتشغيل `cron` و`wa-service` دون تكرار البناء.
2. **إنشاء `.dockerignore`** في جذر المستودع لاستبعاد `mobile/` و`docs/` و`node_modules/` والأسرار من سياق البناء.
3. **توسيع `deploy/docker-compose.prod.yml`**:
   - ترقية MariaDB إلى `mariadb:11.8` لتطابق بيئة التحقق.
   - إضافة خدمة `redis:7-alpine` بمصادقة إلزامية (`REDIS_PASSWORD`) وحفظ AOF.
   - إضافة خدمة `cron` (تتصل بـ `http://backend:3001`)، وملفي التشغيل الاختياريين `--profile whatsapp` لـ `wa-service` و`--profile radius` لـ `freeradius:3.2.7` مع ربط افتراضي آمن على `127.0.0.1` (`RADIUS_BIND_IP`).
4. **توحيد إصدار Prisma**: مطابقة `prisma` في `backend/package.json` و`pnpm-lock.yaml` إلى `^6.19.0` لتطابق `@prisma/client` (`6.19.3`).
5. **تهيئة `backend/wa-service.js`**: دعم متغير `WA_SERVICE_HOST` مع الإبقاء على `127.0.0.1` كقيمة افتراضية آمنة للتشغيل على الخادم المباشر.

## أوامر التحقق قبل الاعتماد الميداني
```bash
# 1. التحقق الثابت السريع على المستودع
bash scripts/phase21-field-gate-check.sh

# 2. بناء وتشغيل حزمة Docker الإنتاجية (مع Redis وMariaDB وCron)
docker compose -f deploy/docker-compose.prod.yml build
docker compose -f deploy/docker-compose.prod.yml up -d
docker compose -f deploy/docker-compose.prod.yml ps

# 3. التحقق الحي على مضيف Debian فعلي (systemd PID 1 + Docker + radclient)
bash scripts/phase21-field-gate-check.sh --live
```

## بوابات العتاد الميداني المتبقية (تُنفّذ خارج الحاوية المعزولة)
- تثبيت نظيف وإعادة إقلاع على مضيف Debian فعلي (`systemd PID 1`) وفق `docs/RP-01-INSTALLER-AR.md`.
- اختبار RouterOS v6 وv7 الحقيقي (Hotspot/PPPoE/CoA ACK وقطع WAN).
- توقيع الناشر الرسمي للإصدار وشهادة توزيع APK للتطبيقات الخمسة.
