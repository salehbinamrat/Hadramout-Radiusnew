# مصفوفة HRN-LAN-CENTRAL-001

تعني PASS_LAB تحقق الجزء المحدد بالدليل في بيئة معزولة. لا تعني نجاح الجهاز الحقيقي. لا نتائج PASS_FIELD. تشمل المحاكاة ردود API وRouterOS وتشمل اختبارات الحزم محرك FreeRADIUS وقاعدة فعلية مع مرسل محلي. لا تكفي اختبارات الكرت لتأهيل PPPoE.

| المعرّف | الحالة | التصنيف | الدليل أو الناقص |
|---|---|---|---|
| LAN-01 | دون AWS | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-02 | دون الإنترنت | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-03 | دون VPN | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-04 | يدوي دون API | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-05 | إدارة API-SSL | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-06 | تعدد الواجهات | PASS_LAB | connection-center-browser |
| LAN-07 | نطاقات خاصة | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-08 | شبكة موجهة | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-09 | مصدر خاطئ | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-10 | وجهة خاطئة | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-11 | تكرار NAS | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-12 | تكرار الراوتر | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-13 | حفظ الوجهات | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-14 | غياب السر | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-15 | سر غير صحيح | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-16 | التدوير والاستعادة معًا | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-17 | حماية البروفايل | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-18 | حماية PPP | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-19 | جهاز v6 | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-20 | جهاز v7 | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-21 | إصدار مجهول | PASS_LAB | تسجيل يدوي دون اشتراط رقم في المتصفح |
| LAN-22 | تعطل API | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-23 | تعطل الراديوس | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-24 | تعطل ICMP | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| LAN-25 | انقطاع أثناء الكتابة | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-26 | التراجع | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-27 | التكرار | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-28 | معاينة قديمة | PASS_LAB | local-hotspot.lab مع محاكي |
| LAN-29 | تعثر المزامنة | PASS_LAB | direct-radius وrouter-settings وdirect-enrollment ضمن مختبر معزول |
| LAN-30 | السجل القديم | PASS_LAB | local-hotspot.lab مع محاكي |
| AAA-01 | قبول مركزي | PASS_LAB | central-failover وحزم radclient |
| AAA-02 | رفض مركزي | PASS_LAB | central-failover وحزم radclient |
| AAA-03 | قبول PPPoE | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-04 | رفض PPPoE | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-05 | انتهاء صلاحية كرت فعلي | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-06 | تعليق الكرت | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-07 | بداية | PASS_LAB | central-failover وحزم radclient |
| AAA-08 | تحديث | PASS_LAB | central-failover وحزم radclient |
| AAA-09 | نهاية | PASS_LAB | central-failover وحزم radclient |
| AAA-10 | رسائل مكررة | PASS_LAB | central-failover وحزم radclient |
| AAA-11 | الفصل المثبت | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-12 | باقي الحصة | PASS_LAB | central-failover وحزم radclient |
| AAA-13 | تجوال | PASS_LAB | central-failover وحزم radclient |
| AAA-14 | رفض الثالث | PASS_LAB | central-failover وحزم radclient |
| AAA-15 | إعادة تشغيل NAS | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-16 | إعادة تشغيل FreeRADIUS | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-17 | منع التزامن | PASS_LAB | central-failover وحزم radclient |
| AAA-18 | تعارض اسم محلي | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-19 | كشف User Manager فعلي | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| AAA-20 | تدقيق مالية الفرع | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| UI-01 | العربية واتجاه الكتابة | PASS_LAB | connection-center-browser وrouter-settings-browser وrouter-diagnostics-browser |
| UI-02 | Android حقيقي | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| UI-03 | كمبيوتر | PASS_LAB | connection-center-browser وrouter-settings-browser وrouter-diagnostics-browser |
| UI-04 | الحقول الشرطية | PASS_LAB | connection-center-browser وrouter-settings-browser وrouter-diagnostics-browser |
| UI-05 | رسائل الخطأ | PASS_LAB | connection-center-browser وrouter-settings-browser وrouter-diagnostics-browser |
| UI-06 | نسخ وتنفيذ WinBox | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| UI-07 | معاينة | PASS_LAB | connection-center-browser وrouter-settings-browser وrouter-diagnostics-browser |
| UI-08 | التقرير | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| UI-09 | منع النجاح الوهمي | PASS_LAB | connection-center-browser وrouter-settings-browser وrouter-diagnostics-browser |
| UI-10 | الاستعادة | PASS_LAB | connection-center-browser وrouter-settings-browser وrouter-diagnostics-browser |
| SEC-01 | تفويض المدير | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-02 | عزل العميل | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-03 | عزل الفرع | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-04 | ملكية الراوتر | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-05 | السر | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-06 | تنقية الأخطاء | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-07 | تجديد الإذن | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-08 | حفظ الشبكة | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-09 | تشفير اللقطة | PASS_LAB | network-operation-scope وrouter-settings وlocal-hotspot.lab |
| SEC-10 | مراجعة سلامة سجل العمليات الشامل | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| CENTRAL-01 | سلطة FreeRADIUS | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-02 | القاعدة الواحدة | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-03 | غياب مخزن مشتركين بديل | PASS_LAB | فروق المصدر مع اختبار أوامر التسجيل والكتابة |
| CENTRAL-04 | غياب كروت بديلة | PASS_LAB | فروق المصدر مع اختبار أوامر التسجيل والكتابة |
| CENTRAL-05 | غياب حسابات PPP جديدة | PASS_LAB | فروق المصدر مع اختبار أوامر التسجيل والكتابة |
| CENTRAL-06 | مشاركة الكروت | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-07 | سياسة المصادقة | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-08 | حساب الاستهلاك | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-09 | قيمة عملية البيع | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-10 | التعليق على جهاز | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| CENTRAL-11 | التجميد على جهاز | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| CENTRAL-12 | التجوال | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-13 | ملكية الجلسة | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |
| CENTRAL-14 | توافق الراوتر البعيد | PASS_LAB | gateways وremote-site-helper وعزل الفروع |
| CENTRAL-15 | تشغيل السحابة الحقيقي | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| CENTRAL-16 | استقلال API | FIELD_VERIFICATION_REQUIRED | يلزم تحقق مستقل مع الجهاز أو الخدمة المستهدفة |
| CENTRAL-17 | مسار يدوي | PASS_LAB | فروق المصدر مع اختبار أوامر التسجيل والكتابة |
| CENTRAL-18 | مسار تلقائي | PASS_LAB | فروق المصدر مع اختبار أوامر التسجيل والكتابة |
| CENTRAL-19 | حدود الملفات | PASS_LAB | فروق المصدر مع اختبار أوامر التسجيل والكتابة |
| CENTRAL-20 | مطابقة القياس المحدد | PASS_LAB | خط الأساس وتجربة الرصيد المقارنة |

