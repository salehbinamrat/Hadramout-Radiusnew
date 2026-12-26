import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/api/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../../core/widgets/dialogs.dart';

const _endpoint = '/api/antennas/quick-services';

/// شاشة خدمات الانتينات السريعة للمدير (إعادة التشغيل، الوايرلس، الجدولة الأسبوعية، الحارس التلقائي، النسخة الاحتياطية).
class AntennaQuickServicesScreen extends StatefulWidget {
  const AntennaQuickServicesScreen({super.key});

  @override
  State<AntennaQuickServicesScreen> createState() => _AntennaQuickServicesScreenState();
}

class _AntennaQuickServicesScreenState extends State<AntennaQuickServicesScreen> {
  bool _loading = true;
  String? _error;
  String _search = '';
  String? _busyNodeId;
  List<Map<String, dynamic>> _items = const [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await ApiClient.instance.get(_endpoint);
      final raw = res is Map ? res['items'] : null;
      final list = raw is List
          ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
          : <Map<String, dynamic>>[];
      if (!mounted) return;
      setState(() {
        _items = list;
        _loading = false;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'تعذر تحميل قائمة الانتينات.';
        _loading = false;
      });
    }
  }

  void _toast(String msg, {bool error = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(msg),
        backgroundColor: error ? context.tone(Tone.danger) : context.tone(Tone.success),
      ),
    );
  }

  Future<void> _runAction(
    Map<String, dynamic> node,
    String action, {
    bool confirm = false,
    String? confirmTitle,
    String? confirmMessage,
  }) async {
    final nodeId = '${node['id'] ?? ''}';
    if (nodeId.isEmpty || _busyNodeId != null) return;
    if (confirm) {
      final ok = await confirmAction(
        context,
        title: confirmTitle ?? 'تأكيد التنفيذ',
        message: confirmMessage ?? 'هل تريد تنفيذ الأمر على ${node['name']}؟',
        confirmLabel: 'تنفيذ الآن',
        destructive: action == 'reboot_now',
      );
      if (!ok || !mounted) return;
    }

    final sched = node['schedule'] is Map ? Map<String, dynamic>.from(node['schedule'] as Map) : const <String, dynamic>{};
    final deviceOs = '${sched['deviceOs'] ?? 'airos'}';

    setState(() => _busyNodeId = nodeId);
    try {
      final res = await ApiClient.instance.post(
        _endpoint,
        data: {
          'action': action,
          'nodeId': nodeId,
          'deviceOs': deviceOs,
          if (confirm) 'confirmed': true,
        },
      );
      if (!mounted) return;
      final map = res is Map ? Map<String, dynamic>.from(res) : const <String, dynamic>{};
      final backupContent = map['content'] is String ? map['content'] as String : (map['backupText'] is String ? map['backupText'] as String : null);
      if (action == 'backup_config' && backupContent != null) {
        await _showBackupSheet(
          '${node['name'] ?? 'انتينا'}',
          '${map['filename'] ?? map['backupFilename'] ?? 'backup.cfg'}',
          backupContent,
        );
      } else {
        _toast('${map['message'] ?? 'تم تنفيذ الأمر بنجاح.'}');
      }
      await _load();
    } on ApiException catch (e) {
      _toast(e.message, error: true);
    } catch (_) {
      _toast('تعذر الاتصال بالخادم لتنفيذ الأمر.', error: true);
    } finally {
      if (mounted) setState(() => _busyNodeId = null);
    }
  }

  Future<void> _toggleSchedule(
    Map<String, dynamic> node, {
    required bool enabled,
    required bool watchdogEnabled,
  }) async {
    final nodeId = '${node['id'] ?? ''}';
    if (nodeId.isEmpty || _busyNodeId != null) return;
    final sched = node['schedule'] is Map ? Map<String, dynamic>.from(node['schedule'] as Map) : const <String, dynamic>{};
    setState(() => _busyNodeId = nodeId);
    try {
      await ApiClient.instance.post(
        _endpoint,
        data: {
          'action': 'set_reboot_schedule',
          'nodeId': nodeId,
          'enabled': enabled,
          'watchdogEnabled': watchdogEnabled,
          'intervalDays': (sched['intervalDays'] as num?)?.toInt() ?? 7,
          'preferredHour': (sched['preferredHour'] as num?)?.toInt() ?? 4,
          'deviceOs': '${sched['deviceOs'] ?? 'airos'}',
        },
      );
      _toast('تم تحديث إعدادات الجدولة والحارس التلقائي.');
      await _load();
    } on ApiException catch (e) {
      _toast(e.message, error: true);
    } finally {
      if (mounted) setState(() => _busyNodeId = null);
    }
  }

  Future<void> _showBackupSheet(String name, String filename, String content) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      'النسخة الاحتياطية — $name ($filename)',
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                    ),
                  ),
                  IconButton(
                    tooltip: 'نسخ الإعدادات',
                    icon: const Icon(Icons.copy_rounded),
                    onPressed: () {
                      Clipboard.setData(ClipboardData(text: content));
                      Navigator.pop(ctx);
                      _toast('تم نسخ ملف الإعدادات إلى الحافظة.');
                    },
                  ),
                ],
              ),
              const SizedBox(height: 8),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 320),
                child: SingleChildScrollView(
                  child: SelectableText(
                    content,
                    style: const TextStyle(fontFamily: 'monospace', fontSize: 11),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  (String, Color) _healthBadge(BuildContext context, Map<String, dynamic> node) {
    final h = node['health'] is Map ? Map<String, dynamic>.from(node['health'] as Map) : const <String, dynamic>{};
    final level = '${h['level'] ?? 'unknown'}';
    final label = '${h['label'] ?? 'غير معروف'}';
    switch (level) {
      case 'healthy':
        return (label, context.tone(Tone.success));
      case 'warning':
        return (label, context.tone(Tone.warning));
      case 'critical':
      case 'offline':
        return (label, context.tone(Tone.danger));
      default:
        return (label, context.colors.onSurfaceVariant);
    }
  }

  @override
  Widget build(BuildContext context) {
    final needle = _search.trim().toLowerCase();
    final filtered = needle.isEmpty
        ? _items
        : _items.where((n) {
            final hay = '${n['name'] ?? ''} ${n['address'] ?? ''} ${n['routerName'] ?? ''}'.toLowerCase();
            return hay.contains(needle);
          }).toList();

    return Scaffold(
      appBar: AppBar(
        title: const Text('خدمات الانتينات السريعة'),
        actions: [
          IconButton(
            tooltip: 'تحديث',
            onPressed: _loading ? null : _load,
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
            child: TextField(
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search_rounded),
                hintText: 'بحث باسم الانتينا أو IP أو الراوتر...',
                isDense: true,
              ),
              onChanged: (v) => setState(() => _search = v),
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(_error!, textAlign: TextAlign.center),
                              const SizedBox(height: 12),
                              FilledButton(onPressed: _load, child: const Text('إعادة المحاولة')),
                            ],
                          ),
                        ),
                      )
                    : filtered.isEmpty
                        ? const Center(child: Text('لا توجد انتينات مطابقة حالياً.'))
                        : RefreshIndicator(
                            onRefresh: _load,
                            child: ListView.separated(
                              padding: const EdgeInsets.fromLTRB(12, 6, 12, 24),
                              itemCount: filtered.length,
                              separatorBuilder: (_, __) => const SizedBox(height: 8),
                              itemBuilder: (context, i) {
                                final node = filtered[i];
                                final nodeId = '${node['id'] ?? ''}';
                                final busy = _busyNodeId == nodeId;
                                final (healthLabel, healthColor) = _healthBadge(context, node);
                                final sched = node['schedule'] is Map
                                    ? Map<String, dynamic>.from(node['schedule'] as Map)
                                    : const <String, dynamic>{};
                                final schedEnabled = sched['enabled'] == true;
                                final watchdogEnabled = sched['watchdogEnabled'] == true;

                                return Card(
                                  child: Padding(
                                    padding: const EdgeInsets.all(12),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Row(
                                          children: [
                                            Expanded(
                                              child: Column(
                                                crossAxisAlignment: CrossAxisAlignment.start,
                                                children: [
                                                  Text(
                                                    '${node['name'] ?? 'انتينا'}',
                                                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                                                  ),
                                                  Text(
                                                    '${node['address'] ?? '—'} · ${node['routerName'] ?? '—'}',
                                                    style: TextStyle(fontSize: 12, color: context.colors.onSurfaceVariant),
                                                  ),
                                                ],
                                              ),
                                            ),
                                            Container(
                                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                                              decoration: BoxDecoration(
                                                color: healthColor.withValues(alpha: 0.14),
                                                borderRadius: BorderRadius.circular(20),
                                              ),
                                              child: Text(
                                                healthLabel,
                                                style: TextStyle(color: healthColor, fontSize: 11, fontWeight: FontWeight.w700),
                                              ),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 8),
                                        Wrap(
                                          spacing: 12,
                                          runSpacing: 4,
                                          children: [
                                            Text('الإشارة: ${node['signal'] ?? '—'} dBm', style: const TextStyle(fontSize: 12)),
                                            Text('CCQ: ${node['ccq'] ?? '—'}%', style: const TextStyle(fontSize: 12)),
                                            Text('المتصلين: ${node['clientsCount'] ?? '—'}', style: const TextStyle(fontSize: 12)),
                                            Text('البنج: ${node['latencyMs'] ?? '—'} ms', style: const TextStyle(fontSize: 12)),
                                          ],
                                        ),
                                        const SizedBox(height: 10),
                                        Wrap(
                                          spacing: 8,
                                          runSpacing: 8,
                                          children: [
                                            OutlinedButton.icon(
                                              onPressed: busy ? null : () => _runAction(node, 'quick_check'),
                                              icon: const Icon(Icons.network_check_rounded, size: 16),
                                              label: const Text('فحص سريع'),
                                            ),
                                            OutlinedButton.icon(
                                              onPressed: busy
                                                  ? null
                                                  : () => _runAction(
                                                        node,
                                                        'wireless_reset',
                                                        confirm: true,
                                                        confirmTitle: 'إعادة تشغيل الوايرلس',
                                                        confirmMessage: 'سيتم إنعاش واجهة الوايرلس لـ ${node['name']} لثوانٍ معدودة.',
                                                      ),
                                              icon: const Icon(Icons.wifi_protected_setup_rounded, size: 16),
                                              label: const Text('إنعاش الوايرلس'),
                                            ),
                                            OutlinedButton.icon(
                                              onPressed: busy
                                                  ? null
                                                  : () => _runAction(
                                                        node,
                                                        'reboot_now',
                                                        confirm: true,
                                                        confirmTitle: 'إعادة تشغيل الانتينا',
                                                        confirmMessage: 'هل أنت متأكد من إعادة تشغيل ${node['name']} (${node['address']}) الآن؟',
                                                      ),
                                              icon: const Icon(Icons.restart_alt_rounded, size: 16),
                                              label: const Text('إعادة تشغيل'),
                                            ),
                                            OutlinedButton.icon(
                                              onPressed: busy ? null : () => _runAction(node, 'backup_config'),
                                              icon: const Icon(Icons.download_rounded, size: 16),
                                              label: const Text('نسخة احتياطية'),
                                            ),
                                          ],
                                        ),
                                        const Divider(height: 18),
                                        Row(
                                          children: [
                                            Expanded(
                                              child: SwitchListTile(
                                                dense: true,
                                                contentPadding: EdgeInsets.zero,
                                                title: const Text('جدولة أسبوعية', style: TextStyle(fontSize: 12)),
                                                value: schedEnabled,
                                                onChanged: busy
                                                    ? null
                                                    : (v) => _toggleSchedule(node, enabled: v, watchdogEnabled: watchdogEnabled),
                                              ),
                                            ),
                                            Expanded(
                                              child: SwitchListTile(
                                                dense: true,
                                                contentPadding: EdgeInsets.zero,
                                                title: const Text('حارس تلقائي 24س', style: TextStyle(fontSize: 12)),
                                                value: watchdogEnabled,
                                                onChanged: busy
                                                    ? null
                                                    : (v) => _toggleSchedule(node, enabled: schedEnabled, watchdogEnabled: v),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ],
                                    ),
                                  ),
                                );
                              },
                            ),
                          ),
          ),
        ],
      ),
    );
  }
}
