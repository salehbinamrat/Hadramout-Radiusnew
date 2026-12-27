# سجل المرحلة 53 بعد دمج الطلب 3

المستودع Hadramout-Radiusnew · مصدر 24.0.9 · [خطوات تجهيز Debian 13](debian13-field-ar.md) · [نموذج الجولة](field-53-ar.html)

## النسخة المدمجة

تُظهر [مراجعة الطلب 3](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/3) ثلاثة إيداعات و73 ملفًا متغيرًا. نجحت الفحوص الإلزامية الـ69 على `baef53c` قبل تنفيذ الدمج بموافقة المالك. دُمجت التغييرات بإيداع [واحد](https://github.com/salehbinamrat/Hadramout-Radiusnew/commit/2ba2ea6f732623e901dca0ba4184346c683e5dfc) مباشرة بعد `6ad60bf`. تطابقت شجرة الملفات مع الطلب. ظهرت القاعدة 30625208 فعّالة بلا استثناءات وصلاحية الكتابة للمالك وحده. لم تتغير سياسة الدمج.

- البصمة المدمجة `2ba2ea6f732623e901dca0ba4184346c683e5dfc`
- شجرة المصدر `4c32638828e5c7de609c87ae59436e2b3d651c44`

## اختبارات GitHub على البصمة المدمجة

نجحت المسارات الاثنا عشر. نجحت 61 مهمة وتُخطيت 11 حسب شروطها. تخص عشر مهام تجميع نتائج طلبات المراجعة ومجموعات الدمج. تتطلب مهمة نشر APK إجراء نشر منفصلًا. نجح فحص main وفحص مزامنة التغييرات. يفتح كل رابط سجل التشغيل المعني.

| المسار | المحفّز | نجحت | تخطٍّ مشروط |
|---|---|---:|---:|
| [Agent voucher integration](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135937942) | يدوي | 25 | 1 |
| [Build Native APKs](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135900665) | دفع | 7 | 2 |
| [Canonical main qualification](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135900767) | دفع | 2 | 1 |
| [Check Web Frontend](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135940612) | يدوي | 12 | 0 |
| [CI workflow validation](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135943708) | يدوي | 1 | 1 |
| [Customer native backend lab](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135946096) | يدوي | 1 | 1 |
| [Flutter Apps CI](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135948640) | يدوي | 5 | 1 |
| [AR20 invoice browser](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135951277) | يدوي | 1 | 1 |
| [Phase 21-26 Governance & Docker Build Gates](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135900726) | دفع | 3 | 1 |
| [RadiusPlus 5A Debian boot and restore](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135900651) | دفع | 2 | 1 |
| [RADIUS P0 & Security Fast Checks](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135954027) | يدوي | 1 | 1 |
| [Sync README Changelog](https://github.com/salehbinamrat/Hadramout-Radiusnew/actions/runs/52135900630) | دفع | 1 | 0 |

## الأدلة والحدود

- نجح التحليل والاختبار وبناء المعاينات للتطبيقات الخمسة والتحقق من ملفات APK. نجح مختبر الإقلاع مرتين على Debian 13 و12 عبر QEMU دون بطاقة شبكة، مع الاستعادة وتسجيل الدخول والتعافي من الانقطاع. لا تعطي هذه الاختبارات قياسًا لسعة خادم الموقع.
- نجح فحص مصدر Git من نسخة HTTPS نظيفة ووضع --check. نجحت 1224 حالة في المجموعات المحلية و35 حالة قبول في ثماني مجموعات. يُراجع كل عداد ضمن مجموعته لتداخل التغطية. نجحت 127 حالة ضمن 15 مجموعة MariaDB مالية وتشغيلية.
- في مختبر Debian 13.7 المحلي نجح FreeRADIUS 3.2.7 وMariaDB 11.8.9 مع PAP وCHAP، واستقلال مصدرين على loopback لهما معرّف جلسة واحد. بقي العداد 180 بعد تكرار Stop ووصول تحديث متأخر، ونجح اختبار تجاوز 32 بت. بقي القيد المالي واحدًا بعد إعادة التشغيل. اختُبرت سبع محاكيات استجابة RouterOS تشمل جهازًا محدود القدرات وآخر مجهول الإصدار.
- اختُبرت الترقية المحلية باستخدام SQL من 36 إلى 39 ترحيلًا وحُفظ 16 سجلًا مع محاكاة فشل جزئي واستعادة. استعملت الاختبارات المحلية عميل Prisma المولّد للمختبر مع RADIUSPLUS_LAB_MARIADB=1. لدى GitHub توليد مستقل للعميل الأصلي.

## متابعة محلية بعد الدمج

- أضيف جرد أولي دون صلاحيات إدارية. يفرّق بين عدم ظهور المسارات المعروفة وبين وجود آثار أو تعذّر الجزم. لا يفحص الجدار أو إصدار التطبيق العامل. ابقِ الأداة والتقارير خارج النسخة المفحوصة.
- **QA-53-FIELD** أمكن تكرار دليل الجهاز A تحت B بتحديث وقت التقرير أو تغير عدد العينات. أعيد إنتاج الخلل في Chromium. يقارن النموذج الآن المرجع والوقت المشتركين، ويرفض العداد المستحيل أو السابق للمحاولة، ويمنع تجاهل ملف غير صالح حتى إزالته. يدعم حفظ تجربة جزئية ويسرد أسباب المراجعة. لا تمنح مقارنة المحاولات دليل هوية. يلزم تحقق المشغّل من كل جهاز ونسخة.
- أضيف اختبار الجرد الآلي وأدرج اختبارا النموذج ومزامنة الجلسات في مسار Chromium للطلب التالي. اختُبر الفرع محليًا. لا تغطي نتائج GitHub أعلاه أعمال المتابعة.
- لصنع الحزمة توضع نسخ 00-debian13.py وfield-53-ar.html في مجلد مستقل مع نسخة HTML من دليل التجهيز وورقة طباعة اختيارية وملف SHA256SUMS. افحص البصمات من مصدر موثوق قبل استخدام الأداة.

## القرار التالي

يبقى الإصدار معلّقًا بسبب غياب الأدلة الميدانية. بعد الإذن باختبار الجهازين وتحقق هوية NAS وقيود الباقة وStop وعودة المسار، انتقل إلى 54 لتشغيل مستقل عن Dell ثم 55–60 وفق [خطة التأهيل](round-5-ar.md). يلزم ربط القبول بالنسخة المختبرة فعليًا عند أي تغيير لاحق. لا تشمل موافقة الدمج نشر إصدار أو تشغيل أجهزة.
