import 'dart:async';
import 'package:flutter/material.dart';

import '../../core/api/api_client.dart';
import 'starlink_portal_webview_screen.dart';

typedef _Row = Map<String, dynamic>;
const _path = StarlinkPortal.path;
const _status = {
  'PAID': 'فاتورة مدفوعة',
  'NO_DUE': 'لا مستحق حاليًا',
  'CREDIT': 'رصيد دائن',
  'TODAY': 'مستحق اليوم',
  'OVERDUE': 'متأخر',
  'SOON': 'قريب الاستحقاق',
  'DUE': 'مستحق لاحقًا',
  'UNKNOWN': 'غير معروف',
};
const _sessions = {
  'UNBOUND': 'غير مربوط',
  'SIGNED_OUT': 'يحتاج تسجيل دخول',
  'CONFIRMED': 'تم تأكيد الحساب يدويًا',
  'EXPIRED': 'انتهت الجلسة',
  'VERIFY': 'يحتاج تحققًا',
  'MISMATCH': 'حساب مختلف، امسح الجلسة وسجّل الدخول للحساب الصحيح',
};

class StarlinkProfilesScreen extends StatefulWidget {
  const StarlinkProfilesScreen({super.key});
  @override
  State<StarlinkProfilesScreen> createState() => _Profiles();
}

