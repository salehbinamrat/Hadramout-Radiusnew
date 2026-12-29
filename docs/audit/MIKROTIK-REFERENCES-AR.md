# مراجع هندسة ربط الراوترات

تسجّل المراجعة ما أمكن قراءته فعلاً من المجموعات المطلوبة. عوملت إرشادات الشركة بوصفها مرجع التوافق. تعذر الاتصال المباشر بعدة مواقع توثيق من بيئة التطوير، ومنها صفحات MikroTik، فاستُخدمت ملفات المصدر المثبّتة أدناه. هذه فجوة في الاعتماد النهائي. يلزم مطابقة أوامر الإصدار الفعلي بدليل الشركة قبل نشرها. لم ننسخ تنفيذًا من المشاريع الخارجية أو نثبّت مكوّنًا منها في التطبيق.

| المرجع | فائدة للمشروع وحدودها | الحقوق والاختبار المحلي |
|---|---|---|
| [R01 بلس](https://github.com/salehbinamrat/Hadramout-RadiusPlus/tree/ea7faac9343150773a3a56658e0f77fa4cd25d1c) | حصر خطوات إضافة عنوان مباشر ومقارنة إظهار السر | مراجعة فقط بتفويض المالك، مقارنة نموذج وسكربت |
| [R02 الحديث](https://github.com/salehbinamrat/Hadramout-Radiusnew/tree/1355fbb9225bd9e80f819eb46d9179b3ce993da4) | الإبقاء على إدارة الأجهزة ومزامنة العملاء وعزل الأدوار | التعديل هنا فقط، اختبارات المسارات |
| R03 FreeRADIUS | تعريف العميل بعنوان المصدر وفصل المفتاح عن اسم الإدارة. استعلامات المحاسبة وتحديد السجل بالجلسة. راجعنا فرع 3 ومثال 3.2.7 | GPL وملاحظات كل ملف، خادمان 3.2.7 فعليان |
| R04 daloRADIUS | تقليل حقول NAS الضرورية وإظهار الاختيارية عند الحاجة | تراخيص المشروع وملف PHP، اختبار عرض 360 دون استيراد PHP |
| R05 RADIUSdesk | الفصل بين جرد أجهزة NAS وسياسة الكرت. لم تتوفر صفحة شرح WireGuard فلا ننسب لها سلوكًا خاصًا بميكروتيك | مراجعة وحدتي تحكم فقط، عزل الراوتر الثالث |
| R06 OpenWISP | فصل القالب عن القياس، ومراعاة قيود الاستخدام المتزامن | حقوق كل مستودع مستقلة، اختبار تعطل API وتزامن البطاقة |
| R07 RouterOS | فصل API عن RADIUS، تحديد المصدر، تقييد الحقول المقروءة، عنوان نظير واحد. قارنا عملاء Go وPHP من حيث الاتصال والمهل والاستدامة دون نقل المكدس | حقوق الشركة وأصحاب المكتبات، محاكاة الردود الجزئية |
| R08 WireGuard | تقييد AllowedIPs ومقارنة المفتاح العام والمصافحة والنقل. keepalive للفرع خلف NAT | دليل wg بأحكام wireguard-tools، فحص المساعد |
| R09 Lightsail | فصل IP الثابت وربط المنافذ العامة ولقطة الخادم عن عنوان الخدمة وعن نسخة البيانات المتسقة | AWS SDK for Go v2 وفق Apache-2.0، اختبار خطة دون موارد فعلية |
| R10 RFC | 2865 قرار القبول ومصدر NAS، 2866 البداية والنهاية، 2869 §5.16 دورية التحديث، 5080 التكرار، 5176 فصل الإقرار عن تحقق الإغلاق | حقوق كل RFC، مختبر المحاسبة واختبارات دليل الفصل |
| R11 Prisma وMariaDB | حدود المعاملة، فهرس المصدر وحجز الهوية بتسلسل، تطبيق هجرات جديدة فقط | حقوق وثائق Prisma وعميلها، MariaDB GPL، قاعدة فعلية |
| R12 Next.js وFlutter | التحقق في Route Handler والاستجابة للمساحة المتاحة بدل افتراض جهاز محدد. لم نغيّر Flutter | Next.js MIT وFlutter BSD وملاحظات الوثائق، عرض Chromium فقط |
| R13 OpenTelemetry وPrometheus | تمييز وقت الرصد عن الحالة وعدد الأحداث، تجنب استخدام الكروت والمفاتيح كتسميات. لم نضف خادم مقاييس أو مخططات زمنية | حقوق وثائق OTel وعميل Prometheus، اختبار تقادم البيانات |
| R14 NetBox | جرد الربط بين العنوان والواجهة والموقع والتحقق من التقاطع دون إعلان الشبكة | مراجعة وثيقة IPAM، اختبارات الاحتواء |
| R15 ASVS وWCAG | ربط التأكيد بالهوية والعملية والمدة، تسميات ظاهرة وحالات نصية قابلة للقراءة | شروط OWASP وW3C، اختبار سحب التفويض والعرض. لا شهادة امتثال |

## سجل الملفات المقروءة

الروابط مثبتة بهوية Git في عنوان كل ملف. العمود الأخير بصمة الملف المقروء للتحقق من التطابق. لا يمنح هذا السجل إذنًا بإعادة نشر النصوص، ويُراجع ملف الترخيص والإشعارات لكل نسخة قبل أي اقتباس.

| رمز | ملف وإصدار المصدر | SHA-256 |
|---|---|---|
| R03 | [freeradius-server/clients.conf](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/3c563d31c5d5a955b840ea0af78588a261ff3c86/raddb/clients.conf) @ `3c563d31c5d5a955b840ea0af78588a261ff3c86` | `1d8153753290852cea8c8326fb2fbae3eb55f234dc6157c6cd09e2efd165a889` |
| R03b | [freeradius-server/queries.conf](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/3c563d31c5d5a955b840ea0af78588a261ff3c86/raddb/mods-config/sql/main/mysql/queries.conf) @ `3c563d31c5d5a955b840ea0af78588a261ff3c86` | `894c64d8c24ae38110835395d4ea57b20f4c3188488b0a23afe6bab07f80dba2` |
| R03c | [freeradius-server/clients.conf](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/694a97dddbdd26423504afe7c530e8e1502b7354/raddb/clients.conf) @ `694a97dddbdd26423504afe7c530e8e1502b7354` | `0310a89faa6b0f43763cf6a08cd06e874034a57d86d1d9ee83fff3d0948ab6c9` |
| R04 | [daloradius/mng-rad-nas-new.php](https://raw.githubusercontent.com/lirantal/daloradius/4f17e488647147b46ff16c3ae452cd193a4bc606/app/operators/mng-rad-nas-new.php) @ `4f17e488647147b46ff16c3ae452cd193a4bc606` | `5ff8b3cc5a0b4a291a10a201dac71a728c11f8498ebbc37e28da5ac128ca7620` |
| R05 | [rdcore/NasController.php](https://raw.githubusercontent.com/RADIUSdesk/rdcore/c7059a871269ec54ca095503a85c394704db05ed/cake4/rd_cake/src/Controller/NasController.php) @ `c7059a871269ec54ca095503a85c394704db05ed` | `d61e39ae7ead62c8dfd9532f6a02de4eeeda44cbd7c56222d49437c446ec39c5` |
| R05b | [rdcore/VouchersController.php](https://raw.githubusercontent.com/RADIUSdesk/rdcore/c7059a871269ec54ca095503a85c394704db05ed/cake4/rd_cake/src/Controller/VouchersController.php) @ `c7059a871269ec54ca095503a85c394704db05ed` | `ed64f1625b88f9bde22bac16ba10315c96b02932676d5bfe744c91ea2c151af3` |
| R06 | [openwisp-controller/README.rst](https://raw.githubusercontent.com/openwisp/openwisp-controller/227fc06c3ca40508a017548362da8e6992b26bca/README.rst) @ `227fc06c3ca40508a017548362da8e6992b26bca` | `49779b08feae61589190ad1744c49ae84ba3bbb2ba931ff25fa4c347aed3919f` |
| R06b | [openwisp-monitoring/README.rst](https://raw.githubusercontent.com/openwisp/openwisp-monitoring/82b406eba8b5da3550f2252a6047bd094bdb2189/README.rst) @ `82b406eba8b5da3550f2252a6047bd094bdb2189` | `7e737f4611e45924a9a02a722f35d91340a761c17b92e2e98c5a256a3a4775ea` |
| R06c | [openwisp-radius/simultaneous_use.rst](https://raw.githubusercontent.com/openwisp/openwisp-radius/dd905ff74ac80614cbb22d1a897c6cb552f632c8/docs/user/simultaneous_use.rst) @ `dd905ff74ac80614cbb22d1a897c6cb552f632c8` | `0bbffaacade95c5a26bbe1fcf7a490812cba0ae7a33ef90dde6f79ebf07d8622` |
| R07a | [routeros/client.go](https://raw.githubusercontent.com/go-routeros/routeros/edd18cda189d1bb0302a2d7a8089357b7ea1f26c/client.go) @ `edd18cda189d1bb0302a2d7a8089357b7ea1f26c` | `b0d2b3c3cb98eccaa573a35f0a183831da29084f57f51ee065838e68c8749ef7` |
| R07b | [routeros-api-php/README.md](https://raw.githubusercontent.com/EvilFreelancer/routeros-api-php/91db122b918ff74f30cc9edcabbafe3a676a96ee/README.md) @ `91db122b918ff74f30cc9edcabbafe3a676a96ee` | `0eb79ee4f86baa0565558e297007cbd570fe0fbce84b39f262666350432b54b8` |
| R08 | [wireguard-tools/wg.8](https://raw.githubusercontent.com/WireGuard/wireguard-tools/ba8556ce45c230906041a1a04450b7b638057917/src/man/wg.8) @ `ba8556ce45c230906041a1a04450b7b638057917` | `9e434e23208befc87b5c3efe1b8d0890d2fd297f33ab18d5d9cbe811a809c0c0` |
| R09b | [aws-sdk-go-v2/api_op_AttachStaticIp.go](https://raw.githubusercontent.com/aws/aws-sdk-go-v2/d7fbbfe22671c356a0df2c6b08ff9ab800b002ec/service/lightsail/api_op_AttachStaticIp.go) @ `d7fbbfe22671c356a0df2c6b08ff9ab800b002ec` | `595ec259219d6cbe94e435dc95fe8f97527e024d144f6d818b62e06ad7611038` |
| R09c | [aws-sdk-go-v2/api_op_OpenInstancePublicPorts.go](https://raw.githubusercontent.com/aws/aws-sdk-go-v2/d7fbbfe22671c356a0df2c6b08ff9ab800b002ec/service/lightsail/api_op_OpenInstancePublicPorts.go) @ `d7fbbfe22671c356a0df2c6b08ff9ab800b002ec` | `2b17448288440447779437f37ed2b5cc7f4b26a585c48415cf405d0e92a32e2f` |
| R09d | [aws-sdk-go-v2/api_op_CreateInstanceSnapshot.go](https://raw.githubusercontent.com/aws/aws-sdk-go-v2/d7fbbfe22671c356a0df2c6b08ff9ab800b002ec/service/lightsail/api_op_CreateInstanceSnapshot.go) @ `d7fbbfe22671c356a0df2c6b08ff9ab800b002ec` | `34fa3f0bc7dc58eb23de808ea867b9de9f8b05f2308e7722a50b7e1be4a330d7` |
| R11 | [docs/README.md](https://raw.githubusercontent.com/prisma/docs/0a3986deb26ecf352136101794a2ee42e16dc283/README.md) @ `0a3986deb26ecf352136101794a2ee42e16dc283` | `f35289ea22ae768b6df5740940d9f49d0e4dcd64d9e3a2f9c5e767761a82e690` |
| R11b | [server/row0sel.cc](https://raw.githubusercontent.com/MariaDB/server/fc4c1ae2a13e4c43458a66374525f21c9f9248e8/storage/innobase/row/row0sel.cc) @ `fc4c1ae2a13e4c43458a66374525f21c9f9248e8` | `549b0b69e34cbb07bf9b31c3865e50eaf30aa1eb2319da73854e712ef698c749` |
| R11c | [prisma/getPrismaClient.ts](https://raw.githubusercontent.com/prisma/prisma/727a61ae916846267a98358d103b3e8a2afebd45/packages/client/src/runtime/getPrismaClient.ts) @ `727a61ae916846267a98358d103b3e8a2afebd45` | `df0f398983b7f570c9e8bb4f0079ab2effc880a51ea2b0c9298000acfe876bdc` |
| R12 | [next.js/route.mdx](https://raw.githubusercontent.com/vercel/next.js/b199235d4386ee02d930d7ab25b471492e3de4d6/docs/01-app/03-api-reference/03-file-conventions/route.mdx) @ `b199235d4386ee02d930d7ab25b471492e3de4d6` | `d3b6a6a33834eaa9b812ea1ac878b34e66336146aeb4cf75dbc9fe1c75662420` |
| R12e | [flutter/layout_builder.dart](https://raw.githubusercontent.com/flutter/flutter/ad4bea0614b9616c0949e604e400f166f4576310/packages/flutter/lib/src/widgets/layout_builder.dart) @ `ad4bea0614b9616c0949e604e400f166f4576310` | `09dec65563895f860a0b2a8bc31595ba77768c6ab9b8f473be8470f5ce458770` |
| R12f | [next.js/route.mdx](https://raw.githubusercontent.com/vercel/next.js/975316f40fa35190800c810527eeeeba42f09310/docs/01-app/03-api-reference/03-file-conventions/route.mdx) @ `975316f40fa35190800c810527eeeeba42f09310` | `eab9d6fac6f1bc155107bd871f487643266a5badf6285ea939325943823b39d5` |
| R13b | [opentelemetry.io/metrics.md](https://raw.githubusercontent.com/open-telemetry/opentelemetry.io/9d0573b6d38189b347a73d0daacea03caf3ebe7e/content/en/docs/concepts/signals/metrics.md) @ `9d0573b6d38189b347a73d0daacea03caf3ebe7e` | `891112f4c81851850b2d732f68c3ba58adf7d5e0017df5233408324307e18951` |
| R13c | [client_golang/histogram.go](https://raw.githubusercontent.com/prometheus/client_golang/07a649b587de471c21cbd692ed2a9164a445ff9f/prometheus/histogram.go) @ `07a649b587de471c21cbd692ed2a9164a445ff9f` | `6f6069803f5afa36db5f09e37f80cad0a44da3107bc44a515d4a01cf3259a332` |
| R14 | [netbox/ipaddress.md](https://raw.githubusercontent.com/netbox-community/netbox/d0ccb7fe26ce1ce9397ea8c2a02857287a751dd1/docs/models/ipam/ipaddress.md) @ `d0ccb7fe26ce1ce9397ea8c2a02857287a751dd1` | `38c87d24367223a440f21ac034f95609636b78fc1290020c306619d084da4c45` |
| R15 | [ASVS/README.md](https://raw.githubusercontent.com/OWASP/ASVS/55c2dab2cbfc9b80c8e838c114febf3b9dea733d/README.md) @ `55c2dab2cbfc9b80c8e838c114febf3b9dea733d` | `a8a03a36f12cb6e1d45ac7a534814ed7bebf9651f80d430ea94e240dc914ed41` |
| R15b | [wcag/index.html](https://raw.githubusercontent.com/w3c/wcag/d319a6c62f7fd585e4bbbf549f07a15bdeadcd71/guidelines/index.html) @ `d319a6c62f7fd585e4bbbf549f07a15bdeadcd71` | `26fd85fad76ac1f8d0a08f595099d0435a8b9af5656e1c0f2596eef2519ad37c` |
| R15c | [CheatSheetSeries/Transaction_Authorization_Cheat_Sheet.md](https://raw.githubusercontent.com/OWASP/CheatSheetSeries/b6f92c7b16e6ed56c9ea3c337bd9e686e1161042/cheatsheets/Transaction_Authorization_Cheat_Sheet.md) @ `b6f92c7b16e6ed56c9ea3c337bd9e686e1161042` | `27d1895544522c0185f2d5b91adf45b7d946f015d69b37b1e4d135254752a828` |
| R07 | [صورة دليل 7.24 غير رسمية، radius](https://github.com/newwlfz/mikrotik_manual_i18n/blob/7fd6547020bd0c82f2b7df32ee1b11774bc5c296/upstream/7.24/docs/authentication-authorization-accounting/radius.md) · blob `5347148f67979fe60d85670d48f14a6382669685` | `878d9f7f582e1a5aeeebdd6b9f14a8afedfab3677921b48da8936af3aab442ab` |
| R07 | [صورة دليل 7.24 غير رسمية، api](https://github.com/newwlfz/mikrotik_manual_i18n/blob/7fd6547020bd0c82f2b7df32ee1b11774bc5c296/upstream/7.24/docs/developer-guides/api.md) · blob `57d340b3551129bcb1bc9c3cf119841c69a90689` | `56616626eb474a10329cec93c51d3cca52d26a3d04c896b4d7d7fa3d8bed0e50` |
| R07 | [صورة دليل 7.24 غير رسمية، wg](https://github.com/newwlfz/mikrotik_manual_i18n/blob/7fd6547020bd0c82f2b7df32ee1b11774bc5c296/upstream/7.24/docs/virtual-private-networks/wireguard.md) · blob `88ea47c2a5517e13e8f0bae5b9e06a086510272e` | `e06bbd82212b3ae089718ae476f71bb7d9b7a572d1be479d67cad46103d2c623` |
| R07 | [أرشيف 7.24 غير رسمي](https://raw.githubusercontent.com/newwlfz/mikrotik_manual_i18n/7fd6547020bd0c82f2b7df32ee1b11774bc5c296/upstream/7.24/docs/virtual-private-networks/l2tp.md) · L2TP، خصائص العميل لحصر المصادقة وطلب IPsec ومنع المسار الافتراضي وDNS النظير | `b7fe638c366875307911f55abd995ac8947d292a844bf6f110088219999e539d` |
| R07 | [أرشيف 7.24 غير رسمي](https://raw.githubusercontent.com/newwlfz/mikrotik_manual_i18n/7fd6547020bd0c82f2b7df32ee1b11774bc5c296/upstream/7.24/docs/authentication-authorization-accounting/ppp-aaa.md) · PPP AAA، أولوية الحساب المحلي وطلب الراديوس وتحديث المحاسبة | `bd35d4b9628f47809b6fb78acba54722e7c27473c9c03d26e12ba3beea4983d9` |
| R07 | [أرشيف 7.24 غير رسمي](https://raw.githubusercontent.com/newwlfz/mikrotik_manual_i18n/7fd6547020bd0c82f2b7df32ee1b11774bc5c296/upstream/7.24/docs/authentication-authorization-accounting/hotspot-captive-portal.md) · Hotspot، تمييز تفعيل الراديوس عن إرسال المحاسبة وتحديثها | `553d769c3a7a705c0319073e5fec8cd1b6051309af93e37917a007f4088852a5` |
| R10 | [RFC 2865](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/7a0b5dd13c930b7d663f218150e6aeb87a6e46f4/doc/rfc/rfc2865.txt) · [الأصل](https://www.rfc-editor.org/rfc/rfc2865) | `f07b20455f1ae39708469aa9ba407c65062d62df7608f9b83cc5b91137e7ddc6` |
| R10 | [RFC 2866](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/7a0b5dd13c930b7d663f218150e6aeb87a6e46f4/doc/rfc/rfc2866.txt) · [الأصل](https://www.rfc-editor.org/rfc/rfc2866) | `1d5d67351222aaf25c07f832f798d6a9c6353a559883f6ce9e9ed256087db508` |
| R10 | [RFC 2869](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/3c563d31c5d5a955b840ea0af78588a261ff3c86/doc/rfc/rfc2869.txt) · [الأصل](https://www.rfc-editor.org/rfc/rfc2869) | `99052a8d3ff02fba3ec913a8856366618f1964c4300605e3054022a80f29deb4` |
| R10 | [RFC 5080](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/7a0b5dd13c930b7d663f218150e6aeb87a6e46f4/doc/rfc/rfc5080.txt) · [الأصل](https://www.rfc-editor.org/rfc/rfc5080) | `1b3cc5ad761768a119497b24ab1020cb761f877f62b82b0cd49207c534008557` |
| R10 | [RFC 5176](https://raw.githubusercontent.com/FreeRADIUS/freeradius-server/7a0b5dd13c930b7d663f218150e6aeb87a6e46f4/doc/rfc/rfc5176.txt) · [الأصل](https://www.rfc-editor.org/rfc/rfc5176) | `3c53e98f00a1cb804b1caf4aaad8f9c227ca2ee759d19e5dd69fa8766120ce64` |

## صفحات أصلية لم تتوفر مباشرة في هذه المراجعة

رمز HTTP 403 أو عدم توفر نسخة قابلة للقراءة. البدائل حسب الجدول. أعِد المطابقة مع [بوابة AWS](https://docs.aws.amazon.com/lightsail/) و[موقع RADIUSdesk](https://radiusdesk.com/) و[موقع WireGuard](https://www.wireguard.com/) ومع الإصدار الميداني. لا يُعد مجرد الرابط دليلاً على مراجعة الصفحة.

- <https://help.mikrotik.com/docs/>
- <https://help.mikrotik.com/docs/spaces/ROS/pages/328097/RADIUS>
- <https://openwisp.io/docs/>
- <https://nextjs.org/docs>
- <https://www.w3.org/WAI/standards-guidelines/wcag/>
- <https://mariadb.com/docs/>
- <https://www.prisma.io/docs/>
- <https://netboxlabs.com/docs/netbox/>
- <https://prometheus.io/docs/>
- <https://opentelemetry.io/docs/>
- <https://owasp.org/www-project-application-security-verification-standard/>
- <https://help.mikrotik.com/docs/spaces/ROS/pages/47579160/API>
- <https://help.mikrotik.com/docs/spaces/ROS/pages/69664792/WireGuard>
- <https://radiusdesk.com/wiki24/technical/wireguard-rd-support>
- <https://www.freeradius.org/documentation/>
- <https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-faq-networking.html>
- <https://www.wireguard.com/quickstart/>
- <https://www.rfc-editor.org/rfc/rfc2869>
- <https://docs.flutter.dev/>

## سجل المراجعة والتحقق

- أساس الحديث `1355fbb9225bd9e80f819eb46d9179b3ce993da4` ومرجع بلس للقراءة `ea7faac9343150773a3a56658e0f77fa4cd25d1c`. نسخة الشفرة المؤهلة محليًا `be65ea9495173795eb64a1b02475db39bd4c2146`. إيداع التقارير منفصل.
- راجعنا مسار الإضافة في `routers/route.ts` و`setup-radius/route.ts` وواجهة `routers/page.tsx` وتتبعنا مزامنة `freeradius.service.ts`. [مقارنة الملفات والسلوك](MIKROTIK-COMPARISON-AR.md) و[الملفات المعدلة كاملة](MIKROTIK-CHANGES.txt).
- المشكلة المشتركة كانت اشتراط API للتسجيل المباشر وصعوبة استخدام سر محجوب. نفصل المسار اليدوي عن الإدارة وعن اعتماد النفق. مرجعا R01 وR02 لتحديد الفرق وR03 لهوية المصدر. [الإصدارات وفائدة كل مصدر](MIKROTIK-REFERENCES-AR.md).
- [الفحوص المنفذة](MIKROTIK-EVIDENCE.txt) ناجحة في الجولة النهائية. 1301 اختبارًا عامًا، 32 في مختبري إعداد الجهاز والتشخيص، 39 لمساعدات Python، وفحوص متصفح ومحاسبة منفصلة. لا إخفاق محلي متبقي في هذه الفحوص. [حدود النجاح](MIKROTIK-TEST-MATRIX-AR.md) تشمل 7 ميدانية وواحدة خارجية. ما زال يلزم تحقق جهازين فعليين وفرع سحابي قبل الإنتاج.
- للتراجع ألغ المعاينة أو استعد التغيير المملوك من سجل العملية في مهلته. لا تزل إعدادًا يدويًا ولا بيانات عميل. راجع [خطة عودة التطبيق والبيانات](MIKROTIK-FINAL-REPORT-AR.md).

## حدود مرجع الإصدارين

تعذّر فتح موقع MikroTik مباشرة في جولة التحقق. روجعت ملفات L2TP وPPP AAA وHotspot من نسخة الدليل المؤرشفة أعلاه للاستدلال على أسماء الخصائص. حقوق النصوص لأصحابها ولم تُستورد شفرة منها. لا تعني مراجعة دليل 7.24 ثبوت دعم كل بناء v6 لهذه الخصائص. يلزم تأكيد توفرها في الجهاز واختبار الخدمة كما ورد في [مصفوفة التوافق](ROUTEROS-COMPATIBILITY-AR.md).
