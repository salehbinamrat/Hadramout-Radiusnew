# المراجع الهندسية

راجعت التنفيذ المحلي وإصداراته. أعدت محاولة قراءة الروابط الخارجية عبر بيئة العمل. تعني عبارة «محجوب» أن الوسيط رفض اتصال HTTPS إلى الصفحة، فلا أنسب إليها تحققًا لم يقع. يبين العمود الأخير مسار المراجعة في المشروع أو الحاجة المتبقية. لا توجد خدمة دفع أو اعتماد تشغيلي جديد.

|رقم|المصدر|نتيجة الوصول|التطبيق أو قيد المقارنة|
|---|---|---|---|
|01|[RouterOS RADIUS](https://manual.mikrotik.com/docs/authentication-authorization-accounting/radius/)|محجوب|خصائص الحصة والسرعة وClass تحتاج تأكيد النسخة على الجهاز.|
|02|[RFC 2865](https://datatracker.ietf.org/doc/html/rfc2865)|محجوب|اختبار قبول ورفض وClass على المنفذين. لا ادعاء بمراجعة النص الخارجي.|
|03|[RFC 2866](https://datatracker.ietf.org/doc/html/rfc2866)|محجوب|اختبار Start وInterim وStop والتكرار وتأخر التسليم.|
|04|[RFC 2869](https://datatracker.ietf.org/doc/html/rfc2869)|محجوب|التحقق العددي من Gigawords في المختبر.|
|05|[rlm_sql](https://wiki.freeradius.org/modules/Rlm_sql)|محجوب|فحص SQL المحلي وملف default مع محرك 3.2.7.|
|06|[Data Usage Reporting 4](https://www.freeradius.org/documentation/freeradius-server/4.0.0/howto/modules/sql/data-usage-reporting.html)|محجوب|لم تُنقل تهيئة الإصدار الرابع إلى الثالث.|
|07|[FreeRADIUS Server](https://github.com/FreeRADIUS/freeradius-server)|صفحة GitHub|راجعت وصف المشروع وموارد الخادم. اختبرت ملفات المشروع مع ثنائي Debian المطابق للمختبر.|
|08|[RADIUSdesk](https://www.radiusdesk.com/wiki24/radius/rad_profiles)|محجوب|موضوع المقارنة ملكية الملف التجاري. المرجع المحلي management_resources.|
|09|[OpenWISP RADIUS](https://github.com/openwisp/openwisp-radius)|صفحة GitHub|راجعت وصف تطبيق خدمة RADIUS وتطبيقاته الإدارية والاستيراد. بقيت حدود المؤسسات محكومة بتفويض هذا المشروع.|
|10|[OpenWISP Limits](https://openwisp.io/docs/25.10/radius/user/enforcing_limits.html)|محجوب|يلزم تأهيل توزيع الحصة قبل السماح بأكثر من جلسة.|
|11|[OpenWISP Simultaneous Use](https://openwisp.io/docs/dev/radius/user/simultaneous_use.html)|محجوب|اختبار محلي لطلبين قبل Start. لم نعتمد عقد نسخة التطوير.|
|12|[OWASP Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)|محجوب|إعادة التحقق في المعاملة وعند تسليم ملف الباقة.|
|13|[OWASP Multi-Tenant](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html)|محجوب|حجب الموارد المشتركة عن المفوّض الجزئي.|
|14|[Prisma v6](https://www.prisma.io/docs/orm/v6/prisma-client/queries/transactions)|محجوب|راجعنا الأنواع المحلية 6.19.3 والمعاملات التسلسلية واختبار التعارض.|
|15|[MariaDB FOR UPDATE](https://mariadb.com/docs/server/reference/sql-statements/data-manipulation/selecting-data/for-update)|محجوب|الاختبار الفعلي للتحكّم في صف الدفعة وإعادة المعاملة.|
|16|[Stripe Prices](https://docs.stripe.com/products-prices/manage-prices)|محجوب|استخدام معرّف تقني مستقل لكل إصدار. لا دمج مالي.|
|17|[PDFKit Getting Started](https://pdfkit.org/docs/getting_started.html)|محجوب|اختبار إنشاء المستند والصفحات على الإصدار المحلي.|
|18|[PDFKit Text](https://pdfkit.org/docs/text.html)|محجوب|قياس عرض النص ورسم حقول منفصلة.|
|19|[PDFKit Paper Sizes](https://pdfkit.org/docs/paper_sizes.html)|محجوب|تحويل 210 و297 مم إلى نقاط والتحقق من مواضع النص.|
|20|[PDFKit Images](https://pdfkit.org/docs/images.html)|محجوب|صورة مستقلة يعاد استخدامها في المستند.|
|21|[PDFKit](https://github.com/foliojs/pdfkit)|صفحة GitHub|راجعت وصف المكتبة ومصدر 0.13.0 المثبت لدراسة تقسيم الكلمات عند التشكيل ومخبأ layout. استخدمنا النص المتجهي وCairo.|
|22|[Sharp](https://sharp.pixelplumbing.com/api-resize/)|محجوب|اختبار الخلفية محليا بالإصدار 0.35.6.|
|23|[Window.open](https://developer.mozilla.org/en-US/docs/Web/API/Window/open)|محجوب|اختبارات Chromium لفقد النافذة وحظرها.|
|24|[Blob](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Schemes/blob)|محجوب|عرض الملف الثنائي ورابط تنزيل بديل والإنهاء عند مغادرة الصفحة.|
|25|[Content-Disposition](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Disposition)|محجوب|استجابة inline خاصة مع منع التخزين.|
|26|[Number precision](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/EPSILON)|محجوب|أجزاء المئة الصحيحة بمدخلات محدودة وتصحيح 52.35 مم.|
|27|[unpdf](https://github.com/unjs/unpdf)|صفحة GitHub|راجعت وصف استخراج النصوص والفرق بين الحزمة الخادمة والعارض. 3.1.0 محليا. إغلاق loadingTask.|
|28|[PDF.js](https://github.com/mozilla/pdf.js)|صفحة GitHub|راجعت وصف العارض وأمثلة pdfjs-dist. استعملنا واجهة المستند من خلال unpdf لمواقع النصوص.|
|29|[Playwright](https://playwright.dev/docs/test-assertions)|محجوب|أُجريت تجارب Chromium عبر Playwright 1.58.2.|
|30|[Hadramout-Radiusnew](https://github.com/salehbinamrat/Hadramout-Radiusnew)|Git|المصدر المعتمد للشفرة والاختبارات والسياسات. تحقق fetch من main قبل العمل وفي نهايته.|
