# المرحلة 33 — المزامنة التلقائية لحسابات ستارلينك (WebView معزول في التطبيق + Enterprise Billing API v2)

## الملخص
تُرقّي هذه المرحلة ميزة **ملفات وحسابات ستارلينك** (المرحلة 32) بالاعتماد على أفضل الممارسات المفتوحة والرسمية (`Eitol/starlink-client`، `DaveyHert/dishylink`، و`Starlink Enterprise Billing API v2`):

1. **متصفح داخلي معزول في تطبيق الأندرويد (`StarlinkPortalWebViewScreen`)**:
   - يفتح `https://www.starlink.com/account/home` داخل التطبيق مباشرة فور إضافة أي ملف جديد أو الضغط على زر التحديث (`↻`).
   - يعزل الكوكيز بين الحسابات ويمسحها بالكامل عند **«تسجيل خروج»**.
   - يقرأ تلقائيًا بمجرد تحميل صفحة `Home` بيانات الحساب (`ACC-...`)، الرصيد المستحق، العملة، الاستهلاك الشهري (`GB`)، والباقة دون نسخ أو لصق، ويرسلها مباشرة إلى الخادم عبر `action: 'save_session'` مع صلاحية جلسة 15 يومًا.
   - يتضمن قائمة الإجراءات نفسها (`مزامنة فورية الآن`، `مراسلة واتساب`، `تغيير البطاقة الائتمانية`، `عرض سطح المكتب`، `تسجيل خروج`).
2. **دعم Starlink Enterprise Billing API v2 الرسمي**:
   - لحسابات الشركات (`Starlink Business / Enterprise`) عبر `https://starlink.com/api/public/v2` (`GET /billing/balance` و`GET /billing/invoices`).
   - تُشفَّر بيانات `Client Secret` بـ **AES-256-GCM** عبر `secret-vault.ts` ولا تُعاد مطلقًا في أي استجابة API.
   - مزامنة فورية بضغطة زر واحدة من لوحة الويب أو تطبيق الأدمن.
3. **قاعدة البيانات (الترحيل #30)**:
   - إضافة الأعمدة `sync_mode`, `encrypted_session_token`, `session_expires_at`, `enterprise_client_id`, `monthly_usage_gb`, `service_plan` إلى جدول `starlink_profiles` دون حفظ أي كلمة مرور أو بيانات بطاقة ائتمانية.
