import 'dart:async';
import 'package:flutter/material.dart';
import '../../core/api/api_client.dart';

const _path = '/api/antennas';
typedef _Node = Map<String, dynamic>;

class AntennaQuickServicesScreen extends StatefulWidget {
  const AntennaQuickServicesScreen({super.key});
  @override
  State<AntennaQuickServicesScreen> createState() => _Antennas();
}

class _Antennas extends State<AntennaQuickServicesScreen> {
  List<_Node> rows = [];
  List grants = [];
  bool busy = false, loading = false, global = false;
  String message = '', query = '';
  Timer? tick;
  DateTime server = DateTime.now();
  final elapsed = Stopwatch();
  bool can(String key) => !busy && grants.contains(key);
  @override
  void initState() {
    super.initState();
    load();
    tick = Timer.periodic(const Duration(seconds: 1), (t) {
      if (t.tick % 10 == 0 && !busy) load();
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    tick?.cancel();
    super.dispose();
  }

  Future<void> load() async {
    if (loading) return;
    loading = true;
    try {
      final r = await ApiClient.instance.get(_path, query: {'cards': '1'});
      if (!mounted) return;
      setState(() {
        rows = (r['items'] as List).cast<_Node>();
        server = DateTime.fromMillisecondsSinceEpoch(r['serverTime'] as int);
        elapsed
          ..reset()
          ..start();
        grants = r['grants'] as List;
        global = r['global'] == true;
        if (r['online'] != true) message = 'تعذر الاتصال بعامل المراقبة';
      });
    } catch (_) {
      if (mounted)
        setState(() {
          rows = [];
          message = 'تعذر تحميل الأجهزة';
        });
    } finally {
      loading = false;
    }
  }

  Future<bool> confirm(String value) async {
    if (!mounted) return false;
    return await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
            content: Text(value),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(c),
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

  Future<void> send(String action, _Node data) async {
    if (busy) return;
    setState(() {
      busy = true;
      message = '';
    });
    try {
      Future<dynamic> post() => ApiClient.instance.postLong(
        _path,
        data: {'action': action, 'data': data},
      );
      var r = await post();
      if (r['verify'] != null) {
        if (!await confirm(
          'طابق هوية الجهاز مع سجل موثوق قبل الاعتماد\n${r['verify']}',
        ))
          return;
        data['approval'] = r['verify'];
        r = await post();
        if (r['verify'] != null) throw StateError('identity');
      }
      message = switch (r['result']) {
        'SENT' => 'أُرسل الأمر. بانتظار التحقق من الإقلاع.',
        'FAILED' => 'تعذر تنفيذ إعادة التشغيل',
        _ => action == 'probe' ? 'الفحص قيد الانتظار' : 'تم الحفظ',
      };
    } catch (_) {
      message =
          'تعذر تنفيذ الطلب. تحقق من الصلاحية وهوية الجهاز ونطاق الإدارة.';
    } finally {
      if (mounted) {
        setState(() => busy = false);
        await load();
      }
    }
  }

  Future<void> edit([_Node? r]) async {
    final data = <String, dynamic>{
      if (r != null) ...{'id': r['id'], 'revision': r['revision']},
      'port': r?['port'] ?? 22,
    };
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(r == null ? 'إضافة انتينا' : 'تعديل الانتينا'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final entry in {
                'name': 'اسم الانتينا',
                'address': 'عنوان IP',
                'area': 'المنطقة (اختياري)',
                if (can('manage_credentials')) ...{
                  'username': 'اسم المستخدم (اختياري)',
                  'password': 'كلمة المرور',
                },
              }.entries)
                TextFormField(
                  initialValue: data[entry.key] ??= r?[entry.key] ?? '',
                  decoration: InputDecoration(labelText: entry.value),
                  obscureText: entry.key == 'password',
                  onChanged: (s) => data[entry.key] = s,
                ),
              ExpansionTile(
                title: const Text('إعداد الاتصال'),
                children: [
                  TextFormField(
                    initialValue: data['port'].toString(),
                    decoration: const InputDecoration(labelText: 'منفذ SSH'),
                    keyboardType: TextInputType.number,
                    onChanged: (v) => data['port'] = int.tryParse(v),
                  ),
                ],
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
            onPressed: () => Navigator.pop(c, true),
            child: Text(r == null ? 'اختبار الاتصال وإضافة الانتينا' : 'حفظ'),
          ),
        ],
      ),
    );
    if (ok == true) await send('enroll', data);
  }

