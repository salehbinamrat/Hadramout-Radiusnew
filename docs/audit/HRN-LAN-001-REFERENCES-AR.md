# ما أخذناه من المراجع

نستفيد من تصميم سير العمل والضوابط، دون نسخ تطبيق آخر أو تشغيله أو تغيير من يملك الحسابات. أرقام السجل الأقدم أدناه تخص [فهرس الملفات المثبتة مع بصمات المصدر](MIKROTIK-REFERENCES-AR.md) وقد تختلف عن ترقيم هذا التوجيه. المراجعة انتقائية وليست اعتمادًا لجميع الإصدارات أو التراخيص.

| المصدر والرخصة أو حدود القراءة | الفكرة والتطبيق | حدود الاستفادة والدليل |
|---|---|---|
| [RadiusPlus](https://github.com/salehbinamrat/Hadramout-RadiusPlus/tree/ea7faac9343150773a3a56658e0f77fa4cd25d1c) مرجع المالك | تقليل أسئلة البداية وعرض الوسيلة اليدوية أولًا | لا إعادة للسر في استجابة القالب. router-settings-browser |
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
