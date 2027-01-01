import 'package:flutter/material.dart';
import '../../core/api/api_client.dart';

/// Mobile editor for fixed site lists. Future grants need an explicit
/// confirmation on the full editor and are never flattened to a snapshot.
class OwnerAccess extends StatefulWidget {
  const OwnerAccess({super.key});
  @override
  State<OwnerAccess> createState() => _OwnerAccessState();
}

class _OwnerAccessState extends State<OwnerAccess> {
  static const path = '/api/admin/owners';
  final api = ApiClient.instance;
  final name = TextEditingController(), username = TextEditingController();
  final phone = TextEditingController(), password = TextEditingController();
  final grants = <String, Set<String>>{};
  String org = '', user = '', status = '';
  Map? directory, member;
  bool busy = false, web = false, app = false, active = true, advanced = false;
  static const labels = {
    'presence': 'المتصلون والجلسات',
    'routers': 'الراوترات',
    'finance.receipts': 'المقبوضات الخارجية',
    'reports.csv': 'تصدير المقبوضات',
    'subscribers.count': 'أعداد المشتركين',
    'subscribers.list': 'أسماء المشتركين وحالاتهم',
    'subscribers.phone': 'الهواتف',
    'vouchers.count': 'إحصائيات الكروت',
    'vouchers.issue': 'إصدار الكروت',
    'vouchers.owner': 'كل وجهات المالك المصرح بها',
    'vouchers.multi': 'إصدار مشترك',
    'vouchers.independent': 'دفعات مستقلة',
    'vouchers.view': 'قائمة الكروت المقنّعة',
    'vouchers.freeze': 'تجميد الكرت',
    'vouchers.pause': 'إيقاف الكرت',
    'vouchers.resume': 'استئناف الكرت',
    'vouchers.disconnect': 'طلب فصل جلسات الكرت',
    'vouchers.balance.view': 'عرض رصيد الكرت',
    'vouchers.delete.bulk': 'حذف مجموعة مؤهلة',
    'vouchers.retire.bulk': 'إزالة مجموعة مع الحفظ',
    'vouchers.delete.batch': 'حذف المؤهل في دفعة',
    'vouchers.retire.batch': 'سحب دفعة مع الحفظ',
    'vouchers.retire.expired': 'سحب المنتهية مع الحفظ',
    'vouchers.removal.history': 'مراجعة سجل الإزالة',
    'vouchers.retire': 'إزالة كرت مع حفظ السجل',
    'vouchers.delete': 'حذف كرت غير مستخدم وغير مطبوع',
    'vouchers.archive': 'أرشفة كرت منتهي',
    'vouchers.batch_history': 'سجل دفعات الكروت',
    'plans.view': 'عرض الباقات',
    'plans.create': 'إنشاء باقة',
    'plans.edit': 'إصدار جديد',
    'plans.clone': 'نسخ باقة',
    'plans.publish': 'النشر',
    'plans.unpublish': 'إيقاف البيع',
    'plans.archive': 'أرشفة',
    'plans.delete': 'حذف مسودة',
    'plans.assign_routers': 'تعيين الراوترات',
    'plans.assign_networks': 'تعيين الشبكات',
    'plans.assign_all_owned': 'كل شبكات المالك',
    'plans.manage_pricing': 'التسعير',
    'plans.view_cost': 'عرض التكلفة',
    'plans.view_profit': 'عرض الربح',
    'plans.manage_commission': 'العمولات',
    'plans.manage_agents': 'الموزعون',
    'plans.manage_channels': 'قنوات التوزيع',
    'plans.manage_limits': 'شروط الخدمة',
    'plans.manage_templates': 'قوالب الباقة',
    'plans.manage_schedules': 'جدولة العرض',
    'plans.view_statistics': 'إحصاءات الباقة',
    'plans.export': 'تصدير الباقة',
    'plans.view_history': 'تاريخ الإصدارات',
    'plans.request_approval': 'طلب الموافقة',
    'templates.view': 'عرض القوالب',
    'templates.create': 'إنشاء قالب',
    'templates.edit': 'تحرير قالب',
    'templates.clone': 'نسخ قالب',
    'templates.delete': 'حذف قالب',
    'templates.assign': 'تعيين القالب',
    'templates.preview_pdf': 'معاينة PDF',
    'templates.import': 'استيراد القالب',
    'templates.export': 'تصدير القالب',
    'templates.manage_layout': 'توزيع الورقة',
    'vouchers.print': 'الطباعة',
    'vouchers.reprint': 'إعادة الطباعة',
    'vouchers.qr': 'رمز QR',
    'vouchers.codes': 'الأرقام المطبوعة',
    'notifications.receive': 'استلام تنبيهات الربط والمحاسبة',
    'notifications.view': 'فتح تفاصيل التنبيه',
    'antennas.view': 'جرد الانتينات',
    'antennas.create': 'إضافة هوائي معتمد إلى جرد الشبكة',
    'antennas.testConnection': 'طلب فحص قراءة للهوائي المعتمد',
    'antennas.monitor': 'قراءات الهوائي الموثقة',
    'antennas.update': 'تسمية الهوائي محليًا',
    'antennas.remove': 'إيقاف مراقبة الانتينا وأرشفتها',
    'starlink.view': 'جرد أطباق ستارلينك',
    'starlink.testConnection': 'فحص الصحن المرتبط للقراءة فقط',
    'starlink.monitor': 'قراءات الصحن الموثقة',
    'starlink.create': 'تسجيل صحن محلي دون اتصال تجاري',
    'starlink.update': 'تسمية الصحن محليًا',
    'starlink.remove': 'فك الربط المحلي لصحن مستقل',
  };

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    for (final c in [name, username, phone, password]) {
      c.dispose();
    }
    super.dispose();
  }

  void select(String value) {
    for (final c in [name, username, phone, password]) {
      c.clear();
    }
    user = value;
    member = null;
    for (final m in directory?['members'] ?? []) {
      if (m['organizationId'] == org && m['userId'] == user) member = m;
    }
    grants.clear();
    advanced = false;
    for (final g in member?['grants'] ?? []) {
      if (g['batches'] != null ||
          g['all'] == true ||
          g['networks'].isNotEmpty ||
          !labels.containsKey(g['operation']))
        advanced = true;
      grants[g['operation']] = Set<String>.from(g['routers']);
    }
    web = member?['web'] == true;
    app = member?['app'] == true;
    active = member?['active'] != false;
    status = '';
  }

  Future<void> load({String message = ''}) async {
    if (busy) return;
    setState(() {
      busy = true;
      directory = null;
    });
    try {
      final response = await api.get(path);
      if (!mounted) return;
      setState(() {
        directory = response;
        org = '';
        select('');
        status = message;
      });
    } catch (_) {
      if (mounted)
        setState(() {
          status = 'تعذّر التحقق من صلاحية الإدارة العامة أو توفر الخدمة.';
        });
    } finally {
      if (mounted)
        setState(() {
          busy = false;
        });
    }
  }

  List get routers {
    final networks = {
      for (final n in directory?['networks'] ?? [])
        if (n['organizationId'] == org) n['id']: n['name'],
    };
    return [
      for (final r in directory?['routers'] ?? [])
        if (networks.containsKey(r['membership']?['networkId']))
          {
            'id': r['id'],
            'name': "${networks[r['membership']['networkId']]} · ${r['name']}",
          },
    ];
  }

  Future<void> preview() async {
    if (busy || advanced || org.isEmpty) return;
    if (user.isEmpty &&
        (name.text.trim().isEmpty ||
            username.text.trim().isEmpty ||
            password.text.length < 12 ||
            phone.text.trim().isEmpty)) {
      setState(() {
        status = 'أدخل بيانات الحساب وكلمة مرور من 12 حرفًا على الأقل.';
      });
      return;
    }
    setState(() {
      busy = true;
      status = '';
    });
    final fields = {
      'organizationId': org,
      if (user.isNotEmpty) 'userId': user,
      if (member != null) 'version': member!['version'],
      'futureConfirmed': false,
      'policy': {
        'active': active,
        'web': web,
        'app': app,
        'startsAt':
            member?['startsAt'] ?? DateTime.now().toUtc().toIso8601String(),
        'endsAt': member?['endsAt'],
        'grants': [
          for (final g in grants.entries)
            if (g.value.isNotEmpty)
              {
                'operation': g.key,
                'all': false,
                'networks': [],
                'routers': g.value.toList(),
              },
        ],
      },
    };
    bool saved = false;
    try {
      final view = await api.post(path, data: {...fields, 'action': 'preview'});
      if (!mounted) return;
      final ok = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('معاينة ما سيراه المسؤول'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(view['organization']),
                Text(view['live'] == true ? 'تفويض سارٍ' : 'لا وصول حاليًا'),
                for (final g in (view['rights'] as Map).entries)
                  Text(
                    "${labels[g.key]} · ${routers.where((r) => g.value.contains(r['id'])).map((r) => r['name']).join('، ')}",
                  ),
                Text(
                  "الممنوع · ${(view['denied'] as List).map((k) => labels[k] ?? k).join('، ')}",
                ),
                if (member != null)
                  const Text('سيُنهي الحفظ جلسات هذه العضوية.'),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('رجوع'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('حفظ التفويض'),
            ),
          ],
        ),
      );
      if (ok != true || !mounted) return;
      await api.post(
        path,
        data: {
          ...fields,
          'action': 'save',
          if (user.isEmpty)
            'person': {
              'name': name.text.trim(),
              'username': username.text.trim(),
              'phone': phone.text.trim(),
              'password': password.text,
            },
        },
      );
      saved = true;
    } catch (_) {
      if (mounted)
        setState(() {
          status = 'تعذر تأكيد الحفظ. حدّث القائمة وراجع النطاق.';
        });
    } finally {
      if (mounted)
        setState(() {
          busy = false;
        });
    }
    if (saved && mounted) await load(message: 'حُفظ التفويض.');
  }

  @override
  Widget build(BuildContext context) {
    final sites = routers;
    return Scaffold(
      appBar: AppBar(
        title: const Text('ملاك الشبكات والمسؤولون'),
        actions: [
          IconButton(
            onPressed: busy ? null : () => load(),
            icon: const Icon(Icons.refresh),
            tooltip: 'تحديث',
          ),
        ],
      ),
      body: AbsorbPointer(
        absorbing: busy,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (busy) const LinearProgressIndicator(),
            if (status.isNotEmpty) Text(status),
            if (directory != null)
              DropdownButtonFormField<String>(
                isExpanded: true,
                hint: const Text('اختر الجهة النشطة'),
                items: [
                  for (final o in directory!['organizations'])
                    if (o['active'] == true)
                      DropdownMenuItem<String>(
                        value: o['id'],
                        child: Text(
                          "${o['name']} · ${o['id'].substring(0, 6)}",
                        ),
                      ),
                ],
                onChanged: (v) => setState(() {
                  org = v!;
                  select('');
                }),
              ),
            if (org.isNotEmpty && directory != null) ...[
              DropdownButtonFormField<String>(
                key: ValueKey(org),
                initialValue: user,
                isExpanded: true,
                items: [
                  const DropdownMenuItem(value: '', child: Text('مسؤول جديد')),
                  for (final u in directory!['people'])
                    DropdownMenuItem<String>(
                      value: u['id'],
                      child: Text("${u['name']} · ${u['username']}"),
                    ),
                ],
                onChanged: (v) => setState(() {
                  select(v!);
                }),
              ),
              if (advanced)
                const Text(
                  'تتضمن العضوية نطاقًا متجددًا أو صلاحيات إضافية. إدارة هذه العضوية متاحة من لوحة الويب.',
                )
              else ...[
                if (user.isEmpty) ...[
                  TextField(
                    controller: name,
                    decoration: const InputDecoration(
                      labelText: 'الاسم الكامل',
                    ),
                  ),
                  TextField(
                    controller: username,
                    decoration: const InputDecoration(
                      labelText: 'اسم المستخدم',
                    ),
                  ),
                  TextField(
                    controller: phone,
                    decoration: const InputDecoration(labelText: 'رقم الهاتف'),
                  ),
                  TextField(
                    controller: password,
                    obscureText: true,
                    enableSuggestions: false,
                    autocorrect: false,
                    decoration: const InputDecoration(labelText: 'كلمة المرور'),
                  ),
                ],
                SwitchListTile(
                  title: const Text('عضوية نشطة'),
                  value: active,
                  onChanged: (v) => setState(() {
                    active = v;
                  }),
                ),
                SwitchListTile(
                  title: const Text('التطبيق'),
                  value: app,
                  onChanged: (v) => setState(() {
                    app = v;
                  }),
                ),
                SwitchListTile(
                  title: const Text('المتصفح'),
                  value: web,
                  onChanged: (v) => setState(() {
                    web = v;
                  }),
                ),
                const Text(
                  'حدّد الراوترات الحالية لكل صلاحية. لا يشمل التفويض أي راوتر يُضاف لاحقًا.',
                ),
                for (final op in directory!['operations'])
                  if (labels.containsKey(op))
                    ExpansionTile(
                      title: Text(labels[op]!),
                      trailing: Text('${grants[op]?.length ?? 0}'),
                      children: [
                        for (final r in sites)
                          CheckboxListTile(
                            title: Text(r['name']),
                            value: grants[op]?.contains(r['id']) ?? false,
                            onChanged: (selected) => setState(() {
                              final list = grants.putIfAbsent(
                                op,
                                () => <String>{},
                              );
                              if (selected == true) {
                                list.add(r['id']);
                              } else {
                                list.remove(r['id']);
                              }
                            }),
                          ),
                      ],
                    ),
                FilledButton(
                  onPressed: preview,
                  child: const Text('معاينة ما سيراه المسؤول'),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}
