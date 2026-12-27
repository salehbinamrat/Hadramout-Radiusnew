# المرحلة 31: إدارة المواقع البعيدة وربط الراوترات عن بُعد (Remote Router Onboarding)

تُضيف هذه المرحلة ميزة **«إضافة موقع بعيد»** المتكاملة داخل لوحة إدارة **Hadramout RadiusPlus** (تحت **الشبكة ← عملاء VPN ← ربط بوابة VPS مستقلة**) بحيث تُدار جميع عمليات خادم Dell والنظام من واجهة الويب مباشرة دون شاشة طرفية، بينما تُنفّذ خطوات AWS والراوتر البعيد عبر أوامر قصيرة منفصلة قابلة للنسخ من الجوال.

## 1. المعمارية وتكاملها مع البنية القائمة
- **امتداد دون تكرار**: أُضيف تبويب ثالث `إضافة موقع بعيد` (`frontend/src/components/network/RemoteSiteWizard.tsx`) داخل `CloudGatewayPanel.tsx` مع الإبقاء الكامل على تبويبَي `بوابة ومواقع بعيدة` و`AWS Lightsail + Dell` دون تعديل سلوكهما.
- **اكتشاف آمن للطوبولوجيا**: لا توجد عناوين إنتاج مُرمّزة داخل الشيفرة؛ يكتشف النظام واجهة WireGuard وعنوان نفق Dell وعنوان بوابة Hub تلقائياً عبر `preflight` أو يقبل إدخالها من المسؤول.
- **قاعدة البيانات (الهجرة #28)**: أُنشئ جدول `remote_sites` (`backend/prisma/migrations/20261226003000_phase31_remote_sites/migration.sql`) بقيود فريدة على `slot` و`tunnelIp` و`nasSourceIp` وربط اختياري بجدول `nas` (`routerId`)، دون تخزين أي مفتاح خاص لـ WireGuard.

## 2. الخدمة المحلية المقيّدة على خادم Dell
- المسار المثبّت: `/usr/local/sbin/hadramout-remote-site` (مصدره `frontend/vps-install/hadramout-remote-site.py`).
- أداة التثبيت لمرة واحدة كـ `root`:
  ```bash
  sudo bash frontend/vps-install/install-remote-site-helper.sh salfanet
  ```
- **ضوابط الأمان**:
  - يستقبل الأوامر بصيغة JSON عبر `stdin` فقط ويرفض أي معاملات سطر أوامر (`sudoers` مقيّد بـ `""`).
  - لا يفتح طرفية عامة، ولا يقرأ أو يصدّر المفاتيح الخاصة، ولا يغيّر المسار الافتراضي `0.0.0.0/0`، ولا يفصل نفق `AWS–Dell` القائم.
  - يفرض قفل تزامن (`fcntl.flock`)، ونسخاً احتياطية تلقائية في `/var/backups/hadramout-remote-site` بصلاحية `0600`، وكتابة ذرية (`mkstemp` + `fsync` + `os.replace`)، وتحققاً بعد التطبيق مع تراجع تلقائي فوري عند الفشل.
  - يدعم عمليات: `preflight`، `preview`، `apply_site`، `remove_site`، `status`، `rollback`.

## 3. وضع الإدارة فقط افتراضياً وحماية RADIUS و RouterOS v6/v7
- عند تسجيل موقع جديد، يكون الوضع الافتراضي **`management_only`** (`authMode: 'local'` في جدول الراوترات، مع توليد سر RADIUS فريد وتشفير كلمة مرور API بـ `AES-256-GCM`).
- لا تُفتح منافذ `1812/1813/UDP` ولا يُعاد تحميل FreeRADIUS ولا تُعرض أوامر `/radius/add` إلا عبر إجراء **«تفعيل RADIUS لهذا الموقع»** المستقل والمفوّض صراحة.
- لا تُعدّل الأوامر المولّدة أبداً إعدادات `HotSpot` أو `PPPoE` أو `Starlink` أو `NAT` أو ملفات المشتركين أو الراوتر الرئيسي `MAIN`.
- **توافق RouterOS v6**: يولّد المعالج قالب وسيط Linux ومساراً وحيداً نحو Dell مع الحفاظ على عنوان مصدر NAS دون الحاجة لترقية الراوتر.
- **عزل المواقع على AWS**: قواعد التمرير تسمح بحركة `الموقع ↔ Dell` فقط وتمنع العبور بين المواقع أو تطبيق NAT يخفي عنوان NAS.

## 4. نتائج الاختبار المعزول وحدود الاختبار الميداني
- **الاختبارات المعزولة التي اجتازت بالكامل**:
  - `scripts/remote-site-helper.test.py` (9 اختبارات: بقاء نفق AWS–Dell، ربط نظير جديد، كشف تعارض المسارات، رفض التفويض الناقص والإدخالات غير الصالحة والمفاتيح المعطوبة، قفل التزامن `LOCK_BUSY`، ثبات `0600`، التراجع التلقائي واليدوي، كشف الانقطاع والمصافحة القديمة، حصر قواعد UFW لـ RADIUS، والإزالة الآمنة للموقع المحدد فقط مع منع حذف Hub).
  - بوابة المرحلة 31 (`scripts/phase31-remote-onboarding-gate.sh`) وكامل بوابات المراحل 21–31 واختبارات الانحدار السابقة (`tunnel-helper.test.py`، `nas-sync.test.py`).
- **حدود الاختبار الميداني (Field-Test Limitations)**:
  - أُجريت الاختبارات في بيئة معزولة باستخدام مفاتيح وعناوين اختبارية (`10.250.99.x` / `198.51.100.10`) دون الاتصال بمثيل AWS أو خادم Dell أو راوترات MikroTik الحية.
  - يلزم التحقق الميداني بعد موافقة صالح على: صلاحية `root` لملفات `/etc/wireguard/hrwg.conf` على Debian، وتنفيذ أوامر `iptables` على AWS، ومصافحة WireGuard الفعلية، واختبار `radtest` / `CoA` بحساب تجريبي على راوتر بعيد.

## 5. المراجعة وفق المرجعيات المعتمدة (Standards Alignment)
تمت مراجعة وتحديث جميع مكونات المرحلة 31 وفق المرجعيات الرسمية التالية:
1. **دليل MikroTik RouterOS v7 الرسمي لـ WireGuard وFirewall**: استبدال `place-before=0` بصيغة RouterOS الآمنة `place-before=([find chain=input]->0)` مع فحص وجود قواعد بالسلسلة، وإضافة أمر استخراج المفتاح العام `:put [/interface/wireguard/get [find name=...] public-key]`، وملاحظة `mtu=1412` لخطوط PPPoE (1492).
2. **حماية BlastRADIUS (`CVE-2024-3596`) وRFC 5176 CoA**: إضافة `require-message-auth=yes` في أوامر `/radius/add` لراوترات RouterOS 7.15+، وإضافة قاعدة جدار حماية صريحة في سلسلة `input` لقبول `CoA/Disconnect` على `3799/UDP` من خادم Dell فقط داخل النفق.
3. **دليل WireGuard (`wg(8)` و`wg-quick(8)`)**: كشف `SaveConfig = true` و`Table = off` في `preflight`، ومنع تكرار `AllowedIPs` عبر أي نظير آخر على الواجهة نفسها.
4. **عزل Hub-and-Spoke على AWS**: إضافة التحقق من `net.ipv4.ip_forward=1`، وقاعدة `conntrack ESTABLISHED,RELATED` ثنائية الاتجاه، وقاعدة حظر صريحة `iptables -A FORWARD -i hrwg -o hrwg -j DROP` لضمان منع العبور بين المواقع حتى لو كانت السياسة الافتراضية `ACCEPT`.
5. **تقوية `sudoers(5)`**: إضافة `Defaults!/usr/local/sbin/hadramout-remote-site env_reset, secure_path="/usr/sbin:/usr/bin:/sbin:/bin"` مع منع أي معاملات سطر أوامر (`""`).

## 6. تغطية جميع إصدارات MikroTik RouterOS
تصف القائمة ملفات الربط التاريخية. راجع [توافق الإصدارات المختلفة والتحقق من قدرات الجهاز](qualification/round-5-routeros-ar.md) لاختيار وضع الربط الحالي بما فيه الوسيط لأي إصدار.
- **RouterOS v7.15+**: نفق WireGuard مباشر + حماية BlastRADIUS (`require-message-auth=yes`) + قواعد جدار حماية v7 الرسمية للـ API وCoA.
- **RouterOS v7.0–7.14**: نفق WireGuard مباشر بصيغة v7 بدون معامل `require-message-auth` لتفادي خطأ الصياغة في الإصدارات الأقدم من 7.15.
- **RouterOS v6.x (نفق L2TP/IPsec مباشر إلى AWS)**: ربط مشفّر مباشر عبر `/interface l2tp-client add ... use-ipsec=yes add-default-route=no` دون الحاجة لجهاز Linux وسيط، مع عزل قواعد `iptables FORWARD` على AWS بين `ppp+` وواجهة Dell دون NAT.
- **RouterOS v6.x (عبر وسيط Linux WireGuard)**: ربط راوتر v6 عبر وسيط Linux محلي مع الحفاظ على عنوان مصدر NAS وقواعد API/CoA بصيغة v6 الرسمية.