  Future<void> timer(_Node row) async {
    final rule = <String, dynamic>{
      'mode': 'minutes',
      'every': 1,
      'zone': 'Asia/Aden',
      'day': 0,
      'time': '03:00',
      ...?row['rule'] as Map<String, dynamic>?,
    };
    const modes = {
      'once': 'مرة واحدة',
      'minutes': 'بعد دقائق',
      'hours': 'بعد ساعات',
      'daily': 'يوميًا',
      'weekly': 'أسبوعيًا',
      'days': 'كل عدد من الأيام',
    };
    final action = await showDialog<String>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, update) => AlertDialog(
          title: Text("مؤقت ${row['name']}"),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DropdownButton<String>(
                  value: rule['mode'],
                  isExpanded: true,
                  items: [
                    for (final e in modes.entries)
                      DropdownMenuItem(value: e.key, child: Text(e.value)),
                  ],
                  onChanged: (s) => update(() => rule['mode'] = s),
                ),
                if (['minutes', 'hours', 'days'].contains(rule['mode']))
                  TextFormField(
                    key: const ValueKey('every'),
                    initialValue: rule['every'].toString(),
                    keyboardType: TextInputType.number,
                    onChanged: (s) => rule['every'] = int.tryParse(s),
                    decoration: const InputDecoration(labelText: 'العدد'),
                  ),
                if (rule['mode'] == 'once')
                  TextFormField(
                    key: const ValueKey('date'),
                    initialValue: rule['date'],
                    decoration: const InputDecoration(labelText: 'YYYY-MM-DD'),
                    onChanged: (s) => rule['date'] = s,
                  ),
                if (rule['mode'] == 'weekly')
                  DropdownButton<int>(
                    value: rule['day'],
                    items: [
                      for (var i = 0; i < 7; i++)
                        DropdownMenuItem(
                          value: i,
                          child: Text(
                            [
                              'الأحد',
                              'الاثنين',
                              'الثلاثاء',
                              'الأربعاء',
                              'الخميس',
                              'الجمعة',
                              'السبت',
                            ][i],
                          ),
                        ),
                    ],
                    onChanged: (v) => update(() => rule['day'] = v),
                  ),
                if (!['minutes', 'hours'].contains(rule['mode']))
                  TextFormField(
                    key: const ValueKey('time'),
                    initialValue: rule['time'],
                    decoration: const InputDecoration(labelText: 'الوقت HH:mm'),
                    onChanged: (s) => rule['time'] = s,
                  ),
                TextFormField(
                  key: const ValueKey('zone'),
                  initialValue: rule['zone'],
                  decoration: const InputDecoration(
                    labelText: 'المنطقة الزمنية',
                  ),
                  onChanged: (s) => rule['zone'] = s,
                ),
                const Text('ستتوقف الخدمة مؤقتًا عند الموعد.'),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(c),
              child: const Text('إغلاق'),
            ),
            if (row['rule'] != null)
              TextButton(
                onPressed: () =>
                    Navigator.pop(c, row['next'] == null ? 'resume' : 'pause'),
                child: Text(row['next'] == null ? 'استئناف' : 'إيقاف مؤقت'),
              ),
            if (row['rule'] != null || row['legacy'] == true)
              TextButton(
                onPressed: () => Navigator.pop(c, 'cancel'),
                child: const Text('إلغاء المؤقت'),
              ),
            FilledButton(
              onPressed: () => Navigator.pop(c, 'save'),
              child: const Text('تفعيل المؤقت'),
            ),
          ],
        ),
      ),
    );
    if (action != null)
      await send('timer', {
        'mode': action,
        'id': row['id'],
        'version': row['version'],
        if (action == 'save') 'rule': rule,
      });
  }

  String countdown(String date) {
    final left = DateTime.parse(date).difference(server.add(elapsed.elapsed));
    if (left.isNegative) return 'بانتظار نتيجة الخادم';
    return '${left.inDays} يوم ${[left.inHours % 24, left.inMinutes % 60, left.inSeconds % 60].map((v) => v.toString().padLeft(2, '0')).join(':')}';
  }

  @override
  Widget build(BuildContext context) {
    const states = {
      'ONLINE': 'متصل',
      'OFFLINE': 'غير متصل',
      'UNKNOWN': 'تعذر التحقق',
      'REBOOTING': 'جارٍ إعادة التشغيل',
    };
    const colors = {
      'ONLINE': Colors.green,
      'OFFLINE': Colors.red,
      'UNKNOWN': Colors.grey,
      'REBOOTING': Colors.blue,
    };
    return Scaffold(
      appBar: AppBar(
        title: const Text('الانتينات'),
        actions: [IconButton(onPressed: load, icon: const Icon(Icons.refresh))],
      ),
      floatingActionButton: global && can('create') && can('monitor')
          ? FloatingActionButton(
              onPressed: () => edit(),
              child: const Icon(Icons.add),
            )
          : null,
      body: ListView(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 96),
        children: [
          Text('الإجمالي ${rows.length}'),
          Wrap(
            children: [
              for (final e in states.entries)
                Chip(
                  label: Text(
                    '${e.value} ${rows.where((r) => r['state'] == e.key).length}',
                  ),
                ),
            ],
          ),
          TextField(
            decoration: const InputDecoration(
              labelText: 'البحث بالاسم أو IP أو المنطقة',
            ),
            onChanged: (s) => setState(() => query = s.toLowerCase()),
          ),
          if (message.isNotEmpty) Text(message),
          if (busy) const LinearProgressIndicator(),
          for (final n in rows.where(
            (r) => [
              r['name'],
              r['area'],
              r['address'],
            ].join(' ').toLowerCase().contains(query),
          ))
            Card(
              child: Column(
                children: [
                  ListTile(
                    title: Text(n['name']),
                    leading: Icon(Icons.cell_tower, color: colors[n['state']]),
                    subtitle: Text(
                      [
                        states[n['state']],
                        n['address'],
                        n['area'],
                        if (n['linked'] != null)
                          n['linked'] == true ? 'الربط قائم' : 'الربط منقطع',
                        if (n['signal'] != null) "${n['signal']} dBm",
                        if (n['state'] == 'ONLINE' &&
                            (n['issue'] == 'SSH' || n['issue'] == 'TIMEOUT'))
                          'تعذر اتصال الإدارة عبر SSH.',
                        if (n['issue'] == 'FINGERPRINT') 'تغيرت هوية SSH',
                        if (n['uptime'] != null)
                          "مدة التشغيل ${Duration(seconds: (n['uptime'] as num).toInt()).toString().split('.').first}",
                        if (n['at'] != null)
                          "آخر فحص ${DateTime.fromMillisecondsSinceEpoch(n['at'])}",
                        if (n['next'] != null)
                          "${DateTime.parse(n['next']).toLocal()} · ${countdown(n['next'])}",
                        if (n['confirmed'] != null)
                          "إعادة التشغيل المؤكدة ${n['count']} · ${n['confirmed']}",
                        if (n['status'] == 'UNKNOWN')
                          'تم إرسال الأمر وتعذر تأكيد إعادة التشغيل.',
                        if (n['status'] == 'FAILED') 'فشلت إعادة التشغيل',
                      ].whereType<String>().join('\n'),
                    ),
                    trailing: can('delete')
                        ? PopupMenuButton<String>(
                            onSelected: (_) async {
                              if (await confirm(
                                "حذف ${n['name']} من المراقبة؟",
                              ))
                                await send('archive', {
                                  'id': n['id'],
                                  'revision': n['revision'],
                                });
                            },
                            itemBuilder: (_) => [
                              const PopupMenuItem(
                                value: 'archive',
                                child: Text('حذف'),
                              ),
                            ],
                          )
                        : null,
                  ),
                  Wrap(
                    children: [
                      if (can('reboot') && n['managed'] == true)
                        TextButton(
                          onPressed: () async {
                            if (await confirm(
                              "إعادة تشغيل ${n['name']} (${n['address']}) الآن؟ ستنقطع الخدمة مؤقتًا.",
                            ))
                              await send('timer', {
                                'id': n['id'],
                                'mode': 'now',
                                'version': n['version'],
                              });
                          },
                          child: const Text('إعادة التشغيل الآن'),
                        ),
                      if (can('schedule') &&
                          (n['managed'] == true || n['rule'] != null))
                        TextButton(
                          onPressed: () => timer(n),
                          child: const Text('ضبط المؤقت'),
                        ),
                      if (can('monitor'))
                        TextButton(
                          onPressed: () => send('probe', {
                            'id': n['id'],
                            'revision': n['revision'],
                          }),
                          child: const Text('تحديث'),
                        ),
                      if (can('monitor') && can('update'))
                        TextButton(
                          onPressed: () => edit(n),
                          child: const Text('تعديل'),
                        ),
                    ],
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
