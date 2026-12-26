# المرحلة 22 — تحصين طبقة API وإغلاق ثغرات الأمان (P1)

## أبرز الإصلاحات المنفّذة
1. **إغلاق ثغرة عدم المصادقة في `POST /api/hotspot/vouchers/validate`**:
   - كان المسار يسمح لأي طرف غير مصادق بإرسال `validateAll: true` لتنفيذ تحديث جماعي على جدول `hotspotVoucher` أو تخمين أكواد الكروت.
   - تم تقييده بمصادقة مزدوجة (`x-cron-key` عبر `timingSafeSecretEqual` أو صلاحيات الإدارة `vouchers.view` / `vouchers.generate` / `hotspot.manage`)، مع إضافة `RateLimitPresets.moderate` و`parseBody` (Zod) و`logError` (Pino) وإزالة `any`.
2. **تحصين المسارات العامة المُعدِّلة ضد الإغراق (Flooding)**:
   - إضافة `RateLimitPresets.strict` و`parseBody` (Zod) إلى `POST /api/evoucher/purchase` و`POST /api/registrations`.
3. **تحصين مسارات التحقق الإداري من الحمولات الضخمة**:
   - إضافة `parseBody` (Zod) مع حدود طول صارمة في `POST /api/admin/auth/verify` و`POST /api/admin/auth/verify-2fa` إلى جانب `RateLimitPresets.auth`.
4. **إغلاق آخر موضع `dangerouslySetInnerHTML` غير معقّم في الواجهة**:
   - تغليف معاينة قوالب واتساب في `frontend/src/app/admin/whatsapp/templates/page.tsx` بدالة `sanitizeHtml()` ليصبح 100% من المواضع الديناميكية في الواجهة معقّمة.
5. **تدقيق روابط `http://` في تطبيقات Flutter**:
   - التحقق من جميع المواضع الـ 18: ثبت أنها فحوص بادئة URL أو اختبارات وحدة تتحقق من رفض/ترقية `http://` إلى `https://` ولا توجد روابط إنتاجية غير مشفّرة.

## أمر التحقق
```bash
bash scripts/phase22-security-gate.sh
```
