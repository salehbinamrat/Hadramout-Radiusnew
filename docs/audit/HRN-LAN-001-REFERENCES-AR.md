# ما أخذناه من المراجع

نستفيد من تصميم سير العمل والضوابط، دون نسخ تطبيق آخر أو تشغيله أو تغيير من يملك الحسابات. أرقام السجل الأقدم أدناه تخص [فهرس الملفات المثبتة مع بصمات المصدر](MIKROTIK-REFERENCES-AR.md) وقد تختلف عن ترقيم هذا التوجيه. المراجعة انتقائية وليست اعتمادًا لجميع الإصدارات أو التراخيص.

| المصدر والرخصة أو حدود القراءة | الفكرة والتطبيق | حدود الاستفادة والدليل |
|---|---|---|
| [RadiusPlus](https://github.com/salehbinamrat/Hadramout-RadiusPlus/tree/ea7faac9343150773a3a56658e0f77fa4cd25d1c) مرجع المالك | تقليل أسئلة البداية وإبقاء الطريقة اليدوية متاحة بجانب الربط المتكامل المفضّل | لا إعادة للسر في استجابة القالب. router-settings-browser |
| R01 [FreeRADIUS](https://github.com/FreeRADIUS/freeradius-server/tree/3c563d31c5d5a955b840ea0af78588a261ff3c86) GPL، السجل R03 | تعريف العميل بالمصدر الفعلي المنفصل عن العنوان المعلن | قياس المصدر المصرح فقط. central-failover وrouter-diagnostics |
| R02 [daloRADIUS](https://github.com/lirantal/daloradius) السجل R04، شروط الملف | فصل بيانات NAS الأساسية عن المتقدمة | لا تطبيق PHP. نموذج المتصفح |
| R03 [RADIUSdesk](https://github.com/RADIUSdesk/rdcore) السجل R05، شروط المستودع | تنظيم الأجهزة والفرع دون تعديل سياسة الكروت | بقي الفرع وصفًا لا يمنح صلاحيات. اختبار النطاق |
| R04 [Salfanet](https://github.com/mikrotikscript/salfanet-radius/tree/cdfd8180d20cc7ecab7c7d4b7b1a595acdfb7ac2) README، لم نثبت ترخيصًا للنقل | فصل تعريف الراوتر عن استهلاك الجلسة | حافظنا على هوية NAS وradacct. مختبر التجوال |
| R05 [OpenWISP](https://github.com/openwisp/openwisp-radius) والتحكم والمراقبة في السجل R06، شروط كل مشروع | فصل كفاءة الإدارة وقياس الخدمة وقواعد التزامن | لا نقل لضوابط الدخول. نتائج مستقلة في التشخيص |
| R06 [ToughRADIUS](https://github.com/talkincode/toughradius/blob/0ef6b989d1abd79d835528e4022f6454f86fbee2/docs-site/src/en/quickstart.md) MIT | تعريف الجهاز بعنوان إرسال الحزمة، ثم الاختبار | لا محرك إضافي. اختبار إدخال مصدرين مختلفين |
| R07 [RadiusDeck](https://github.com/radiusdeck/radiusdeck/blob/cacce3fedfe3e26c5777f004c4d00b31dbee91f5/demo/README.md) MIT | عزل المختبر، الحجب، التراجع عند تغير إعداد | وسعنا التراجع المشروط إلى PPP. لا تحرير مباشر للعملاء. local-hotspot.lab |
| R08 [PHPNuxBill](https://github.com/hotspotbilling/phpnuxbill/tree/e447966bd011a3bbd5b794333759f46cbb4ea97f) GPL-2.0 | اختيار الخدمة منفصل عن طريقة الإدارة | لا حساب PPP أو كرت محلي بديل. اختبار الأوامر المرسلة |
| R09 [NetBox](https://github.com/netbox-community/netbox) السجل R14، وثيقة IPAM | مقارنة العنوان والقناع والواجهة لاقتراح الشبكة | لا اكتشاف بمسح الشبكة. فحص التعدد ورفض عناوين البث |
| R10 [RADIUS](https://help.mikrotik.com/docs/spaces/ROS/pages/328097/RADIUS) و[API](https://help.mikrotik.com/docs/spaces/ROS/pages/47579160/API)، حقوق MikroTik | راجعنا مواد Hotspot وPPP AAA المتاحة محليًا وأسبقية الحساب المحلي والأثر العام | تعذر الوصول المباشر 403. لم نؤكد تاريخ نسختها. يلزم تطابق الجهاز الحقيقي ووثائق الإصدار |
| R11 [RFC Editor](https://www.rfc-editor.org/) السجل R10، حقوق كل RFC | 2865 و2866 و2869 و5080 و5176. فصل قرار الدخول وتحديث الاستهلاك وتكرار الرسائل والفصل | التكرار مُختبر، والفصل الفعلي معلق |
| R12 [pyrad](https://github.com/pyradius/pyrad/tree/b35bec9fd83ec85a397bc00007cc329fb9916fc0) BSD-3-Clause | عميل اختبار مستقل | حقق radclient القائم الغرض، فلم نضف اعتمادًا |
| R13 [Accel-PPP](https://github.com/accel-ppp/accel-ppp/tree/ed9dd3a9c17cb300444f5038d3d2196a38f90c0f) GPL-2.0 | تمييز إعداد AAA عن مسار PPPoE الفعلي | لا محرك إنتاج إضافي. اختبار مرور PPPoE الفعلي معلق |
| R14 [Prisma](https://www.prisma.io/docs/) و[MariaDB](https://mariadb.com/docs/) السجل R11 | الاحتفاظ بمعاملة التسجيل وقيود الهوية | اختبار قاعدة حقيقية دون تعديل العلاقات |
| R15 [Next.js](https://nextjs.org/docs) و[Flutter](https://docs.flutter.dev/) السجل R12، MIT وBSD | تحقق الخادم والعرض الضيق | Chromium دون ادعاء Android. لا منطق Flutter جديد |
| R16 [OWASP](https://owasp.org/www-project-application-security-verification-standard/) و[WCAG](https://www.w3.org/WAI/standards-guidelines/wcag/) السجل R15، شروط المؤلفين | ربط الخطة بالمسؤول ومدة محدودة، وخطوات مسماة وتحذير نصي | اختبارات الرفض والواجهة، دون شهادة امتثال |
| R17 [Debian](https://www.debian.org/doc/) و[GitHub](https://github.com/github/docs/tree/4810584fb4e8cbac9a162cda0bdcad0b35de0dea) CC-BY-4.0 لوثائق GitHub | فصل دمج المصدر واعتماد النشر. راجعنا سياسات المشروع ومساعدات Debian | تعذر جلب صفحات النشر وDebian المباشرة 403. لا تجاوز لشروط الناشر |

تعذر جلب صفحة tutorial الجديدة لـFreeRADIUS مباشرة. مرجع التنفيذ هو فرع 3 المتاح في الفهرس والتجربة المحلية. لا نعتبر المراجع المحجوبة أو صفحات التجارة دليل اعتماد أو تصريح نقل.

## تطبيق المراجع على الربط المتكامل

تخص المراجعة تغيير أولوية العرض وإدارة بيانات API-SSL وقراءة المراقبة والتشخيص فوق `a75f88e`. اقتصر الاستخدام على مقارنة السلوك والحقول وقيود الأمان. لم ننسخ شيفرة أو نضف تبعيات أو خادم RADIUS آخر.

| المراجع حسب الجدول أعلاه | القرار وموضع التنفيذ | الدليل والحدود |
|---|---|---|
| R01 وR04 وR06 وR11 | يقصر مسار `[id]/diagnostics` قرار الدخول والمحاسبة على عيّنة تخص مصدر NAS ويعرض آخر حزمة للراوتر على حدة | اختبارات مصدر مختلف وغياب قراءة للمحاولة. لا تعديل لاستعلامات المحاسبة المركزية |
| R02 وR03 وR08 وR09 | يفصل `RouterOnboarding` و`RouterApiAccess` عنوان الإدارة وحسابها عن تعريف العميل وسياسة الكروت | تبديل صريح إلى اليدوي عند التعذر. لم نأخذ المزامنة إلى حسابات محلية |
| R05 ومفاهيم القياس في OpenTelemetry | يفصل `routers/status` قراءة الهوية ومدة التشغيل عن نتيجة الراديوس، ويحدّ طلب الحقول باستخدام `.proplist` | اختبارات مهلة وشهادة ورفض وقراءة جزئية وانتهاء حداثة العينة، دون استنتاج صحة المحاسبة من حالة الإدارة |
| R07 وR14 وR16 | في `[id]/provision` يتحقق الخادم من الحساب الجديد قبل استبداله مع قفل ومراجعة وسجل ومعاملة | تحقق من بقاء الحساب السابق عند الرفض ورفض التعديل المتزامن في MariaDB معزولة |
| R10 وعميل Go وعميل PHP المفهرسان و[توثيق Terraform RouterOS](https://github.com/terraform-routeros/terraform-provider-routeros/blob/0d8c069c20a012300dfeeb96cb343ad7a5e7ebfb/docs/index.md) | إدارة محلية عبر منفذ 8729 بشهادة موثوقة ومهلة محدودة. استُخدم عميل المشروع القائم `node-routeros@1.6.9` بترخيص MIT | جرى اختبار TLS بشهادات مختبرية. قراءة وثيقة المزود للمقارنة فقط دون تثبيته. لم نعتمد بديلًا لعميل المشروع |
| R12 وR13 وR15 وR17 | فصل اختبارات العقد والمتصفح عن إثبات الخدمة من راوتر وعميل PPPoE فعليين | لم تُشغَّل محركات بديلة أو تطبيقات هاتف فعلية. نتائج المختبر في [سجل الاختبارات](HRN-LAN-001-TESTS-AR.md) |

طابقت 27 مادة مثبتة من الفهرس بصماتها عند إعادة الجلب. تعذّر الوصول المباشر لبعض المواقع ومنها MikroTik وRFC Editor وDebian من بيئة التطوير (HTTP 403). أمكن فحص نسخة دليل RouterOS 7.24 غير الرسمية المثبتة في الفهرس لمواد API وRADIUS وWireGuard، ونسخ RFC في مستودع FreeRADIUS. هذه مقارنة محددة، وتظل مطابقة وثائق الإصدار الفعلي والجهاز مطلوبة.

### فروق في بصمات الأرشيف

طابقت بصمة RFC 2869 الفهرس. للملفات الأربعة التالية اختلفت بصمة SHA-256 عن القيم التاريخية في [الفهرس](MIKROTIK-REFERENCES-AR.md). اتفقت بايتات التنزيل الخام وواجهة GitHub Contents عند نفس [إيداع FreeRADIUS](https://github.com/FreeRADIUS/freeradius-server/tree/7a0b5dd13c930b7d663f218150e6aeb87a6e46f4/doc/rfc). أبقينا القيم السابقة للتتبع. لا يثبت الاختلاف تغيّر المعيار ولا يؤثر في شهادات الأجهزة.

| الوثيقة | SHA-256 للملف المقروء |
|---|---|
| RFC 2865 | `f0e29bff65ae4be6bf1511e31b02a8ab4d60d7f852c2d171ecdd8d664d0562d4` |
| RFC 2866 | `b8d0fbab82c0397de674274822343765ff92a441278a4ac9308d0b087a42b08c` |
| RFC 5080 | `d740fa71e5ccc73b6497e95b4defc579bee5095ffa1c194c38a87d9e12208e3f` |
| RFC 5176 | `084ee4d8a99866ad6a121847861cb3eed1dd5623ef00515d0a7985fce791e958` |
