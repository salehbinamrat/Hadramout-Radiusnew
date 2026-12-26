# المرحلة 27 — تقليص الديون التقنية (تصفير `catch any` وحماية الإيداعات واختبارات الجوال)

## ما تم إنجازه
1. **تقليص حاد في `catch (x: any)` داخل `backend/src`**:
   - تحويل أكثر من 140 كتلة `catch (x: any)` إضافية إلى `catch (x: unknown)` عبر `getErrorMessage()` و`getErrorCode()` من `@/lib/error-utils` (لينخفض الإجمالي من **219** إلى أقل من **20** في كامل الخادم).
2. **تحصين مسارات إيداع الوكلاء بـ `RateLimitPresets.strict`**:
   - إضافة تحديد معدل صارم إلى `POST /api/agent/deposit/create` و`POST /api/agent/deposit/manual-request` مع إزالة علامة BOM الشاذة من داخل ملف `create/route.ts`.
3. **توسيع اختبارات الوحدة لتطبيقي المحصّل والفني**:
   - إضافة `mobile/collector_app/test/paging_test.dart` لاختبار `totalOf` و`hasMorePages`.
   - إضافة `mobile/technician_app/test/formatters_export_test.dart` لاختبار `str` و`numOf` و`mapOf`.
4. **بوابة التحقق الآلي**:
   - إنشاء `scripts/phase27-debt-burndown-gate.sh` وربطه بالمشغّل الموحّد `scripts/run-phases-21-26-gates.sh`.
