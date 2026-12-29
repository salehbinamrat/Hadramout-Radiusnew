# مراجعة مسار الربط

في RadiusPlus عند `ea7faac` يستفيد المشرف من بساطة إدخال الجهاز والخادم. استبعدنا إعادة السر داخل النص. في Radiusnew دمج #11 اختيار الشبكة والموقع والبوابات وقياس الدليل، ثم #12 تحديث 24.0.10 و#13 فحص رابط Debian و#14 اختيار Hotspot والتراجع وتهيئة UFW لكل مصدر. جرى فحص العمل القائم قبل فتح الفرع.

| من الواجهة إلى النتيجة عند البدء | التصنيف | القرار |
|---|---|---|
| RouterOnboarding → onboarding GET → localServers | PARTIAL | تسع اختيارات مختلطة وعناوين أنفاق ظاهرة واقتراح الإدارة مصدرًا ضمنيًا |
| route POST → createRouterFields → pathIssue → transaction → nasSecretInUse | COMPLETE | مدير عام، ملكية، منع ازدواج، مفتاح مستقل ومعاملة قائمة |
| applyNasChanges → reloadFreeRadius → syncNasClients وأداة NAS المثبتة | PROTECTED_NO_CHANGE | لا يعني syncedAt وصول طلب فعلي. راجع مسار UDP من المصدر الحقيقي |
| setup-radius POST → WinBox | PARTIAL | لا اعتماد على API. السكربت يحتاج إلى سر محلي وحماية من وجهة سابقة لنفس الخدمة |
| LocalProfiles → local-profiles → inspectLan / applyLan / restoreLan | PARTIAL | إذن معاد ولقطة مشفّرة وتراجع. مقيد بالمباشر وHotspot |
| provision → direct-provision → gateway-radius | COMPLETE | إعداد وجهة وفق النطاق القائم، لا نعيد تعريف البوابة أو اعتمادها كإثبات محاسبة |
| router-inspection وrouteros-version وdiagnostics وconnection-status وRadiusFieldCheck | PARTIAL | القياس موجود ويحتاج بيانًا أوضح للمصدر والمسار عند غياب الدليل |
| router-settings وsite-enrollment ومسارات السحابة | PROTECTED_NO_CHANGE | لا تكرار للمدير أو مزامنة بعيدة جديدة |
| الحصص والتجوال وعزل الكرت | LAB_VERIFIED | حسب خط الأساس فقط |
| الربط الفعلي على v6 وv7 | FIELD_VERIFICATION_REQUIRED | يلزم عميلان فعليان وإثبات بداية وتحديث ونهاية |
