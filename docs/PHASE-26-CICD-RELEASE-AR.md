# المرحلة 26 — حوكمة CI/CD الموحدة والجاهزية لإصدار v25.0.0

## ملخص الحوكمة المضافة
1. **سير عمل GitHub Actions الموحد (`.github/workflows/phase21-26-governance-gates.yml`)**:
   - يعمل بأقل صلاحية (`permissions: contents: read`) عند كل `push` أو `pull_request` على `main`.
   - ينفذ وظيفة `governance-static-gates` لتشغيل جميع بوابات المراحل 21–26 دفعة واحدة.
   - ينفذ وظيفة `docker-production-build` للتحقق من `docker compose config` وبناء صورتي `Dockerfile.backend` و`Dockerfile.frontend` فعليًا بـ Buildx لمنع أي تراجع مستقبلي.
2. **المشغّل الموحد (`scripts/run-phases-21-26-gates.sh`)**:
   - يجمع فحوص المراحل 21 و22 و23 و24 و25 وفحص YAML لسير عمل CI في أمر واحد.

## حصيلة المراحل 21–26
- **المرحلة 21**: إصلاح Dockerfiles إلى `node:22-alpine` + `pnpm@11.21.0` + `.next/standalone` + `.dockerignore` + توسيع `docker-compose.prod.yml` + مطابقة `prisma`/`@prisma/client` إلى `^6.19.0`.
- **المرحلة 22**: إغلاق ثغرة عدم المصادقة في `/api/hotspot/vouchers/validate` + تعميم Zod وRateLimit على الشراء العام والتسجيل والتحقق الإداري + تعقيم 100% لمواضع `dangerouslySetInnerHTML`.
- **المرحلة 23**: ترحيل 782 استدعاء `console.*` عبر 379 ملفًا في الخادم إلى `Pino` + إنشاء عقد `WhatsAppProvider`.
- **المرحلة 24**: إضافة 3 فهارس مركّبة على `hotspot_vouchers` (هجرة #26 متحقّقة بـ SHA-256) + توسيع `shared-types` + تحويل 63 كتلة `catch (e: any)` إلى `unknown`.
- **المرحلة 25**: توحيد `ADEN_TIMEZONE` و`nowAden()` وترحيل 88 مرجعًا عبر 33 ملفًا + تنظيف مثال `Bank BCA`.
- **المرحلة 26**: تفعيل بوابات CI/CD الموحدة وبناء Docker الآلي.

## أمر التحقق الموحد
```bash
bash scripts/run-phases-21-26-gates.sh
```
