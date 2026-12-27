# دمج طلب المراجعة رقم 1 وتحقق النسخة الموحّدة

27 ديسمبر 2026 · Hadramout-Radiusnew · الإصدار المصدري 24.0.9

## قرار الدمج

دُمج [الطلب رقم 1](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/1) بعد موافقة صالح ونجاح جميع الفحوص الإلزامية. تحولت إيداعات الطلب الثلاثة بطريقة Squash إلى [إيداع واحد على main](https://github.com/salehbinamrat/Hadramout-Radiusnew/commit/48c3f24be59c4bf453f13f8de31ec55541992d88) في 11:42:28 بالتوقيت العالمي. الأب الوحيد `2d06c39`. طابقت شجرة ملفات الدمج شجرة رأس الطلب `8db70c2`. لم يتضمن الدمج التطوير المحلي التالي.

- بصمة main هي `48c3f24be59c4bf453f13f8de31ec55541992d88`.
- بصمة شجرة الملفات هي `067d0d32af895ee335d1d0e33add6b4492c0431b`.
- بقيت [القاعدة 30625208](https://github.com/salehbinamrat/Hadramout-Radiusnew/rules/30625208) فعّالة قبل الدمج وبعده. الحساب الوحيد بصلاحية كتابة هو `salehbinamrat`. يمنع GitHub الدفع المباشر والقسري والحذف، ويفرض تحديث الطلب وحل المناقشات ودمج Squash. لا يوجد تجاوز أو دمج تلقائي.
- عدد الموافقات الإلزامية صفر لأن الحساب لا يعتمد طلبه بنفسه. موافقة صالح الصريحة شرط إجرائي مستقل. يلزم تعديل السياسة قبل منح كاتب آخر حق الدمج.
- رُصدت حالة الدمج المحجوبة أثناء انتظار الفحوص، ثم الحالة الجاهزة بعد نجاحها. لم يُستخدم تجاوز إداري.

## سجل GitHub Actions

كل رابط يشير إلى المحاولة المحددة. الأعداد في الجدول للمهام الناجحة. لا يمثل تعدد مسارات الاختبار تعدد عمليات الدمج.

|المسار|إعادة الاختبار على الطلب|إعادة الاختبار على main|
|---|---|---|
|Agent voucher integration|[طلب المراجعة · 26](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209916/attempts/2)|[يدوي · 25](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103319064/attempts/1)|
|Build Native APKs|[طلب المراجعة · 8](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209848/attempts/2)|[يدوي · 7](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103293188/attempts/1)|
|Canonical main qualification|[طلب المراجعة · 2](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209853/attempts/2)|[تلقائي · 2](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103268801/attempts/1)|
|Check Web Frontend|[طلب المراجعة · 12](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209866/attempts/2)|[يدوي · 12](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103296788/attempts/1)|
|CI workflow validation|[طلب المراجعة · 2](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209861/attempts/2)|[يدوي · 1](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103311141/attempts/1)|
|Customer native backend lab|[طلب المراجعة · 2](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209841/attempts/2)|[يدوي · 1](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103303545/attempts/1)|
|Flutter Apps CI|[طلب المراجعة · 6](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209862/attempts/2)|[يدوي · 5](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103300183/attempts/1)|
|AR20 invoice browser|[طلب المراجعة · 2](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209864/attempts/2)|[يدوي · 1](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103306939/attempts/1)|
|Phase 21-26 Governance & Docker Build Gates|[طلب المراجعة · 4](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209860/attempts/2)|[تلقائي · 3](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103268774/attempts/1)|
|RadiusPlus 5A Debian boot and restore|[طلب المراجعة · 3](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209896/attempts/2)|[تلقائي · 2](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103268851/attempts/1)|
|RADIUS P0 & Security Fast Checks|[طلب المراجعة · 2](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209839/attempts/2)|[يدوي · 1](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103314863/attempts/1)|
|Sync README Changelog|[طلب المراجعة · 1](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52099209876/attempts/2)|[تلقائي · 1](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52103268817/attempts/1)|

على الطلب نجحت المسارات الاثنا عشر و70 مهمة منها الفحوص المطلوبة الـ69 من GitHub Actions. نجحت مزامنة README المشروطة بملفاتها. تخطّى GitHub النشر وفحص `radiusplus-main` المخصص للفرع الرئيسي. لم يفشل أي مسار.

بعد الدمج نجحت المسارات الاثنا عشر على `48c3f24` نفسه، أربعة بالدفع وثمانية يدويًا. نجحت 61 مهمة وتُخطّيت 11 حسب شروطها، وهي النشر وعشرة فحوص ختامية خاصة بالطلبات ومجموعات الدمج. نجح فحص النسخة الرئيسية ومزامنة README. لا فشل ولا إلغاء.

## التطوير التالي في فرع محلي واحد

يحمل `feat/qualification-round-4` تحسينات الجولة الثالثة والتعديلات التالية فوق النسخة المدمجة. مرجع الكود `b099189`. اختبارات هذا الفرع محلية ومستقلة عن أدلة GitHub أعلاه. نجحت 127 حالة في 15 مجموعة على MariaDB و13 اختبار تكامل آخر، إضافة إلى نجاح جميع مجموعات pnpm test وفحص TypeScript. تتداخل الاختبارات ولا تُجمع الأعداد.

|المرحلة|النتيجة المحلية|الفجوة المتبقية|
|---|---|---|
|53 · راديوس وNAS|ثُبتت أوقات الإغلاق وأسبابه عند وصول حزم متأخرة وفُصلت هويات الجلسات حسب الراوتر. نجح اختبار FreeRADIUS مع MariaDB عبر مصدرين محليين، وتحققت المصادقة وحساب العدادات وعدم تكرار الإيراد.|فحص الفصل وإعادة الاتصال على جهازين فعليين مأذونين.|
|54 · السحابة|منع استخدام منفذ الفصل 1700 للنفق، وتقييد تقارير سحب النظير، وإظهار تنبيه عند تفعيل التمرير في وضع AWS وحده. نجح اختبار المخطط بخمسة أوضاع عرض.|اختبار عزل المواقع ومسار الرجوع على شبكة اختبار مأذونة.|
|55 · الفواتير والكروت|التحقق من بيانات المستلم والفاتورة عند حجز كل إشعار. نجحت 19 حالة فواتير شملت تعديل القيمة والاستحقاق والمالك ورابط الدفع والبريد بين القنوات. استُخدم مزود إرسال محاكى.|اختبار إرسال فعلي مأذون ومطابقة الطباعة المادية والتسوية.|
|56 · الأجهزة|نجحت 35 حالة للهوائيات وستارلينك، مع اختبار عرض 505 أطباق ببيانات اصطناعية.|قراءات ومطابقة أصول فعلية في مختبر مأذون.|
|57 · الصلاحيات|نجحت 28 حالة وصول وعزل وتجربة تنافس على استهلاك رمز استرداد واحد واختبار عامل الدفع.|التأكد من إبطال الأذونات في جميع المهام الخارجية المؤجلة.|
|58 · الاستعادة والأداء|هجرة إضافية رقم 39، دون تعديل ملفات الهجرات السابقة. نجحت ترقية SQL من 36 إلى 39 مع فشل متعمّد واستعادة، وتطبيق 39 على نسخة من 38 وتكرارها دون تغيير السجلات. نجح الاسترجاع المشفّر ورفض SQL ناقص. لم تسجّل تجربة 100 و500 و1000 جلسة أخطاء.|اختبار Prisma الكامل للنسخة المحلية واستعادة مستقلة على العتاد وDrive.|
|59 · الواجهة|شغّلت اختبارات Chromium جميع ملفات فحص المتصفح الـ44 على الواجهة `12cd7df` التي بقيت مطابقة في مرجع الكود. شملت صفحة الفواتير 393 و1440 بكسل، وبلغ تباين نص التعافي لستارلينك 7.30 نهارًا و10.39 ليلًا.|المطابقة البصرية على هواتف حقيقية والتطبيقات الخمسة.|
|60 · الحوكمة|نجحت بوابات 21–26 وفحص الاعتماديات والاختبارات المحلية. أداة قراءة القواعد الآن تتحقق من الكاتب الوحيد وتعطيل الدمج التلقائي.|موافقة رفع الفرع، تشغيل GitHub على بصمته، ثم اعتماد مستقل للدمج والإصدار والنشر.|

## ملاحظة تحقق مهمة

قد تعطي أداة التحقق الموجودة في `48c3f24` إنذارًا خاطئًا لأن GitHub يعيد قيمة افتراضية مفعّلة لخيار موافقات تغييرات Copilot غير المنسوبة. وفق [مخطط GitHub الرسمي](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.json) يسري هذا الخيار عند اشتراط عدد موافقات أكبر من صفر. تحققنا من القاعدة المطبقة مباشرة، وصُحّحت الأداة في الفرع المحلي مع اختبارات تمنع قبول مراجعين إضافيين أو فحص ناقص أو متخطّى. لم تتغير إعدادات الحماية.

لم يُرفع الفرع المحلي أو يُدمج، ولم تُنشأ نسخة إصدار ولم تتغير بيئات الإنتاج أو مستودع RadiusPlus. ما زال قرار الجاهزية للإنتاج معلّقًا إلى حين تقديم الإثباتات الميدانية وموافقة صالح.
