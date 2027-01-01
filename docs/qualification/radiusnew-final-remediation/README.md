# تأهيل الكروت والمحاسبة بعد طلب الدمج 36

> [نتيجة متابعة الحالات الـ66](FOLLOWUP-66-AR.md) · [فحص الحماية المحدّث](BOUNDARY-66-AR.md) · [قرار الجاهزية الحالي](RELEASE-READINESS-AR.md). الأدلة السابقة أدناه تخص الجولة الأولى.

**جاهز للمراجعة المحلية فقط. الدمج والنشر والاعتماد محجوبة.** بدأ هذا الفرع من 013925a للإصدار 24.0.15. المرشح البرمجي 84e72c3. لم يرفع خارجيًا. راجع [التقرير التنفيذي](IMPLEMENTATION-REPORT-AR.md) ثم [قرار الجاهزية](RELEASE-READINESS-AR.md).

## سجل التنفيذ

- [البنود الـ37](REQUIREMENTS.tsv) و[الأسباب الجذرية](ROOT-CAUSES-AR.md) و[الصلاحيات](AUTHORIZATION-MATRIX.tsv) و[تغييرات الشفرة والاختبارات](CHANGED-FILES.tsv).
- [القبول A–G](ACCEPTANCE-MATRIX.tsv) و[إعادة تقييم الثلاثين](VOUCHER-30.tsv) و[متابعة الـ31](FOLLOWUP-31.tsv). لكل مجموعة نظام ترقيم مستقل.
- [تشغيل المختبرات](RUNS.tsv) و[الفحوص](evidence/checks.txt) و[محاولات الإعادة](evidence/retests.txt) و[تاريخ GitHub](evidence/history.json).
- [تدقيق الأرشيف](ARCHIVE-AUDIT.md) و[المطابقة المالية](ACCOUNTING-RECONCILIATION.md) و[الجلسات](SESSION-RECONCILIATION.md) و[طابور الفصل](DISCONNECT-QUEUE.md).
- [الطباعة](PRINT-SCOPE-REPORT.md) و[تطبيقات الجوال والأجهزة](MOBILE-QUALIFICATION.md) و[أعمال الميدان](FIELD-ACCEPTANCE-AR.md).
- [الأداء](PERFORMANCE-BEFORE-AFTER.md) و[الترقية](DATABASE-MIGRATION-REPORT.md) و[الاستعادة](BACKUP-RESTORE-REPORT.md) و[المصادر](REFERENCES-AR.md).
- [مسودة طلب المراجعة المحلية](PR-DRAFT-AR.md).

## اللقطات

التقاط Chromium ببيانات اصطناعية. المقارنة البصرية الأولى توضح تطور الجدول في الطلب السابق 36 من أساسه d846c60. الفصل البصري بين العمودين كان موجودًا في main عند بدء العمل الحالي. يختبره الفرع مرة أخرى. لا تمثل محاكاة عرض الهاتف تطبيق Flutter مثبتًا.

|الشاشة|الدليل|
|---|---|
|قبل دمج 36 وبعده على المرشح|[14 عمودًا تاريخيًا](evidence/before.png) · [الجدول الحالي واستقلال الرصيد](evidence/after.png)|
|الشاشة الضيقة|[الجدول](evidence/table-phone.png) · [البطاقات](evidence/cards-phone.png)|
|العمليات|[الرصيد](evidence/balance.png) · [معاينة الإزالة](evidence/preview.png)|
|التفويض|[حقوق السحب](evidence/retirement-permission.png) · [قائمة المراجعة](evidence/review-queue.png)|
|بوابة المسؤول|[حاسوب](evidence/network-manager.png) · [عرض ضيق](evidence/network-manager-narrow.png)|