لا يغطي اختبار الواجهة تشغيل هاتف فعليًا أو إثبات الإدارة بشهادة على جهاز حقيقي. إعادة تشغيل الخادم الحقيقي، انقطاع القاعدة أثناء محاسبة مستمرة، عامل استعادة طويل الأجل وتراجع التدوير على الطرفين خارج نتائج النجاح. راجع دليل الميدان قبل أي اعتماد.

## الربط المتكامل وإدارة الحساب فوق a75f88e

| الفحص | النتيجة في بيئة التطوير |
|---|---|
| بناء Next.js للواجهة والخادم مع TypeScript وبناء الأنواع المشتركة | نجح في نسخة مؤقتة معزولة. نجح ESLint لملفات الشيفرة المعدّلة |
| `node scripts/test-local.mjs` | نجحت المجموعات المحلية 981 و115 و1 و36 و228، مجموعها 1361. لا يشمل ذلك تأهيل الإنتاج |
| `node --import ./scripts/test-paths.mjs --test backend/tests/coa-safety.test.mjs` | نجحت الحالات الثماني ضمن اختبارات المشروع وعند إعادتها. التشغيل المنفرد دون محمّل المسارات لا يحلّ الاستيراد `@/server` |
| إعدادا Vitest في `backend/tests/router-diagnostics.lab.config.ts` و`router-settings.lab.config.ts` | نجحت 58 و20 حالة تشمل التحقق من طريقة الاتصال، الرفض، صلاحيات التغيير، عزل القراءات وتبديل الحساب. تستخدم بدائل اختبار للخدمات |
| Chromium عبر `connection-center-browser.mjs` و`router-settings-browser.mjs` و`router-status-browser.mjs` | نجحت اختبارات العرض الضيق والكمبيوتر، منها اختيار المسارين، الانتقال اليدوي بعد الرفض، إخفاء القراءات القديمة ومسارات AWS لإصداري 6 و7. بيانات الشبكة محاكاة |
| MariaDB 10.11 مؤقتة وPrisma مع مسار التغيير الفعلي وحساب مشرف وراوتر محاكيين | أعطى طلبا التفعيل المتزامنان 200 و409. رفض الحساب الجديد أبقى البيانات القديمة. نجح الاستبدال ثم الفصل دون اتصال بالراوتر. لم تتغير هوية NAS أو سر الراديوس أو الخدمة أو وقت المزامنة |
| TLS حقيقي على عنوان المختبر مع محاكي RouterOS | رفض العميل شهادة غير موثوقة وأخرى بعنوان مختلف قبل إرسال أي أمر. مع الشهادة الصحيحة أرسل فحص التفعيل أوامر تسجيل الدخول وقراءة الهوية فقط |
| مقارنة المصدر مع main | لم تتغير مخططات القاعدة والهجرات أو سياسات FreeRADIUS أو خدمات الراديوس والمواقع البعيدة والبوابات أو ملفات تثبيت الخادم |

للتحقق الميداني استخدم راوتر اختبار معتمدًا. أعد تجربة كرت مركزي ومحاسبته وفصله أثناء توفر API-SSL ثم عند تعذر الوصول إلى الإدارة وحدها. تحقق من الموقع البعيد في الوقت نفسه. لم تُنفّذ هذه التجربة على أجهزة فعلية. للرجوع إلى اليدوي افصل الإدارة من إعدادات الراوتر بعد انتهاء أي عملية إعداد أو نافذة استعادة. لا تستعد قاعدة البيانات ولا تعطل خدمة الراوتر لهذا الغرض.
