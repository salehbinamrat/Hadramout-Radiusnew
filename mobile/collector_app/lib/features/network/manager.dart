import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/api/api_client.dart';
import '../../core/push/retire_collector.dart' show retireCollector;
import '../../core/theme/theme_controller.dart';
import '../../core/update/app_updater.dart';
import '../auth/server_settings_screen.dart';
import '../splash/splash_screen.dart';
import 'issue.dart';
import 'plans.dart';

typedef RecordMap = Map<String, dynamic>;

String _time(dynamic value) {
  final date = DateTime.tryParse(
    '$value',
  )?.toUtc().add(const Duration(hours: 3));
  return date == null
      ? '—'
      : date.toIso8601String().substring(0, 16).replaceAll('T', ' ');
}

String _label(dynamic state) =>
    const {
      'waiting': 'بانتظار الربط',
      'disabled': 'معطّل',
      'complete': 'مكتملة',
      'partial': 'جزئية',
      'unavailable': 'تعذّر التحقق',
      'disconnected': 'فصل مثبت',
      'ready': 'جاهز',
      'unverified': 'غير مؤكدة',
      'unlinked': 'لا توجد شبكات مرتبطة',
      'online': 'متصل',
      'offline': 'منقطع',
      'active': 'نشط',
      'blocked': 'موقوف',
      'expired': 'منتهي',
      'sold': 'مباع',
      'unused': 'غير مستخدم',
      'used': 'مستخدم',
      'isolated': 'معزول',
      'suspended': 'موقوف',
    }['$state'.toLowerCase()] ??
    '$state';

class NetworkManager extends StatefulWidget {
  const NetworkManager({super.key});
  @override
  State<NetworkManager> createState() => _ManagerState();
}

