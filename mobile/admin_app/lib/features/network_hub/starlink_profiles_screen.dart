import 'dart:async';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/api/api_client.dart';
import 'starlink_portal_webview_screen.dart';

typedef _Row = Map<String, dynamic>;
const _path = StarlinkPortal.path;
const _status = {
  'PAID': 'مدفوع',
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
        final totals = response['billingTotals'] as Map?;
        sums = (totals?['minorUnits'] as Map?)?.cast<String, int>() ?? {};
        review = totals?['review'] as int? ?? 0;
      });
    } catch (_) {
      if (mounted && request == sequence)
        setState(() {
          rows = [];
          grants = [];
          sums = {};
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

  Future<void> sync(List<_Row> list) async {
    int errors = 0, done = 0;
    final groups = <String>{};
    for (final row in list) {
      if (!mounted) return;
      setState(() => progress = done / list.length);
      if (row['enterprise'] == true &&
          row['group'] != null &&
          row['manual'] != true) {
        if (groups.add(row['group'] as String)) {
          try {
            await change(row, 'sync_enterprise');
          } catch (_) {
            errors++;
          }
        }
      } else if (row['group'] == null) {
        if (can('open')) await visit(row);
        errors++;
      } else {
        final data = await fields('تأكيد فاتورة ${row['name']}', {
          'number': 'رقم ACC المطابق',
          'amount': 'المستحق',
          'currency': 'رمز العملة',
          'due': 'YYYY-MM-DD',
          'reference': 'مرجع الفاتورة (وحّده للأجهزة المشتركة فيها)',
        });
        if (data == null) break;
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
      done++;
    }
    notice = 'تمت مراجعة $done من ${list.length} · بحاجة لمتابعة $errors';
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
      case 'whatsapp':
        if (await ask('فتح تذكير واتساب لهذا الرقم؟'))
          await launchUrl(
            Uri.parse(row['whatsapp']),
            mode: LaunchMode.externalApplication,
          );
      case 'manual':
        await sync([
          {...row, 'manual': true},
        ]);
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
    final shown = rows.where((r) => match(r, filter)).toList();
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
            for (final amount in sums.entries)
              Text(
                'المستحق ${(amount.value / 100).toStringAsFixed(2)} ${amount.key}',
              ),
            if (review > 0)
              Text(
                'لم تُحسب مستحقات $review من الحسابات. راجع المبالغ والعملات والتواريخ واستخدم مرجع الفاتورة نفسه للأجهزة المشتركة فيها.',
              ),
            if (busy) LinearProgressIndicator(value: progress),
            if (notice.isNotEmpty) Text(notice),
            if (can('edit') && active.isNotEmpty)
              Wrap(
                children: [
                  if (stale.isNotEmpty)
                    TextButton(
                      onPressed: busy ? null : () => run(() => sync(stale)),
                      child: Text('${stale.length} بحاجة لتحديث'),
                    ),
                  TextButton(
                    onPressed: busy ? null : () => run(() => sync(active)),
                    child: const Text('تحديث الكل'),
                  ),
                  if (selected.isNotEmpty)
                    TextButton(
                      onPressed: busy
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
                              if (can('edit')) 'archive': 'أرشفة',
                              if (can('open'))
                                'clear': 'تسجيل الخروج ومسح الجلسة المحلية',
                              if (can('open')) 'login': 'إعادة تسجيل الدخول',
                              if (can('edit') &&
                                  row['enterprise'] == true &&
                                  row['group'] != null)
                                'manual': 'تحديث يدوي',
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
                          row['lastSyncedAt'],
                        ].whereType<String>().join('\n'),
                      ),
                    ),
                    if (row['archived'] != true)
                      Wrap(
                        children: [
                          if (can('edit'))
                            TextButton(
                              onPressed: busy
                                  ? null
                                  : () => run(() => sync([row])),
                              child: const Text('تحديث البيانات'),
                            ),
                          if (row['whatsapp'] != null)
                            TextButton(
                              onPressed: busy
                                  ? null
                                  : () => run(() => action(row, 'whatsapp')),
                              child: const Text('واتساب'),
                            ),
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
