# المرحلة 39 — منظومة إشعارات الواتساب الاحترافية (Meta Cloud API + Evolution v2 + Anti-Ban)

## ما تم تنفيذه
1. **دعم المزودين العالميين المعتمدين (`whatsapp.service.ts`)**:
   - **Meta Official WhatsApp Cloud API (`meta_cloud`)**: إرسال رسمي عبر `graph.facebook.com/v21.0` بصفر خطر حظر ومعالجة أكواد أخطاء Meta (`130429`, `131056`, `132015`).
   - **Evolution API v2 (`evolution`)**: دعم بوابة Evolution مفتوحة المصدر مع تأخير تلقائي لكل رسالة.
2. **طبقة الحماية من الحظر (Anti-Ban) في `wa-service.js` والبث الجماعي**:
   - تأخير عشوائي (**Random Jitter**) وسقف إرسال يومي قابل للضبط (`WA_DAILY_BROADCAST_CAP`) في `sendBroadcast` للحد من حظر الأرقام.
   - **Exponential Backoff** عند انقطاع جلسة Baileys + تهدئة بعد إعادة الاتصال + توقف 5 دقائق عند أخطاء `429/463` + محاكاة الكتابة (`composing` -> `paused`) + مصادقة `WA_SERVICE_API_KEY`.
3. **تأمين الويبهوك والمزودين**:
   - تحقق `GET hub.challenge` وتوقيع `X-Hub-Signature-256` (HMAC-SHA256 على الـ raw body) لـ Meta Cloud API، و`WHATSAPP_WEBHOOK_SECRET` لبقية المزودين، ودعم رسائل Evolution API v2.
   - إخفاء `apiKey` في `GET /api/whatsapp/providers` مع `no-store` وحماية `apiUrl` ضد SSRF.