class _ManagerState extends State<NetworkManager> with WidgetsBindingObserver {
  final api = ApiClient.instance;
  final username = TextEditingController(), password = TextEditingController();
  String? bearer, challenge, network, router, error;
  int epoch = 0, page = 1, section = 0;
  bool ready = false, busy = false, visible = true;
  RecordMap? snapshot;
  Timer? timer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    start();
    timer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (visible && bearer != null && !busy) refresh(background: true);
    });
  }

  Future<void> start() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await api.init();
      await retireCollector();
      if (!mounted) return;
      api.onUnauthorized = reset;
      setState(() {
        ready = true;
        busy = false;
      });
      await AppUpdater.checkOnLaunch(context);
    } catch (_) {
      if (mounted)
        setState(() {
          error =
              'تعذّر إنهاء إعداد الترقية بأمان. تحقق من الاتصال ثم أعد المحاولة.';
          busy = false;
        });
    }
  }

  @override
  void dispose() {
    epoch++;
    timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    api.onUnauthorized = null;
    username.dispose();
    password.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    visible = state == AppLifecycleState.resumed;
    if (!ready) return;
    if (!visible) {
      // A preflight or login can still be in flight before we have a bearer.
      epoch++;
      password.clear();
      setState(() {
        snapshot = null;
        busy = false;
      });
    } else if (bearer != null) {
      refresh();
    }
  }

  void reset() {
    if (!mounted) return;
    epoch++;
    username.clear();
    password.clear();
    api.uploads.invalidate();
    Navigator.of(context).popUntil((route) => route.isFirst);
    setState(() {
      bearer = challenge = network = router = error = null;
      snapshot = null;
      busy = false;
      section = 0;
      page = 1;
    });
  }

  Future<void> leave() async {
    final token = bearer;
    reset();
    final attempt = epoch;
    if (token != null) {
      try {
        await api.manager('logout', null, token);
      } catch (_) {
        if (mounted && epoch == attempt && bearer == null)
          setState(() {
            error = 'تم الخروج محليًا. تعذر تأكيد الإبطال على الخادم.';
          });
      }
    }
  }

  Future<void> refresh({
    bool login = false,
    String? switchTo,
    bool background = false,
    Map? removal,
    Map? deviceRequest,
    String? alert,
  }) async {
    if (busy || !visible) return;
    final attempt = ++epoch;
    bool current() => mounted && visible && epoch == attempt;
    setState(() {
      busy = true;
      error = null;
      if (!background) snapshot = null;
    });
    try {
      if (login || switchTo != null) {
        dynamic input = switchTo;
        if (login) {
          input = challenge == null
              ? {'username': username.text.trim(), 'password': password.text}
              : {'tfaToken': challenge, 'tfaCode': password.text};
          password.clear();
          if (challenge == null) {
            final pre = await api.manager('preflight', input, null);
            if (!current()) return;
            if (pre['requires2FA'] == true) {
              setState(() {
                challenge = pre['token'] as String;
              });
              return;
            }
          }
        }
        final auth = await api.manager(
          login ? 'login' : 'switch',
          input,
          bearer,
        );
        if (!current()) return;
        bearer = auth['token'] as String;
        challenge = network = router = null;
        username.clear();
        section = 0;
        page = 1;
      }
      String? diagnostic;
      if (deviceRequest != null) {
        final result = await api.manager('editDevice', {...deviceRequest, 'confirm': true}, bearer);
        if (!current()) return;
        diagnostic = result['diagnostic'] as String?;
      }
      if (removal != null) {
        await api.manager('removeDevice', {...removal, 'confirm': true}, bearer);
        if (!current()) return;
      }
      final response = await api.manager('read', {
        if (alert != null) 'alert': alert,
        if (network != null) 'networkId': network,
        if (router != null) 'routerId': router,
        'page': page,
      }, bearer);
      if (!mounted || !current()) return;
      setState(() {
        snapshot = response as RecordMap;
      });
      if (diagnostic != null) {
        final message = diagnostic == 'verified'
            ? 'تم التحقق من هوية الصحن وتسجيل القراءة.'
            : diagnostic == 'busy' ? 'يوجد فحص جارٍ.' : 'تعذّر تأكيد قراءة الصحن.';
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
      }
    } catch (e) {
      if (!current()) return;
      if (login ||
          switchTo != null ||
          e is ApiException && [401, 403].contains(e.statusCode)) {
        reset();
        setState(() {
          error = login
              ? 'تحقق من بيانات الدخول وصلاحية التطبيق.'
              : 'انتهت الجلسة أو تغيّر التفويض.';
        });
      } else {
        setState(() {
          snapshot = null;
          error = 'تعذّر التحقق من البيانات.';
        });
      }
    } finally {
      if (current())
        setState(() {
          busy = false;
        });
    }
  }

  Widget removalButton(Map item) {
    final action = item['removal'] as Map;
    final title = action['kind'] == 'antenna'
        ? 'إيقاف المراقبة وأرشفة الانتينا'
        : 'فك الربط المحلي فقط';
    return TextButton(
      onPressed: busy ? null : () async {
        final attempt = epoch;
        final accepted = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(title),
            content: Text("${item['name']}؟ سيبقى السجل التاريخي محفوظًا."),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('رجوع')),
              FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('تأكيد')),
            ],
          ),
        );
        if (mounted && visible && epoch == attempt && accepted == true) {
          await refresh(removal: action);
        }
      },
      child: Text(title),
    );
  }

  Widget selector(
    String title,
    String? value,
    Map<String, String> items,
    void Function(String?) change,
  ) {
    return DropdownButtonFormField<String>(
      key: ValueKey((title, value)),
      initialValue: value ?? '',
      decoration: InputDecoration(labelText: title),
      isExpanded: true,
      items: [
        if (title != 'الجهة')
          DropdownMenuItem(value: '', child: Text('جميع $title')),
        for (final item in items.entries)
          DropdownMenuItem(value: item.key, child: Text(item.value)),
      ],
      onChanged: busy ? null : (s) => change(s == '' ? null : s),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!ready && busy) return const SplashScreen();
    final data = snapshot;
    final info = data?['info'];
    final rights = (info?['rights'] ?? {}) as Map;
    final values = (data?['values'] ?? {}) as Map;
    final routes = (info?['routers'] ?? []) as List;
    final p = values['presence'], cash = values['finance.receipts'];
    final history = values['finance.history'];
    final subs = values['subscribers.list'];
    final tabs = <String, IconData>{
      'الرئيسية': Icons.home_outlined,
      if (values['routers'] != null) 'شبكاتي': Icons.router_outlined,
      if (subs != null || values['subscribers.count'] != null)
        'المشتركون': Icons.people_outline,
      if ((info?['plansEnabled'] == true && rights.containsKey('plans.view')) ||
          rights.containsKey('vouchers.batch_history') ||
          rights.containsKey('vouchers.issue') ||
          values['vouchers.count'] != null)
        'الكروت': Icons.confirmation_number_outlined,
      'المزيد': Icons.more_horiz,
    };
    final index = section < tabs.length ? section : 0;
    final tab = tabs.keys.elementAt(index);
    Widget line(String title, String text) => Card(
      child: ListTile(title: Text(title), subtitle: Text(text)),
    );
    return Scaffold(
      appBar: AppBar(
        title: const Text('مسؤول الشبكة'),
        actions: [
          IconButton(
            tooltip: 'المظهر',
            onPressed: () => context.read<ThemeController>().set(
              Theme.of(context).brightness == Brightness.dark
                  ? ThemeMode.light
                  : ThemeMode.dark,
            ),
            icon: const Icon(Icons.contrast),
          ),
          if (bearer != null)
            IconButton(
              tooltip: 'تسجيل الخروج',
              onPressed: leave,
              icon: const Icon(Icons.logout),
            ),
        ],
      ),
      bottomNavigationBar: data == null
          ? null
          : NavigationBar(
              selectedIndex: index,
              onDestinationSelected: (i) => setState(() {
                section = i;
              }),
              destinations: [
                for (final t in tabs.entries)
                  NavigationDestination(icon: Icon(t.value), label: t.key),
              ],
            ),
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 680),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (busy) const LinearProgressIndicator(),
              if (error != null) Text(error!, semanticsLabel: error),
              if (!ready)
                FilledButton(
                  onPressed: busy ? null : start,
                  child: const Text('إعادة المحاولة'),
                )
              else if (bearer == null) ...[
                const SizedBox(height: 32),
                const Icon(Icons.hub_outlined, size: 60),
                Text(
                  'حضرموت راديوس',
                  style: Theme.of(context).textTheme.headlineMedium,
                  textAlign: TextAlign.center,
                ),
                if (challenge == null)
                  TextField(
                    controller: username,
                    decoration: const InputDecoration(
                      labelText: 'اسم المستخدم',
                    ),
                  ),
                TextField(
                  controller: password,
                  obscureText: true,
                  enableSuggestions: false,
                  autocorrect: false,
                  decoration: InputDecoration(
                    labelText: challenge == null ? 'كلمة المرور' : 'رمز التحقق',
                  ),
                ),
                FilledButton(
                  onPressed: busy ? null : () => refresh(login: true),
                  child: const Text('تسجيل الدخول'),
                ),
                if (challenge != null)
                  TextButton(onPressed: reset, child: const Text('العودة')),
                TextButton(
                  onPressed: busy
                      ? null
                      : () async {
                          reset();
                          await Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => const ServerSettingsScreen(),
                            ),
                          );
                          if (mounted) setState(() {});
                        },
                  child: Text('اقتران الخادم · ${Uri.parse(api.baseUrl).host}'),
                ),
                const AppVersionFooter(appName: 'مسؤول الشبكة'),
              ] else if (data == null && !busy && visible)
                FilledButton(
                  onPressed: () => refresh(),
                  child: const Text('إعادة المحاولة'),
                )
              else if (data != null) ...[
                Text(
                  '${info['name']} · ${info['organization']}',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                selector('الجهة', info['membership'], {
                  for (final m in data['memberships']) m['id']: m['name'],
                }, (id) => refresh(switchTo: id)),
                selector(
                  'شبكاتي',
                  network,
                  {for (final r in routes) r['networkId']: r['network']},
                  (id) {
                    network = id;
                    router = null;
                    page = 1;
                    section = 0;
                    refresh();
                  },
                ),
                selector(
                  'الراوترات',
                  router,
                  {
                    for (final r in routes)
                      if (network == null || network == r['networkId'])
                        r['id']: r['name'],
                  },
                  (id) {
                    router = id;
                    page = 1;
                    section = 0;
                    refresh();
                  },
                ),
                TextButton.icon(
                  onPressed: busy ? null : () => refresh(),
                  icon: const Icon(Icons.refresh),
                  label: Text('تحديث · ${_time(data['measuredAt'])} عدن'),
                ),
                if (tab == 'الرئيسية') ...[
                  if (p != null) ...[
                    line(
                      '${_label(p['state'])} · ${p['ready']} من ${p['linked']}',
                      'المسجل ${p['registered']} · بانتظار الربط ${p['waiting']} · المتعذر ${p['failed']} · المعطل ${p['disabled']}',
                    ),
                    for (final key in ['hotspot', 'pppoe'])
                      line(
                        '$key · ${_label(p[key]['state'])}',
                        "${p[key]['accounts'] ?? '—'} حسابًا · ${p[key]['sessions'] ?? '—'} جلسة",
                      ),
                    Text("جلسات غير مؤكدة ${p['unconfirmed']}"),
                  ],
                  if (history != null) ...[
                    Text("السجل المالي بحسب شبكة الأصل · ${history['period']}"),
                    for (final row in history['sites']) ...[
                      line("${row['name']} · المقبوضات", "${row['receipts']} ريال"),
                      line("${row['name']} · قيمة الكروت المبيعة",
                          row['sales'] == null ? 'قيد المراجعة' : "${row['sales']} ريال"),
                    ],
                  ],
                  if (cash != null) ...[
                    line("مقبوضات ${cash['period']}", "${cash['amount']} ريال"),
                    for (final site in cash['sites'])
                      Text(
                        "${site['network']} · ${site['name']}   ${site['amount']} ريال",
                      ),
                  ],
                  if (p == null && cash == null && history == null)
                    const Text('اختر خدمة من القائمة حسب تفويضك.'),
                ],
                if (tab == 'شبكاتي')
                  for (final r in values['routers'])
                    line(
                      routes.firstWhere((e) => e['id'] == r['id'])['name'],
                      "${_label(r['state'])} · ${_time(r['lastSuccess'])}",
                    ),
                if (tab == 'المشتركون') ...[
                  for (final c in values['subscribers.count'] ?? [])
                    line(_label(c['status']), "${c['_count']}"),
                  if (subs != null) ...[
                    for (final row in subs['rows'])
                      line(
                        row['name'],
                        "${_label(row['status'])} ${row['phone'] ?? ''}",
                      ),
                    if (page > 1)
                      TextButton(
                        onPressed: busy
                            ? null
                            : () {
                                page--;
                                refresh();
                              },
                        child: const Text('السابق'),
                      ),
                    if (subs['more'] == true)
                      TextButton(
                        onPressed: busy
                            ? null
                            : () {
                                page++;
                                refresh();
                              },
                        child: const Text('التالي'),
                      ),
                  ],
                ],
                if (tab == 'الكروت') ...[
                  for (final c in values['vouchers.count'] ?? [])
                    line(_label(c['status']), "${c['_count']}"),
                  if (rights.containsKey('vouchers.batch_history'))
                    BatchHistoryPanel(
                      showStock: rights.containsKey('vouchers.view'),
                      key: ValueKey((
                        info['membership'],
                        info['version'],
                        info['orgVersion'],
                      )),
                      token: bearer!,
                    ),
                  if (info['plansEnabled']==true && rights.containsKey('plans.view'))
                    PlansPanel(
                      key:ValueKey(('plans',info['membership'],info['version'],info['orgVersion'])),
                      token:bearer!,rights:rights,
                    ),
                  if (rights.containsKey('vouchers.issue'))
                    IssuePanel(
                      key: ValueKey(('issue',info['membership'],info['version'],info['orgVersion'])),
                      token: bearer!,
                      rights: rights,
                    ),
                ],
                if (tab == 'المزيد') ...[
                  if (values['notifications.receive'] != null)
                    const Text('تنبيهات الربط والمحاسبة'),
                  if (values['notifications.receive']?.isEmpty == true)
                    const Text('لا توجد تنبيهات حالية ضمن النطاق.'),
                  for (final n in values['notifications.receive'] ?? []) ...[
                    line(n['title'], _time(n['since'])),
                    if (n['detail'] != null)
                      line(
                        "${n['detail']['network']} · ${n['detail']['router']}",
                        "آخر محاسبة ${_time(n['detail']['lastAccounting'])}",
                      )
                    else if (n['canOpen'] == true)
                      TextButton(
                        onPressed: busy ? null : () => refresh(alert: n['key']),
                        child: const Text('فتح التنبيه'),
                      ),
                  ],
                  for (final offer in values['antennas.create'] ?? [])
                    TextButton(
                      onPressed: busy ? null : () async {
                        final attempt = epoch;
                        final accept = await showDialog<bool>(
                          context: context,
                          builder: (ctx) => AlertDialog(
                            title: Text("إضافة ${offer['name']} إلى الجرد؟"),
                            content: const Text('لن تتغير إعدادات الهوائي.'),
                            actions: [
                              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('رجوع')),
                              TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('إضافة')),
                            ],
                          ),
                        );
                        if (mounted && visible && attempt == epoch && accept == true) {
                          await refresh(deviceRequest: offer['request'] as Map);
                        }
                      },
                      child: Text("إضافة هوائي معتمد · ${offer['name']}"),
                    ),
                  for (final a in values['antennas.view'] ?? []) ...[
                    line(
                      "انتينا · ${a['name']}",
                      "${_label(a['state'])} · ${_time(a['lastSeen'])}",
                    ),
                    if (a.containsKey('reading')) line('آخر قياس موثق',a['reading']==null?'غير متاح':_time(a['reading']['at'])),
                    if (a['checking'] == true) const Text('في انتظار نتيجة العامل'),
                    if (a['diagnostic'] != null)
                      line('نتيجة الفحص', const {
                        'verified': 'قراءة إدارة موثقة',
                        'unsupported': 'جهاز غير مدعوم',
                        'reachOnly': 'استجاب المسار فقط',
                      }[a['diagnostic']['state']] ?? 'تعذر تأكيد القراءة'),
                    if (a['check'] != null)
                      TextButton(
                        onPressed: busy ? null : () => refresh(deviceRequest: a['check'] as Map),
                        child: const Text('طلب فحص الاتصال للقراءة فقط'),
                      ),
                    if (a['removal'] != null) removalButton(a as Map),
                  ],
                  for (final s in values['starlink.view'] ?? []) ...[
                    line('ستارلينك', s['name']),
                    if (s.containsKey('reading')) line('آخر قياس موثق',s['reading']==null?'غير متاح':_time(s['reading']['at'])),
                    if (s['check'] != null)
                      TextButton(
                        onPressed: busy ? null : () => refresh(deviceRequest: s['check'] as Map),
                        child: const Text('فحص قراءة الصحن'),
                      ),
                    if (s['removal'] != null) removalButton(s as Map),
                  ],
                  if (values['starlink.view']!=null || values['antennas.view']!=null)
                    const Text('لتسجيل صحن محلي أو تعديل أسماء الأجهزة، افتح بوابة مسؤول الشبكة من لوحة الويب المعتمدة وفق تفويضك.'),
                  const AppVersionFooter(appName: 'مسؤول الشبكة'),
                  TextButton(
                    onPressed: leave,
                    child: const Text('تسجيل الخروج'),
                  ),
                ],
              ],
            ],
          ),
        ),
      ),
    );
  }
}
