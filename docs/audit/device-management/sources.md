# سجل المصادر ومجال استخدامها

سجّل الفحص تعذر الوصول المباشر إلى صفحات المراجع العامة من بيئة التطوير. راجعت ما أمكن من المصادر الأصلية عبر GitHub. الرقم المختصر في الجدول بصمة ملف أو مراجعة المصدر، وتظهر البصمات الكاملة للمستودعات أدناه. حيث تعذرت مراجعة المصدر أو الترخيص لم تُنقل شيفرة. لا تعني دراسة المرجع توافق الجهاز أو تأهيل تسجيل الدخول.

| المصدر المطلوب | ما أمكن مراجعته والترخيص | التطبيق والنتيجة |
|---|---|---|
| [دليل airOS 8](https://dl.ui.com/guides/airOS/airOS_UG_V80.pdf) | تعذّر التحقق المباشر من الصفحة وترخيصها | تحديد نطاق SSH وSNMP وفصل Watchdog. قراءة transport.ts وtelemetry.ts اختُبرت بصيغ محاكية فقط |
| [مساعدة Ubiquiti](https://help.ui.com/) | تعذّر التحقق المباشر من الصفحة وترخيصها | سلوك الاتصال ومقارنة قياسات cards.ts. يلزم جهاز اختبار |
| [تنزيلات Ubiquiti](https://ui.com/download) | تعذّر التحقق المباشر من الصفحة وترخيصها | إصدار WA.v8.7.22 مستهدف. لا تأكيد لمطابقة موديل أو إصدار بعينه |
| [OpenSSH](https://man.openbsd.org/ssh_config) | [d0cb74b33d](https://api.github.com/repos/openssh/openssh-portable/git/blobs/d0cb74b33dbeff42337368a28a955041ceeebcd3)، لم يحسم الترخيص للمستند | التوقف عند تغير المفتاح في transport.ts وcards.ts. نجح رفض الهوية المختلفة في المختبر |
| [RFC 792](https://www.rfc-editor.org/rfc/rfc792) | تعذّر التحقق المباشر من الصفحة وترخيصها | ICMP لفحص الوصول في worker.ts. حالات الفشل والعودة نجحت بمحاكي |
| [RFC 3411](https://www.rfc-editor.org/rfc/rfc3411) | تعذّر التحقق المباشر من الصفحة وترخيصها | قيود SNMP للقراءة في transport.ts. لم تُفحص قيم جهاز فعلي |
| [بوابة ستارلينك](https://www.starlink.com/) | تعذّر التحقق المباشر من الصفحة وترخيصها | الوجهة الرسمية في StarlinkPortal.kt وAppDelegate.swift. اختبار الدخول والتحديات معلق |
| [دعم ستارلينك](https://www.starlink.com/support) | تعذّر التحقق المباشر من الصفحة وترخيصها | ربط ACC بالتأكيد في directory.ts. حدود الاشتراك وتعدد الحسابات الحية بانتظار تحقق رسمي |
| [AndroidX Profile](https://developer.android.com/reference/androidx/webkit/Profile) | AndroidX 2beabf36b4، Apache-2.0. اعتماد المشروع 1.12.1 | ملف مستقل في StarlinkPortal.kt. يلزم WebView مدعوم |
| [AndroidX ProfileStore](https://developer.android.com/reference/androidx/webkit/ProfileStore) | AndroidX 2beabf36b4، Apache-2.0. اعتماد المشروع 1.12.1 | مسح الملف المحدد بعد إنهاء WebView. اجتاز فحص الشيفرة، يلزم اختبار المسح على هاتف |
| [AndroidX WebViewCompat](https://developer.android.com/reference/androidx/webkit/WebViewCompat) | AndroidX 2beabf36b4، Apache-2.0. اعتماد المشروع 1.12.1 | تعيين الملف قبل أول تحميل في StarlinkPortal.kt. اختبار ترتيب الاستدعاءات نجح |
| [AndroidX WebViewFeature](https://developer.android.com/reference/androidx/webkit/WebViewFeature) | AndroidX 2beabf36b4، Apache-2.0. اعتماد المشروع 1.12.1 | رفض الفتح عند غياب MULTI_PROFILE. لا جلسة بديلة. يلزم جهاز غير داعم |
| [قنوات Flutter](https://docs.flutter.dev/platform-integration/platform-channels) | [ce4e9ad847](https://api.github.com/repos/flutter/website/git/blobs/ce4e9ad8473f9712b782969cca0920ae4cb6ead5)، لم يحسم الترخيص للمستند | ربط starlink_portal_webview_screen.dart مع Kotlin وSwift. تثبيت هوية التثبيت في التخزين الآمن |
| [WKWebsiteDataStore](https://developer.apple.com/documentation/webkit/wkwebsitedatastore) | [dcab0400bf](https://api.github.com/repos/WebKit/WebKit/git/blobs/dcab0400bfdd58f9d16726aba6ce66492f7be34b)، BSD وفق ترويسة الملف | مخزن بيانات مستقل بالمعرف في AppDelegate.swift يتطلب iOS 17. لم يُبنَ عبر Xcode هنا |
| [Android App Links](https://developer.android.com/training/app-links) | تعذّر التحقق المباشر من الصفحة وترخيصها | لم يُفعّل التحويل من الويب. يلزم نطاق موثق وربط مثبت بالتطبيق. لا تحويل غير موثوق |
| [Playwright](https://playwright.dev/docs/browser-contexts) | [d34759c185](https://api.github.com/repos/microsoft/playwright/git/blobs/d34759c18549026d7cba3558ce8357d6e441c4c7)، Apache-2.0 | سياق اختبار معزول في antennas-browser.mjs. نجح فحص الويب، منفصل عن اختبار هواتف حقيقية |
| [MDN Cookies](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies) | [ad4bd579ec](https://api.github.com/repos/mdn/content/git/blobs/ad4bd579ec050d334977e3c0111d62d58d65d41d)، لم يحسم الترخيص للمستند | مشاركة بيانات الأصل بين التبويبات. يتجنب StarlinkProfilesPanel.tsx أي فتح مشترك. نجح اختبار الرفض |
| [OWASP لإدارة الجلسات](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) | [807708f8ad](https://api.github.com/repos/OWASP/CheatSheetSeries/git/blobs/807708f8ad28bb9948c312923fcdd505b4af384e)، CC-BY-SA-4.0 | عزل الحالة وعدم تبادل بيانات اعتماد البوابة في directory.ts وجسور التطبيق. تحقق خادمي |
| [OWASP MASVS](https://masvs.owasp.org/MASVS/) | [da0d8e912f](https://api.github.com/repos/OWASP/owasp-masvs/git/blobs/da0d8e912f3c5d0522f0a38dd74b223d0402a6e9)، CC-BY-SA-4.0 | تقليل بيانات التطبيق في starlink_portal_webview_screen.dart. حماية المنصة تحتاج مراجعة جهاز |
| [OWASP لمنع SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) | [32aa2810f8](https://api.github.com/repos/OWASP/CheatSheetSeries/git/blobs/32aa2810f8155288c04d6c5214a652a8759ab1f8)، CC-BY-SA-4.0 | تقييد العنوان والمنفذ قبل الاتصال عبر policy.ts وstore.ts. رفض loopback بالمختبر |
| [Prisma 6](https://www.prisma.io/docs/) | [c7e3e49019](https://api.github.com/repos/prisma/docs/git/blobs/c7e3e4901923545d7d31f0d4528b86a6bd57067b)، لم يحسم الترخيص للمستند | معاملات وحجز متزامن في timers.ts وdirectory.ts. نجح الاختبار مع Prisma 6.19.3 |
| [MariaDB](https://mariadb.com/docs/) | تعذّر التحقق المباشر من الصفحة وترخيصها | الإصدار 11.8.9 بالمختبر. قفل الصف وترحيل 43 واختبار منع التكرار |
| [Next.js](https://nextjs.org/docs) | [a9207a9cd6](https://api.github.com/repos/vercel/next.js/git/blobs/a9207a9cd642dc5c66260e207ee68cb30bbccd21)، MIT | معالجات route.ts في الإصدار 16.5.3 مع عدم تخزين الاستجابات الحساسة. نجح البناء |

صور إعدادات الانتينات ونموذج الإضافة وصورة إدارة ستارلينك وفيديو ستارلينك كاش، وهي المراجع 24 إلى 27، غير متاحة في المحادثة الحالية. جرى التنفيذ من الوصف المكتوب.

## المراجع المفتوحة والإضافات

| المصدر | المراجعة والترخيص | ما استُخدم والحدود |
|---|---|---|
| [zabbix/zabbix](https://github.com/zabbix/zabbix/tree/a68ce3b8700f82d36d6b5ff43b7fc1c24073b028/templates/net/ubiquiti_airos_snmp) | `a68ce3b8700f82d36d6b5ff43b7fc1c24073b028`، AGPL-3.0 | قالب Ubiquiti airOS SNMP 8.2 ومسار فحص الإخفاق المتكرر. worker.ts وcards.ts. نجاح ثلاث محاولات والعودة. لم يثبت توافق القراءة الميدانية |
| [Szymon-Kozak/fyp-signal-monitor](https://github.com/Szymon-Kozak/fyp-signal-monitor/tree/924992965c564d835d36d01096d1c35db2162e09) | `924992965c564d835d36d01096d1c35db2162e09`، غير محدد | دراسة سلوك wstalist فقط. استُخدم محلل المشروع في telemetry.ts وtransport.ts. اختبار عينات AP وStation وإخفاء القيم الملتبسة |
| [mscdex/ssh2](https://github.com/mscdex/ssh2/tree/0bd819100bae2c0fb12f447f1043b3bf9372f16a) | `0bd819100bae2c0fb12f447f1043b3bf9372f16a`، MIT | مكتبة المشروع القائمة. hostVerifier وفحص المفتاح قبل المصادقة وأوامر مقيدة في transport.ts. اختبارات SSH محلية وتحقق من تغير الهوية |
| [node-cron/node-cron](https://github.com/node-cron/node-cron/tree/4c40b1af3bc65b6718de86aa92119cb3865f7226) | `4c40b1af3bc65b6718de86aa92119cb3865f7226`، ISC | مفهوم عدم التداخل. جرى استخدام antenna-worker.ts وtimers.ts مع قاعدة البيانات والتوقيت بدل إضافة مجدول آخر. نجح منع الطلب المتكرر |
| [androidx/androidx](https://github.com/androidx/androidx/tree/2beabf36b4198e797c16da1c3876d6426d90637b/webkit) | `2beabf36b4198e797c16da1c3876d6426d90637b`، Apache-2.0 | مصدر AndroidX WebKit مقابل [فرع Android الرسمي](https://android.googlesource.com/platform/frameworks/support/+/androidx-main/webkit/). تحقق ترتيب الملف في StarlinkPortal.kt، والتحقق الحي معلق |
| [SpaceExplorationTechnologies/enterprise-api](https://github.com/SpaceExplorationTechnologies/enterprise-api/tree/0cc45a7d6acbd192c6a8f20273e89a99275b0f58) | `0cc45a7d6acbd192c6a8f20273e89a99275b0f58`، غير محدد | المستودع يشير إلى واجهة gRPC المحلية ولا يثبت مخطط الفوترة. starlink-sync.ts يقيّد التكامل المتاح في المشروع ويتوقف عند غياب دليل ACC أو العملة. اختبارات بيانات مصطنعة فقط |

جرى إعداد هدف iOS بالاستفادة من [قالب Flutter](https://github.com/flutter/flutter/tree/6fba2447e95c451518584c35e25f5433f14d888c/packages/flutter_tools/templates/app) المطابق لمراجعة المشروع. أُدرج نص BSD في `mobile/admin_app/ios/Flutter/LICENSE`. منطق فتح الحساب وعزله في AppDelegate.swift خاص بالتطبيق. لا تُشغَّل خدمات Zabbix أو Python أو أي نظام خارجي جديد. لم تُنقل آليات تخزين اعتماد من نماذج خارجية.