class _Profiles extends State<StarlinkProfilesScreen> {
  final api = ApiClient.instance;
  final selected = <String>{};
  List<_Row> rows = [];
  List grants = [];
  List<_Row> jobs = [], history = [], drafts = [], assignments = [];
  bool dishAccess = false;
  Map<String, int> forecast = {};
  String section = 'الرئيسية';
  String syncFilter = 'الكل', sessionFilter = 'الكل', dishFilter = 'الكل';
  Map<String, int> sums = {};
  int review = 0;
  bool busy = false;
  String query = '', filter = 'ALL', notice = '';
  double? progress;
  Timer? search;
  int sequence = 0;
  bool can(String key) => grants.contains(key);
  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    search?.cancel();
    super.dispose();
  }

  Future<void> load() async {
    final request = ++sequence;
    try {
      final key = await StarlinkPortal.installation();
      final response = await api.get(
        _path,
        query: {'q': query},
        headers: {'X-Starlink-Installation': key},
      );
      if (!mounted || request != sequence) return;
      setState(() {
        rows = (response['profiles'] as List).cast<_Row>();
        grants = response['grants'] as List;
        jobs = (response['jobs'] as List? ?? []).cast<_Row>();
        assignments = (response['assignments'] as List? ?? []).cast<_Row>();
        dishAccess = response['dishAccess'] == true;
        history = (response['history'] as List? ?? []).cast<_Row>();
        final totals = response['confirmed'] as Map?;
        drafts = (totals?['drafts'] as List? ?? []).cast<_Row>();
        forecast = (totals?['forecast'] as Map?)?.cast<String, int>() ?? {};
        sums = (totals?['minorUnits'] as Map?)?.cast<String, int>() ?? {};
        review = totals?['review'] as int? ?? 0;
      });
    } catch (_) {
      if (mounted && request == sequence)
        setState(() {
          rows = [];
          grants = [];
          sums = {};
          forecast = {};
          drafts = [];
          jobs = [];
          history = [];
          assignments = [];
          dishAccess = false;
          review = 0;
          notice = 'تعذر تحميل الحسابات. تحقق من الصلاحيات والاتصال.';
        });
    }
  }

  Future<void> run(Future<void> Function() work) async {
    if (busy) return;
    setState(() {
      busy = true;
      notice = '';
    });
    try {
      await work();
    } on ApiException catch (e) {
      notice = e.statusCode == 409
          ? 'تعذر التحقق من رقم ACC أو تغيرت البيانات. راجع الحساب قبل المزامنة.'
          : e.message;
    } catch (_) {
      notice =
          'تعذر التحقق من عزل الحساب على هذا الجهاز. لم تُفتح جلسة مشتركة.';
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
          progress = null;
        });
        await load();
      }
    }
  }

  Future<bool> ask(String message) async {
    if (!mounted) return false;
    return await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
            content: Text(message),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(c, false),
                child: const Text('إلغاء'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(c, true),
                child: const Text('تأكيد'),
              ),
            ],
          ),
        ) ??
        false;
  }

  Future<Map<String, String>?> fields(
    String title,
    Map<String, String> labels, [
    _Row? initial,
  ]) async {
    if (!mounted) return null;
    final inputs = {
      for (final k in labels.keys)
        k: TextEditingController(text: initial?[k]?.toString() ?? ''),
    };
    final result = await showDialog<Map<String, String>>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final entry in labels.entries)
                TextField(
                  controller: inputs[entry.key],
                  decoration: InputDecoration(
                    labelText: entry.value,
                    suffixIcon: entry.key == 'phone'
                        ? IconButton(
                            icon: const Icon(Icons.contacts_outlined),
                            onPressed: () async {
                              try {
                                final phone = await StarlinkPortal.pickPhone();
                                if (c.mounted && phone != null)
                                  inputs['phone']!.text = phone;
                              } catch (_) {
                                if (c.mounted)
                                  ScaffoldMessenger.of(c).showSnackBar(
                                    const SnackBar(
                                      content: Text('تعذر فتح جهات الاتصال'),
                                    ),
                                  );
                              }
                            },
                          )
                        : null,
                  ),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(c, {
              for (final e in inputs.entries) e.key: e.value.text.trim(),
            }),
            child: const Text('تأكيد'),
          ),
        ],
      ),
    );
    return result;
  }

  Future<dynamic> change(_Row row, String action, [_Row? data]) => api.patch(
    '$_path/${row['id']}',
    data: {'action': action, 'version': row['version'], ...?data},
  );
  Future<void> visit(_Row row) async {
    final key = await StarlinkPortal.visit(row);
    if (key == null) {
      if (row['group'] == null) {
        notice = 'لإتمام الربط اختر «تأكيد رقم الحساب» من قائمة الحساب الرسمي بعد تسجيل الدخول.';
      }
      return;
    }
    final value = await fields('أكّد رقم الحساب من صفحة ستارلينك', {
      'number': 'ACC-…',
    });
    if (value == null) return;
    if (row['group'] == null) {
      if (!can('edit')) {
        notice = 'اعتماد الربط يحتاج صلاحية تعديل الحساب.';
        return;
      }
      final result = await change(row, 'link', {...value, 'confirmed': true});
      if (result['join'] == true) {
        if (await ask(
          'الحساب موجود. هل تريد ربط جهاز آخر به ومشاركة جلسته على هذا التثبيت؟',
        )) {
          await StarlinkPortal.visit(row, clear: true);
          await change(row, 'link', {
            ...value,
            'confirmed': true,
            'join': true,
          });
          notice = 'تم الربط، افتح الجهاز لتأكيد الحساب في جلسته المعتمدة.';
        }
        return;
      }
    }
    await api.patch(
      '$_path/${row['id']}',
      data: {
        'action': 'confirm',
        'profile': key,
        'installation': await StarlinkPortal.installation(),
        ...value,
      },
    );
    notice = 'تم تأكيد رقم الحساب يدويًا.';
  }

  Future<void> edit([_Row? row]) async {
    final data = await fields(row == null ? 'إضافة جهاز' : 'تعديل الجهاز', {
      'name': 'اسم الجهاز',
      'phone': 'الهاتف (اختياري)',
      'region': 'المنطقة',
      'notes': 'ملاحظات',
      if (row != null) ...{
        'kit': 'KIT',
        'serviceLine': 'رقم الخدمة',
        'subscription': 'رقم الاشتراك',
      },
    }, row);
    if (data == null) return;
    if (row == null) {
      final result = await api.post(_path, data: data);
      if (can('open')) await visit(result['profile'] as _Row);
    } else {
      await change(row, 'update', data);
    }
  }

  Future<void> runJobs(List<_Row> tasks) async {
    int errors = 0, done = 0;
    for (final task in tasks) {
      if (!mounted) return;
      setState(() => progress = done / tasks.length);
      try {
        await change({
          'id': task['profileId'], 'version': task['version'],
        }, 'sync_enterprise', {'task': task['id']});
      } on ApiException catch (e) {
        if (e.statusCode != 409) {
          notice = 'تعذر الاتصال أو الإذن. راجع الدفعة ثم استأنف المتبقي.';
          return;
        }
        errors++;
      }
      done++;
    }
    notice = 'نجح ${done - errors} · تعثر $errors. راجع أسباب التعثر في الحسابات.';
  }

  Future<void> sync(List<_Row> list) async {
    final targets = <String, _Row>{};
    for (final row in list) {
      if (row['enterprise'] == true && row['group'] != null) {
        targets[row['group'] as String] = {
          'id': row['id'], 'version': row['version'],
        };
      }
    }
    if (targets.isEmpty || targets.length > 100) {
      notice = 'اختر من حساب مؤسسي مفوّض واحد إلى 100 حساب. لا توجد قراءة سكنية آلية.';
      return;
    }
    final all = list.map((r) => r['group'] ?? r['id']).toSet().length;
    if (!await ask('قراءة ${targets.length} حساب مؤسسي؟ سيُستثنى ${all - targets.length} دون تفويض آلي.')) return;
    final result = await api.post(_path, data: {
      'action': 'queue', 'targets': targets.values.toList(),
    });
    await runJobs((result['jobs'] as List).cast<_Row>());
  }

  Future<void> manual(_Row row) async {
    final data = await fields('تأكيد فاتورة ${row['name']}', {
      'number': 'رقم ACC المطابق',
      'amount': 'المستحق',
      'currency': 'رمز العملة',
      'due': 'YYYY-MM-DD',
      'reference': 'مرجع الفاتورة (وحّده للأجهزة المشتركة فيها)',
    });
    if (data == null) return;
    final amount = double.tryParse(data['amount']!);
    if (amount == null || !amount.isFinite || amount < 0) {
      notice = 'راجع المبلغ';
      return;
    }
    await change(row, 'billing', {
      'number': data['number'],
      'confirmed': true,
      'invoice': {
        'amount': amount,
        'currency': data['currency']!.toUpperCase(),
        'due': data['due'] == '' ? null : data['due'],
        'reference': data['reference'],
      },
    });
  }

  Future<void> action(_Row row, String key) async {
    switch (key) {
      case 'edit':
        await edit(row);
      case 'details':
        final invoices = (row['invoices'] as List? ?? []).map(
          (i) =>
              "${i['reference'] ?? ''} ${i['amount']} ${i['currency']} ${i['due'] ?? ''}",
        );
        await ask(
          [
            row['name'],
            row['notes'],
            row['kit'],
            row['serviceLine'],
            row['subscription'],
            row['terminalId'],
            row['servicePlan'],
            'الفواتير',
            ...invoices,
            if (invoices.isEmpty) 'لا توجد فواتير مؤكدة',
          ].whereType<String>().join('\n'),
        );
      case 'dish':
        final directory = await api.get('/api/network/starlink', query: {'page': '1'});
        if (!mounted) return;
        final dishes = (directory['terminals'] as List).cast<_Row>().where((d) => d['linked'] == true);
        if (dishes.isEmpty) {
          notice = 'لا يوجد صحن مرتبط بمسار في الصفحة الأولى.';
          return;
        }
        final selectedDish = await showDialog<_Row>(
          context: context,
          builder: (c) => SimpleDialog(
            title: const Text('اختر الصحن من الجرد'),
            children: [
              for (final d in dishes)
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(c, d),
                  child: Text("${d['name']} · ${d['site']}"),
                ),
            ],
          ),
        );
        if (selectedDish != null && await ask('إسناد الصحن للملف؟ الإسناد لا يثبت هوية UT.')) {
          await change(row, 'dish', {'terminalId': selectedDish['id'], 'updatedAt': selectedDish['updatedAt']});
        }
      case 'manual':
        await manual(row);
      case 'revoke':
        if (await ask('إزالة التفويض المحلي لكل أجهزة الحساب؟')) {
          await change(row, 'revoke');
        }
      case 'archive':
      case 'restore':
        await change(row, key);
      case 'delete':
        if (await ask('حذف السجل المحلي فقط؟ لا يُلغى اشتراك ستارلينك.'))
          await api.delete(
            '$_path/${row['id']}',
            headers: {'If-Match': row['version'] as String},
          );
      case 'clear':
      case 'login':
        if (await ask(
          'مسح جلسة هذا الحساب فقط على هذا الجهاز؟ يشمل ذلك الأجهزة التابعة للحساب نفسه.',
        )) {
          await StarlinkPortal.visit(row, clear: true);
          if (key == 'login') await visit(row);
        }
      case 'unlink':
        if (await ask('فصل الفاتورة والحساب الحالي لبدء ربط جديد؟'))
          await change(row, 'unlink');
    }
  }

  @override
  Widget build(BuildContext context) {
    final active = rows.where((r) => r['archived'] != true).toList();
    bool eligible(_Row row) => row['enterprise'] == true && row['group'] != null;
    final failed = active.where((r) => r['syncFailed'] == true && r['enterprise'] == true).toList();
    final stale = active.where((r) => r['needsUpdate'] == true).toList();
    final choices = {
      'ALL': 'الكل',
      ..._status,
      'LOGIN': 'يحتاج تسجيل دخول',
      'STALE': 'يحتاج تحديث',
      'ARCHIVE': 'الأرشيف',
    };
    bool match(_Row r, String f) => r['archived'] == true
        ? f == 'ARCHIVE'
        : f == 'ALL' ||
              r['billingStatus'] == f ||
              f == 'LOGIN' &&
                  [
                    'EXPIRED',
                    'SIGNED_OUT',
                    'MISMATCH',
                  ].contains(r['sessionState']) ||
              f == 'STALE' && r['needsUpdate'] == true;
    final accounts = <String>{}, services = <String>{};
    for (final r in active) {
      final group = r['group'] as String?;
      if (group == null) continue;
      accounts.add(group);
      if (r['subscription'] != null)
        services.add("$group|${r['subscription']}");
    }
    final shown = rows.where((r) =>
      match(r, filter) &&
      (syncFilter == 'الكل' || (syncFilter == 'متعثر' ? r['syncFailed'] == true : r['enterprise'] == true)) &&
      (sessionFilter == 'الكل' || _sessions[r['sessionState']] == sessionFilter) &&
      (dishFilter == 'الكل' || (dishFilter == 'مرتبط بالجرد') == (r['terminalId'] != null))
    ).toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('حسابات ستارلينك'),
        actions: [
          IconButton(
            onPressed: busy ? null : load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      floatingActionButton: can('create')
          ? FloatingActionButton(
              onPressed: busy ? null : () => run(() => edit()),
              child: const Icon(Icons.add),
            )
          : null,
      body: RefreshIndicator(
        onRefresh: load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 96),
          children: [
            TextField(
              decoration: const InputDecoration(
                hintText: 'اسم، هاتف، منطقة، ACC، KIT أو اشتراك',
                prefixIcon: Icon(Icons.search),
              ),
              onChanged: (s) {
                query = s;
                search?.cancel();
                search = Timer(const Duration(milliseconds: 350), load);
              },
            ),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                '${active.length} جهاز · ${accounts.length} حساب · ${services.length} اشتراك',
              ),
            ),
            const Text('القراءة السكنية غير متاحة. ربط الحساب يدويًا لا يثبت الرصيد. القراءة المؤسسية قيد الاختبار.'),
            Wrap(spacing: 6, children: [
              for (final key in ['الرئيسية', 'الحسابات', 'الأجهزة', 'الفواتير', 'التنبيهات', 'الصلاحيات'])
                ChoiceChip(label: Text(key), selected: section == key,
                  onSelected: (_) => setState(() => section = key)),
            ]),
            if (section == 'الحسابات')
              for (final group in accounts)
                ExpansionTile(
                  title: Text(active.firstWhere((r) => r['group'] == group)['accountNumber'] ?? 'حساب'),
                  children: [
                    for (final r in active.where((r) => r['group'] == group))
                      ListTile(title: Text(r['name']), subtitle: Text(r['serviceLine'] ?? 'دون خط مسجل')),
                  ],
                ),
            if (section == 'الفواتير') ...[
              const Text('أحدث 100 مستند تاريخي. لا تُضاف إلى الرصيد.'),
              for (final b in history)
                ListTile(
                  title: Text(b['review'] == true ? 'يحتاج مراجعة' : b['reference']),
                  subtitle: Text([b['origin'], b['current']?['status'], b['current']?['amount'], b['current']?['currency']].where((v) => v != null).join(' · ')),
                ),
            ],
            if (section == 'التنبيهات') ...[
              const Text('مسودات داخلية. الجدولة والإرسال الخارجي معطّلان.'),
              for (final d in drafts)
                Text("${d['reference']} · ${d['amount']} ${d['currency']}"),
              for (final r in failed) Text("${r['name']} · ${r['failure']}"),
            ],
            if (section == 'الصلاحيات') ...[
              Text('صلاحيات النظام فقط · ${grants.join(' · ')}'),
              for (final a in assignments)
                TextButton(
                  onPressed: busy ? null : () => run(() async {
                    if (a['incoming'] != true && !await ask('إلغاء التكليف فورًا؟')) return;
                    final data = await api.post(_path, data: {
                      'action': a['incoming'] == true ? 'assigned' : 'withdraw',
                      'assignment': a['id'],
                    });
                    final invoice = data['invoice'];
                    if (invoice is Map) {
                      await ask([invoice['reference'], invoice['amount'], invoice['currency'], invoice['due']].join(' · '));
                    }
                  }),
                  child: Text("${a['incoming'] == true ? 'عرض الفاتورة' : 'إلغاء التكليف'} · ${a['expiresAt']}"),
                ),
            ],
            if (section == 'الرئيسية')
              for (final item in forecast.entries)
                Text('توقع 30 يومًا · ${(item.value / 100).toStringAsFixed(2)} ${item.key}'),
            Wrap(spacing: 12, children: [
              DropdownButton<String>(
                value: syncFilter,
                items: [for (final f in ['الكل', 'متعثر', 'مؤسسي']) DropdownMenuItem(value: f, child: Text('المزامنة · $f'))],
                onChanged: (v) => setState(() => syncFilter = v!),
              ),
              DropdownButton<String>(
                value: sessionFilter,
                items: [for (final f in ['الكل', 'انتهت الجلسة', 'يحتاج تحققًا']) DropdownMenuItem(value: f, child: Text('الجلسة · $f'))],
                onChanged: (v) => setState(() => sessionFilter = v!),
              ),
              DropdownButton<String>(
                value: dishFilter,
                items: [for (final f in ['الكل', 'مرتبط بالجرد', 'دون صحن']) DropdownMenuItem(value: f, child: Text('الجرد · $f'))],
                onChanged: (v) => setState(() => dishFilter = v!),
              ),
            ]),
            for (final amount in sums.entries)
              Text(
                'المستحق المؤسسي ${(amount.value / 100).toStringAsFixed(2)} ${amount.key}',
              ),
            if (review > 0)
              Text(
                'لم تُحسب مستحقات $review من الحسابات. راجع المبالغ والعملات والتواريخ واستخدم مرجع الفاتورة نفسه للأجهزة المشتركة فيها.',
              ),
            if (busy) LinearProgressIndicator(value: progress),
            if (notice.isNotEmpty) Text(notice),
            if (can('edit') && jobs.isNotEmpty) ...[
              FilledButton(onPressed: busy ? null : () => run(() => runJobs(jobs)),
                child: Text('استئناف الدفعة (${jobs.length})')),
              TextButton(onPressed: busy ? null : () => run(() async {
                if (await ask('إلغاء المهام المتبقية؟')) {
                  await api.post(_path, data: {'action': 'cancel', 'batch': jobs.first['batch']});
                }
              }), child: const Text('إلغاء الدفعة')),
            ],
            if (can('edit') && jobs.isEmpty && active.isNotEmpty)
              Wrap(
                children: [
                  if (failed.isNotEmpty)
                    TextButton(onPressed: busy ? null : () => run(() => sync(failed)),
                      child: const Text('إعادة محاولة المتعثر فقط')),
                  if (stale.isNotEmpty)
                    TextButton(
                      onPressed: busy || !stale.any(eligible) ? null : () => run(() => sync(stale)),
                      child: Text('${stale.length} بحاجة لتحديث'),
                    ),
                  TextButton(
                    onPressed: busy || !active.any(eligible) ? null : () => run(() => sync(active)),
                    child: Text(query.isEmpty ? 'تحديث الكل' : 'تحديث نتائج البحث'),
                  ),
                  if (selected.isNotEmpty)
                    TextButton(
                      onPressed: busy || !active.any((r) => selected.contains(r['id']) && eligible(r))
                          ? null
                          : () => run(
                              () => sync(
                                active
                                    .where((r) => selected.contains(r['id']))
                                    .toList(),
                              ),
                            ),
                      child: const Text('تحديث المحدد'),
                    ),
                ],
              ),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final e in choices.entries)
                    ChoiceChip(
                      label: Text(
                        '${e.value} ${rows.where((r) => match(r, e.key)).length}',
                      ),
                      selected: filter == e.key,
                      onSelected: (_) => setState(() => filter = e.key),
                    ),
                ],
              ),
            ),
            for (final row in shown)
              Card(
                child: Column(
                  children: [
                    ListTile(
                      leading: can('edit') && row['archived'] != true
                          ? Checkbox(
                              value: selected.contains(row['id']),
                              onChanged: (b) => setState(() {
                                if (b == true) {
                                  selected.add(row['id']);
                                } else {
                                  selected.remove(row['id']);
                                }
                              }),
                            )
                          : null,
                      title: Text(row['name']),
                      subtitle: Text(
                        [
                          row['accountNumber'],
                          row['phone'],
                          row['region'],
                        ].whereType<String>().join(' · '),
                      ),
                      onTap: busy || !can('open') || row['archived'] == true
                          ? null
                          : () => run(() => visit(row)),
                      trailing: PopupMenuButton<String>(
                        enabled: !busy,
                        onSelected: (v) => run(() => action(row, v)),
                        itemBuilder: (_) => [
                          for (final e in {
                            'details': 'التفاصيل والاشتراكات والفواتير',
                            if (row['archived'] == true) ...{
                              if (can('edit')) 'restore': 'استعادة',
                            } else ...{
                              if (can('edit')) 'edit': 'تعديل',
                              if (dishAccess && can('edit') && row['group'] != null && row['terminalId'] == null)
                                'dish': 'اختيار صحن من الجرد',
                              if (can('edit')) 'archive': 'أرشفة',
                              if (can('open'))
                                'clear': 'تسجيل الخروج ومسح الجلسة المحلية',
                              if (can('open')) 'login': 'إعادة تسجيل الدخول',
                              if (can('edit') && row['group'] != null)
                                'manual': 'تسجيل مستند يدوي',
                              if (can('edit') && row['enterprise'] == true)
                                'revoke': 'إزالة التفويض المحلي',
                              if (can('edit') && row['enterprise'] != true)
                                'unlink': 'إعادة الربط',
                            },
                            if (can('delete')) 'delete': 'حذف',
                          }.entries)
                            PopupMenuItem(value: e.key, child: Text(e.value)),
                        ],
                      ),
                    ),
                    ListTile(
                      leading: row['days'] != null
                          ? CircularProgressIndicator(
                              value: ((row['days'] as int) / 30)
                                  .clamp(0.0, 1.0)
                                  .toDouble(),
                            )
                          : null,
                      title: Text(
                        [
                          _status[row['billingStatus']],
                          if (row['balanceDue'] != null)
                            "${row['balanceDue']} ${row['currency']}",
                          if (row['days'] != null) "${row['days']} يوم",
                        ].join(' · '),
                      ),
                      subtitle: Text(
                        [
                          _sessions[row['sessionState']],
                          if (row['syncFailed'] == true) 'تعذرت المزامنة',
                          if (row['dueDate'] != null)
                            "الاستحقاق ${row['dueDate'].toString().split('T').first}",
                          if (row['source'] != null)
                            row['source'] == 'MANUAL'
                                ? 'تأكيد يدوي'
                                : 'Starlink',
                          if (row['lastAttemptAt'] != null) "آخر محاولة ${row['lastAttemptAt']}",
                          if (row['verifiedAt'] != null) "آخر تحقق ${row['verifiedAt']}",
                          if (row['failure'] != null) row['failure'],
                          for (final b in (row['balances'] as List? ?? []))
                            "${b['dueAmount']} ${b['currency']} · ${b['due'] ?? 'دون تاريخ مؤكد'}",
                          row['lastSyncedAt'],
                        ].whereType<String>().join('\n'),
                      ),
                    ),
                    if (row['archived'] != true)
                      Wrap(
                        children: [
                          if (can('edit') && jobs.isEmpty && row['enterprise'] == true)
                            TextButton(onPressed: busy ? null : () => run(() => sync([row])),
                              child: const Text('قراءة الفاتورة')),
                          if (can('edit') && row['enterprise'] != true && row['group'] != null)
                            TextButton(onPressed: busy ? null : () => run(() => manual(row)),
                              child: const Text('تسجيل مستند يدوي')),
                        ],
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
