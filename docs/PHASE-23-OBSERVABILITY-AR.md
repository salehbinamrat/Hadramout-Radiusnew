# المرحلة 23 — الرصد الإنتاجي الموحد (Pino) وفصل مزوّد واتساب

## ما تم إنجازه
1. **توحيد السجلات المهيكلة عبر Pino في كامل الخادم (`backend/src`)**:
   - ترحيل **782** استدعاءً لـ `console.log/info/warn/error/debug` عبر **379** ملفًا في `backend/src` إلى `@/server/logger` (`logInfo` / `logWarn` / `logError` / `logDebug`) مع الحفاظ التلقائي على إخفاء الحقول الحساسة (`REDACT_PATHS` في `logger.ts`) ومنع تعارض الأسماء المحلية (مثل `logError as pinoLogError` في مسارات `verify` و`verify-2fa`).
   - الإبقاء على موضعين فقط داخل السلاسل النصية/التعليقات دون مساس.
2. **فصل عقد مزوّد واتساب (`WhatsAppProvider`)**:
   - إنشاء `backend/src/server/services/notifications/whatsapp-provider.interface.ts` كواجهة قياسية محايدة تفصل منطق الإشعارات عن الاعتماد المباشر على نسخة `@whiskeysockets/baileys` التجريبية (`rc.9`).
3. **بوابة التحقق الآلي**:
   - إنشاء `scripts/phase23-observability-gate.sh` لمنع أي تسرب مستقبلي لـ `console.*` أو تكرار استيراد `@/server/logger` في خط CI.

## أمر التحقق
```bash
bash scripts/phase23-observability-gate.sh
```
