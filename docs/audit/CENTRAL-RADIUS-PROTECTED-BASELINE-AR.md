# خط الأساس المحمي قبل التطوير

اعتمدنا HRN-LAN-CENTRAL-001 على `main` عند `09f1a45dea22af8cccb36f6edda6bfcccc9d1ffd`، إصدار 24.0.10، بعد دمج #12 و#13 و#14. لا طلبات مفتوحة وقت الفحص. للقراءة فقط راجعنا RadiusPlus عند `ea7faac9343150773a3a56658e0f77fa4cd25d1c`.

## حدود الثقة

| المسار داخل backend | الوظائف والبيانات الواجب تثبيتها |
|---|---|
| freeradius-config، src/app/api/radius، src/server/services/radius | FreeRADIUS وحده يقرر القبول والسياسة ويسجل المحاسبة. لا ينشئ ربط الجهاز حسابات. client يعتمد على مصدر الحزمة ومفتاح العميل. |
| services/radius/access-policy.ts وlogin-policy.ts | assignedNasAllowed وmatchesNasOwner وsubscriberRouterEvidence وradiusTargetsForScope وeffectiveSubscriptionAccess وسياسة الدخول. ملكية الفرع والراوتر والتجوال والتزامن تبقى كما هي. |
| services/radius/verified-disconnect.ts وstale-sessions.ts | measuredSessionEnd وdisconnectSessions وinspectStaleSessions وcleanupStaleSessions. لا يكفي ACK لإغلاق جلسة. |
| services/hotspot.service.ts وpppoe.service.ts وvoucher-* وbilling وpayment | هوية المشترك والكرت والتجميد والتعليق والانتهاء والحصص والرصيد ونسبة البيع. لا كتابة من المعالج. |
| services/radius/freeradius.service.ts | syncNasClients وprepareLanRadius وreloadFreeRadius عبر الواجهات القائمة. لا تعديل للجدار العام ولا تجاوز للمزامنة. |
| services/network/site-enrollment.ts وservices/mikrotik/gateway-radius.ts ومساعدات التثبيت | عزل المواقع والأنفاق والبعيد والأولوية والاحتياطي. تُحظر إعادة استخدام تسجيل بعيد للربط المحلي. |
| prisma/schema.prisma وكل ملفات prisma/migrations | 42 هجرة. router وعلاقاته مع routerConnection وrouterProvision وremoteSite، وhotspotVoucher وvoucherRadiusGrant وpppoeUser وradacct وradiusAttempt وtransaction. لا مخطط أو قيود جديدة. |
| src/server/middleware وcrypto | تفويض routers.manage والنطاق والملكية وإعادة التحقق وخزنة الأسرار. |

تبدأ مسارات services أعلاه من src/server. التغيير المسموح يقتصر على معالج الراوتر، التحقق والعرض وإعداد الربط المحلي واستعمال الواجهات القائمة. تتطلب المسارات المشتركة مراجعة الفروق والاختبارات أيضًا.

## القياس السابق لأي تعديل

نجحت مجموعات `TMPDIR=/dev/shm RADIUSPLUS_LAB_MARIADB=1 node scripts/test-local.mjs` بأعداد 926 و115 و1 و36 و228. اجتازت اختبارات nas-sync عدد 13 وremote-site-helper عدد 16. هذه أعداد مجموعات وقد تتداخل. لا اختبار ميداني ضمنها.

في مختبر محلي منفصل رُحّلت قاعدة مؤقتة على MariaDB 11.8.9 وشُغّل FreeRADIUS بسياسة المشروع ومنافذ حلقة محلية. ولّدت الخدمة كرتًا بحصة 720 بايت. رفضت المصادقة المصدر الثالث والتزامن، واحتسبت 180 رفعًا و360 تنزيلًا من الأول مع تكرار Interim وStop وتحديث متأخر. استلم الثاني 180 متبقية وأنهاها. بقي قيدان مغلقان وعملية بيع واحدة ثم رُفض استخدام الرصيد المستنفد. لا جهاز عميل أو MikroTik فعلي ضمن التجربة.
