# مقارنة ربط MikroTik قبل التنفيذ

راجعت main في [الحديثة](https://github.com/salehbinamrat/Hadramout-Radiusnew/tree/1355fbb9225bd9e80f819eb46d9179b3ce993da4) وفي [بلس](https://github.com/salehbinamrat/Hadramout-RadiusPlus/tree/ea7faac9343150773a3a56658e0f77fa4cd25d1c). طابقت البصمتان الفرعين المتاحين عند البدء، وكانت قائمة طلبات الدمج المفتوحة فارغة. المراجعة للربط ومساراته المشتركة. لم يتغير بلس.

| المسار المقارن | النتيجة ودليلها | التصنيف |
|---|---|---|
| frontend/src/app/admin/network/routers/page.tsx و backend/src/app/api/network/routers/route.ts | في النسختين يُطلب اسم وكلمة مرور قبل تسجيل MikroTik ويُختبر API قبل حفظ الجهاز المباشر. يفشل تسجيل كرت مركزي لراوتر لا يتيح API عند هذه الخطوة حتى لو كان يستطيع إرسال RADIUS. | ميزة ناقصة مشتركة |
| نموذج الإضافة ودليل VPN | عرض خيارات النفق وسياق التجهيز في المسار المباشر يوحي بأن VPN لازم. لا يطلب الخادم معرف VPN للعنوان المباشر. | تعقيد غير لازم ومشكلة توثيق |
| routers/[id]/setup-radius/route.ts | تضمّن بلس السر في الرد. الحديثة لا تعيده. وجود hrSecret فارغ يوقف التنفيذ قبل إضافة الوجهة. يوجد تنبيه تحت الأوامر، لكن التوليد التلقائي للسر مع حجبه يجعل النقل اليدوي متعذرًا لمن لم يعينه بنفسه. | تحسين أمني مقصود وتراجع وظيفي في النقل اليدوي |
| backend/src/server/services/router-settings.ts و routers/test | فحص هوية الجهاز وقراءة النظير عند الحاجة وتقييد تغيير العناوين. خادم يختار عنوانًا تلقائيًا قد يحتار عند تعدد الواجهات. | تحسين أمني وتكامل غير مكتمل |
| routers/[id]/diagnostics و services/mikrotik/router-inspection.ts و lib/routeros-version.ts | توسع قراءة إصدار RouterOS وحالات القراءة الجزئية. عدم توفر أمر أو عدم دعم API لا يثبت فشل RADIUS. | تحسين موثّق ومشكلة توافق محتملة |
| api/radius/connection-status و services/radius/access-policy.ts و RadiusConnectionStatusPanel.tsx | تقييد النطاق واستبعاد الدليل الملتبس وتحسين هوية المصدر. قبول اسم الإدارة كعنوان بديل قد يلتبس مع NAS. | تحسين موثّق مع قيد للسجلات القديمة |
| services/radius/verified-disconnect.ts و RadiusFieldCheck.tsx | دليل الجلسة والإقرار والإغلاق وتتبع التجوال بدلاً من الاكتفاء بعدّ الجلسات. لا تعني ACK وحدها نهاية الخدمة. | تحسين موثّق |
| api/network/remote-sites و services/network/remote-site-planner.ts و RemoteSiteWizard.tsx و frontend/vps-install/hadramout-remote-site.py | مسارات أحدث لا مقابل لها بالاسم في بلس. حجز وبوابة وموافقة مستقلة وتحقق من المصدر واستعادة. الحقل التاريخي dellTunnelIp يحمل عنوان الخدمة في وضع AWS المستقل. | ميزة مضافة ومشكلة تسمية |
| CloudGatewayPanel.tsx و LightsailPair.tsx | التفريق بين مخطط البوابة وخطة الاستضافة المستقلة. لا يثبت نجاح القالب عمل الراوتر. | تحسين وتوثيق |
| router → freeradius.service.ts → hadramout-nas-sync.py | في الاثنين تُرسل قائمة المصادر الفعالة في وضع radius إلى مساعد محدود الصلاحية. مُنع اشتقاق عملاء VPN من loopback في الحديثة. في التثبيت المعني read_clients=no. لا يفتح المساعد الجدار الناري. | تحسين أمني |
| backend/freeradius-config و services/radius/login-policy.ts | القرار مركزي، والمنح الإضافية في الحديثة مقيدة بالكرت والمالك. إعداد الحسابات المحلية لا يحقق ذلك. | تحسين موثّق |

تثبت الصور عمل لوحة الإدارة بعد تصحيح الصلاحيات وظهور بصمة البناء. لم يُسجّل منها سبب ميداني قاطع لانقطاع الكروت. لا دليل على تنفيذ سكربت بعينه أو رفض السر أو غياب قاعدة جدار. تُحسم الحالة بتجربة من عنوان المرسل الفعلي مع مطابقة القبول والمحاسبة.
