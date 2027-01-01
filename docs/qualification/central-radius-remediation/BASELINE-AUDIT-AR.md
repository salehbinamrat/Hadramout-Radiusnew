# تثبيت خط الأساس

المستودع الوحيد [Hadramout-Radiusnew](https://github.com/salehbinamrat/Hadramout-Radiusnew). طابقت قراءة main عند البداية وعند إعادة التحقق `27928ee428f844dd0a8ce6469d4ebca961f0a613`، النسخة 24.0.15. أظهر Git وسم server-approved عند `9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7`، النسخة 24.0.12. لم يظهر فرع مماثل. لم يُفحص خادم إنتاج، ولذلك تظل بصمة التشغيل وآخر ترحيل مطبق عليه غير معلومين.

راجعت آثار [29](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/29) عند 7b7e5b5، ثم [30](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/30) و[31](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/31) و[32](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/32) عند c452211 و[33](https://github.com/salehbinamrat/Hadramout-Radiusnew/pull/33) في الأساس. اعتمدت تاريخ Git المحلي وشجرة الشفرة. لم أعد اعتماد نتائج Actions السابقة. بقي تعريف العداد المركزي واستبعاد المنتظرين وإثبات الاستهلاك ومنع التوسع وعزل الدور أساسًا للتطوير.

كانت [الحالات الأصلية](../owners/acceptance.tsv) 46 نجاحًا و36 غير منفذة بالكامل و21 محجوبة. احتُفظ بها دون تعديل، وأُنشئت جولة مستقلة. يبيّن [الاختبار القبلي](EVIDENCE/baseline.txt) القيم المختلفة قبل الإصلاح. أُخذت قياسات المراحل ونتائج الاختبارات من قواعد مصطنعة خاصة بهذه الجولة.

أُجري الفحص على Node 24.22.3 وpnpm 11.21.0 وNext.js 16.5.3 وPrisma 6.19.3 بمحوّل MariaDB المختبري. راجع [مصفوفة المسارات](API-AUTHORIZATION-MATRIX.tsv) مع [مصفوفة المشروع](../../API-MATRIX-AR.md). يحصي اختبار الصادرات 501 مسارًا و747 فعلًا و165 صفحة. تتبع العمليات الفعلي موثق للحالات التي مرّت عبر المعالجات. المؤشرات الساكنة في بقية الصفوف لا تثبت سلامة كل مسار.

سجل المصادر يميز بين Git والنسخ المحلية وقراءة وصف المشروع وتعذّر الاتصال. تعذرت 48 قراءة عامة، منها RFC Editor وبديله وFlutter. لم يُعتمد البحث النصي السابق بديلًا عن قراءة المرجع. لم تُنقل شفرة أو تضاف مكتبة.
