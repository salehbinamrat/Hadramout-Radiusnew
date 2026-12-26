# المرحلة 25 — توحيد توقيت عدن (`Asia/Aden`) وتنظيف بقايا الهوية

## ما تم إنجازه
1. **توحيد دوال التوقيت إلى `Asia/Aden` في `backend/src/lib/timezone.ts`**:
   - إضافة التصدير الرسمي `ADEN_TIMEZONE = 'Asia/Aden'` و`ADEN_OFFSET = '+03:00'` و`nowAden()` و`nowAdenAsync()` و`startOfDayAdenToUTC` و`endOfDayAdenToUTC`.
   - الإبقاء على `nowWIB` و`WIB_TIMEZONE` كأسماء بديلة متوافقة (`@deprecated`) لعدم كسر أي اختبار أو سكربت خارجي.
   - ترحيل جميع الاستدعاءات الـ 36 داخل `backend/src` من `nowWIB()` إلى `nowAden()`.
2. **تنظيف بقايا الهوية غير اليمنية**:
   - استبدال مثال الدفع الإندونيسي `Bank BCA` في معاينة قوالب واتساب (`frontend/src/app/admin/whatsapp/templates/page.tsx`) بمثال محلي مناسب (`حوالة العمقي / الكريمي`).
3. **بوابة التحقق الآلي**:
   - إنشاء `scripts/phase25-localization-tests-gate.sh` للتحقق من صفر استدعاءات `nowWIB` متبقية في `backend/src`.

## أمر التحقق
```bash
bash scripts/phase25-localization-tests-gate.sh
```
