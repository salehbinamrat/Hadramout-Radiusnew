# المرحلة 24 — فهارس MariaDB المركّبة، توسيع العقود المشتركة، وتقليص `any`

## ما تم إنجازه
1. **إضافة 3 فهارس مركّبة على جدول `hotspot_vouchers` (هجرة #26)**:
   - `idx_voucher_router_status_created (routerId, status, createdAt)` لمعالجة خطط المسح الكامل `ALL` عند تجميع 10,000–100,000 كرت عبر الراوترات.
   - `idx_voucher_agent_status_created (agentId, status, createdAt)` لتسريع قوائم ومستحقات الموزعين.
   - `idx_voucher_created_status (createdAt, status)` لتسريع البحث بيوم الإنشاء بتوقيت عدن.
   - تسجيل البصمة الرقمية SHA-256 للهجرة `20261226001000_phase24_voucher_composite_indexes` في `deploy/migrations-v24.json` وتحديث `deploy/check-migration-history.mjs` مع اجتياز فحص السلامة `node deploy/check-migration-history.mjs files`.
2. **توسيع `packages/shared-types`**:
   - إضافة `pagination.ts` (عقود الترقيم والتصفية بتوقيت عدن `Asia/Aden`) و`vouchers.ts` (عقود الكروت والدفعات والتجميع متعدد الراوترات) وتصديرهما من `index.ts`.
3. **تقليص استخدامات `any` بأمان في `backend/src`**:
   - إنشاء `backend/src/lib/error-utils.ts` (`getErrorMessage`, `getErrorCode`, `isPrismaErrorCode`).
   - تحويل كتل `catch (e: any)` الآمنة إلى `catch (e: unknown)` تلقائيًا مع التحقق من عدم وجود وصول لخصائص غير معرّفة.

## أمر التحقق
```bash
bash scripts/phase24-performance-types-gate.sh
```
