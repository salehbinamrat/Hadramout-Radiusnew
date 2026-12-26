# تدقيق أمن مسارات API وتوحيد تحقق المدخلات (Phase 14)

- **إجمالي مسارات API المفحوصة**: `477` مسارًا في `backend/src/app/api/**/route.ts`
- **المسارات المحمية بحارس صلاحيات / جلسة / مفتاح سري أو معطلة (410)**: `374/477`
- **المسارات المغطاة بتحقق Zod (بما فيها الطبقة المركزية الجديدة)**: `33/477`

## الطبقة المركزية المضافة
- `backend/src/server/validation/request-validator.ts`: دالة `parseJsonBody(request, schema)` لإرجاع استجابات 400 موحدة ومؤمّنة ضد CWE-20، ودالة `timingSafeSecretEqual` لمقارنة المفاتيح السرية بزمن ثابت (constant-time).
- `backend/src/server/validation/api-schemas.ts`: مخططات Zod v4 الموحدة لمسارات:
  1. `POST /api/billing/first-invoice-preview`
  2. `POST /api/whatsapp/broadcast`
  3. `POST /api/network/auto-connect`
  4. `POST /api/network/vpn-client`
- ترقية `POST /api/agent/record-sales` إلى مقارنة سرية بزمن ثابت `timingSafeSecretEqual` وإزالة UTF-8 BOM الزائد.
