import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/api_client.dart';
import '../auth/auth_provider.dart';
import 'starlink_portal_webview_screen.dart';

const _profilesPath = '/api/network/starlink/profiles';

class StarlinkProfilesScreen extends StatefulWidget {
  const StarlinkProfilesScreen({super.key});

  @override
  State<StarlinkProfilesScreen> createState() => _StarlinkProfilesScreenState();
}

class _StarlinkProfilesScreenState extends State<StarlinkProfilesScreen> {
  final _searchCtrl = TextEditingController();
  String _statusTab = 'ALL';
  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _profiles = [];
  List<Map<String, dynamic>> _contacts = [];
  Map<String, int> _counts = {'all': 0, 'paid': 0, 'overdue': 0, 'unknown': 0, 'needsUpdate': 0};
  final Set<String> _selected = {};
  String? _lastActiveProfileId;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await ApiClient.instance.get(_profilesPath);
      if (!mounted) return;
      if (res is Map<String, dynamic> && res['success'] == true) {
        final rawProfiles = (res['profiles'] as List? ?? [])
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList();
        final rawContacts = (res['contacts'] as List? ?? [])
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList();
        final rawCounts = res['counts'] is Map ? Map<String, dynamic>.from(res['counts'] as Map) : {};
        setState(() {
          _profiles = rawProfiles;
          _contacts = rawContacts;
          _counts = {
            'all': (rawCounts['all'] as num?)?.toInt() ?? rawProfiles.length,
            'paid': (rawCounts['paid'] as num?)?.toInt() ?? 0,
            'overdue': (rawCounts['overdue'] as num?)?.toInt() ?? 0,
            'unknown': (rawCounts['unknown'] as num?)?.toInt() ?? 0,
            'needsUpdate': (rawCounts['needsUpdate'] as num?)?.toInt() ?? 0,
          };
          _loading = false;
        });
      } else {
        setState(() {
          _error = 'تعذّر تحميل ملفات ستارلينك.';
          _loading = false;
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e is ApiException ? e.message : 'تعذّر الاتصال بالخادم.';
        _loading = false;
      });
    }
  }

  Future<void> _openInAppPortal(Map<String, dynamic> profile, {bool clearCookies = true}) async {
    if (profile['syncMode'] == 'ENTERPRISE_API') {
      try {
        await ApiClient.instance.patch('$_profilesPath/${profile['id']}', data: {'action': 'sync_enterprise'});
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(backgroundColor: Colors.teal, content: Text('تمت المزامنة عبر Starlink Enterprise API.')),
          );
          await _load();
        }
        return;
      } catch (_) {}
    }
    final profileId = profile['id']?.toString();
    final shouldClear = clearCookies && _lastActiveProfileId != null && _lastActiveProfileId != profileId;
    _lastActiveProfileId = profileId;
    final synced = await Navigator.of(context).push<bool>(
      MaterialPageRoute<bool>(
        builder: (_) => StarlinkPortalWebViewScreen(
          profile: profile,
          clearCookiesOnStart: shouldClear,
        ),
      ),
    );
    if (synced == true && mounted) {
      await _load();
    }
  }

  Future<void> _openUrl(String url) async {
    final uri = Uri.tryParse(url);
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  Future<void> _showAddDialog() async {
    final nameCtrl = TextEditingController();
    final phoneCtrl = TextEditingController();
    bool saving = false;

    final created = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Text('إضافة ملف ستارلينك'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextField(
                  controller: nameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'الاسم',
                    prefixIcon: Icon(Icons.edit_rounded),
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: phoneCtrl,
                        keyboardType: TextInputType.phone,
                        decoration: const InputDecoration(
                          labelText: 'رقم الهاتف',
                          prefixIcon: Icon(Icons.phone_rounded),
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton.icon(
                      onPressed: _contacts.isEmpty
                          ? null
                          : () async {
                              final picked = await _pickContact();
                              if (picked != null) {
                                phoneCtrl.text = picked;
                              }
                            },
                      icon: const Icon(Icons.search_rounded, size: 18),
                      label: const Text('اختر'),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                const Text(
                  'ملاحظة: إذا تركت رقم الهاتف فارغًا سيتم أخذه من حساب ستارلينك.',
                  style: TextStyle(fontSize: 12, color: Colors.black54),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: saving ? null : () => Navigator.pop(ctx),
              child: const Text('إلغاء'),
            ),
            FilledButton(
              onPressed: saving
                  ? null
                  : () async {
                      if (nameCtrl.text.trim().isEmpty) return;
                      setDialogState(() => saving = true);
                      try {
                        final res = await ApiClient.instance.post(_profilesPath, data: {
                          'name': nameCtrl.text.trim(),
                          if (phoneCtrl.text.trim().isNotEmpty) 'phone': phoneCtrl.text.trim(),
                        });
                        if (ctx.mounted && res is Map<String, dynamic> && res['success'] == true) {
                          Navigator.pop(ctx, Map<String, dynamic>.from(res['profile'] as Map));
                        }
                      } catch (_) {
                        setDialogState(() => saving = false);
                      }
                    },
              child: const Text('إضافة'),
            ),
          ],
        ),
      ),
    );

    nameCtrl.dispose();
    phoneCtrl.dispose();

    if (created != null && mounted) {
      await _load();
      await _openInAppPortal(created, clearCookies: true);
    }
  }

  Future<String?> _pickContact() async {
    return showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(
        child: ListView.separated(
          padding: const EdgeInsets.all(12),
          itemCount: _contacts.length,
          separatorBuilder: (_, _) => const Divider(height: 1),
          itemBuilder: (_, i) {
            final c = _contacts[i];
            return ListTile(
              title: Text((c['name'] ?? '').toString()),
              subtitle: Text((c['phone'] ?? '').toString()),
              onTap: () => Navigator.pop(ctx, (c['phone'] ?? '').toString()),
            );
          },
        ),
      ),
    );
  }

  Future<void> _showSyncDialog(Map<String, dynamic> profile) async {
    if (!mounted) return;
    final pasteCtrl = TextEditingController();
    final balanceCtrl = TextEditingController(
      text: profile['balanceDue'] != null ? profile['balanceDue'].toString() : '',
    );
    String status = (profile['billingStatus'] ?? 'UNKNOWN').toString();
    bool saving = false;
    String? saveError;

    final updated = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: Text('تحديث · ${profile['name']}'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FilledButton.icon(
                  onPressed: () => _openUrl('https://www.starlink.com/account/home'),
                  icon: const Icon(Icons.open_in_browser_rounded),
                  label: const Text('فتح حساب ستارلينك'),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: pasteCtrl,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    labelText: 'لصق نص صفحة Home (استخراج تلقائي)',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: ['PAID', 'OVERDUE', 'UNKNOWN'].contains(status) ? status : 'UNKNOWN',
                  decoration: const InputDecoration(labelText: 'الحالة اليدوية', border: OutlineInputBorder()),
                  items: const [
                    DropdownMenuItem(value: 'UNKNOWN', child: Text('غير معروف')),
                    DropdownMenuItem(value: 'PAID', child: Text('مدفوع')),
                    DropdownMenuItem(value: 'OVERDUE', child: Text('متأخر')),
                  ],
                  onChanged: (v) => setDialogState(() => status = v ?? 'UNKNOWN'),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: balanceCtrl,
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  decoration: const InputDecoration(
                    labelText: 'المبلغ المستحق (اختياري)',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (saveError != null)
                  Text(saveError!, style: TextStyle(color: Theme.of(ctx).colorScheme.error)),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: saving ? null : () => Navigator.pop(ctx, false), child: const Text('إلغاء')),
            FilledButton(
              onPressed: saving
                  ? null
                  : () async {
                      setDialogState(() => saving = true);
                      try {
                        final hasPaste = pasteCtrl.text.trim().isNotEmpty;
                        final amount = balanceCtrl.text.trim();
                        final balance = double.tryParse(amount);
                        if (!hasPaste && amount.isNotEmpty &&
                            (balance == null || !balance.isFinite || balance < 0 || balance > 9999999)) {
                          if (ctx.mounted) {
                            setDialogState(() {
                              saving = false;
                              saveError = 'أدخل مبلغًا صحيحًا بين 0 و9999999.';
                            });
                          }
                          return;
                        }
                        final payload = hasPaste
                            ? {'action': 'sync_snapshot', 'rawText': pasteCtrl.text}
                            : {
                                'action': 'update',
                                'billingStatus': status,
                                if (amount.isNotEmpty) 'balanceDue': balance,
                              };
                        await ApiClient.instance.patch('$_profilesPath/${profile['id']}', data: payload);
                        if (ctx.mounted) Navigator.pop(ctx, true);
                      } catch (_) {
                        if (ctx.mounted) {
                          setDialogState(() {
                            saving = false;
                            saveError = 'تعذّر حفظ التحديث. راجع البيانات وأعد المحاولة.';
                          });
                        }
                      }
                    },
              child: const Text('حفظ'),
            ),
          ],
        ),
      ),
    );

    pasteCtrl.dispose();
    balanceCtrl.dispose();
    if (updated == true && mounted) {
      await _load();
    }
  }

  void _showOptions(Map<String, dynamic> profile, bool canEdit) {
    final wa = profile['whatsappUrl']?.toString();
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            if (canEdit)
              ListTile(
                leading: const Icon(Icons.open_in_browser_rounded, color: Colors.teal),
                title: const Text('فتح حساب ستارلينك والتحديث'),
                onTap: () {
                  Navigator.pop(ctx);
                  _openInAppPortal(profile, clearCookies: true);
                },
              ),
            if (canEdit && profile['syncMode'] != 'ENTERPRISE_API')
              ListTile(
                leading: const Icon(Icons.edit_note_rounded),
                title: const Text('تحديث بيانات الفوترة يدويًا'),
                onTap: () {
                  Navigator.pop(ctx);
                  _showSyncDialog(profile);
                },
              ),
            if (wa != null && wa.isNotEmpty)
              ListTile(
                leading: const Icon(Icons.chat_rounded, color: Colors.green),
                title: const Text('مراسلة واتساب'),
                onTap: () {
                  Navigator.pop(ctx);
                  _openUrl(wa);
                },
              ),
            ListTile(
              leading: const Icon(Icons.credit_card_rounded, color: Colors.blue),
              title: const Text('تغيير البطاقة الائتمانية / الفوترة'),
              onTap: () {
                Navigator.pop(ctx);
                _openUrl('https://www.starlink.com/account/billing');
              },
            ),
            if (canEdit)
              ListTile(
                leading: const Icon(Icons.logout_rounded, color: Colors.orange),
                title: const Text('تسجيل خروج'),
                onTap: () async {
                  Navigator.pop(ctx);
                  await ApiClient.instance.patch('$_profilesPath/${profile['id']}', data: {'action': 'sign_out'});
                  await _load();
                },
              ),
            if (canEdit)
              ListTile(
                leading: const Icon(Icons.delete_outline_rounded, color: Colors.red),
                title: const Text('حذف الملف'),
                onTap: () async {
                  Navigator.pop(ctx);
                  final confirmed = await showDialog<bool>(
                    context: context,
                    builder: (dCtx) => AlertDialog(
                      title: const Text('تأكيد حذف الملف'),
                      content: Text('هل تريد حذف ملف «${profile['name']}» نهائيًا؟'),
                      actions: [
                        TextButton(onPressed: () => Navigator.pop(dCtx, false), child: const Text('إلغاء')),
                        FilledButton(
                          style: FilledButton.styleFrom(backgroundColor: Colors.red),
                          onPressed: () => Navigator.pop(dCtx, true),
                          child: const Text('حذف'),
                        ),
                      ],
                    ),
                  );
                  if (confirmed == true) {
                    await ApiClient.instance.delete('$_profilesPath/${profile['id']}');
                    await _load();
                  }
                },
              ),
          ],
        ),
      ),
    );
  }

  String _statusLabel(String s) {
    switch (s) {
      case 'PAID':
        return 'مدفوع';
      case 'OVERDUE':
        return 'متأخر';
      default:
        return 'غير معروف';
    }
  }

  Color _statusColor(String s) {
    switch (s) {
      case 'PAID':
        return Colors.teal;
      case 'OVERDUE':
        return Colors.red;
      default:
        return Colors.grey;
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AuthProvider>().user;
    final canEdit = user?.can('network.edit') ?? false;
    final q = _searchCtrl.text.trim().toLowerCase();
    final filtered = _profiles.where((p) {
      if (_statusTab != 'ALL' && p['billingStatus'] != _statusTab) return false;
      if (q.isEmpty) return true;
      return (p['name'] ?? '').toString().toLowerCase().contains(q) ||
          (p['phone'] ?? '').toString().toLowerCase().contains(q) ||
          (p['accountNumber'] ?? '').toString().toLowerCase().contains(q);
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: const Text('حسابات ستارلينك'),
        actions: [
          IconButton(onPressed: _load, icon: const Icon(Icons.refresh_rounded)),
        ],
      ),
      floatingActionButton: canEdit
          ? FloatingActionButton(
              backgroundColor: Colors.teal.shade700,
              foregroundColor: Colors.white,
              onPressed: _showAddDialog,
              child: const Icon(Icons.add_rounded),
            )
          : null,
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: _load,
          child: ListView(
            padding: const EdgeInsets.all(12),
            children: [
              if ((_counts['needsUpdate'] ?? 0) > 0 && canEdit)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: FilledButton(
                    style: FilledButton.styleFrom(
                      backgroundColor: Colors.teal.shade700,
                      shape: const StadiumBorder(),
                      padding: const EdgeInsets.symmetric(vertical: 12),
                    ),
                    onPressed: () {
                      final next = _profiles.firstWhere(
                        (p) => p['needsUpdate'] == true,
                        orElse: () => _profiles.first,
                      );
                      _openInAppPortal(next, clearCookies: true);
                    },
                    child: Text('يوجد ${_counts['needsUpdate']} ملف يحتاج إلى تحديث، اضغط هنا للبدء'),
                  ),
                ),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                children: [
                  ChoiceChip(
                    label: Text('الكل (${_counts['all']})'),
                    selected: _statusTab == 'ALL',
                    onSelected: (_) => setState(() => _statusTab = 'ALL'),
                  ),
                  ChoiceChip(
                    label: Text('مدفوع (${_counts['paid']})'),
                    selected: _statusTab == 'PAID',
                    onSelected: (_) => setState(() => _statusTab = 'PAID'),
                  ),
                  ChoiceChip(
                    label: Text('متأخر (${_counts['overdue']})'),
                    selected: _statusTab == 'OVERDUE',
                    onSelected: (_) => setState(() => _statusTab = 'OVERDUE'),
                  ),
                  ChoiceChip(
                    label: Text('غير معروف (${_counts['unknown']})'),
                    selected: _statusTab == 'UNKNOWN',
                    onSelected: (_) => setState(() => _statusTab = 'UNKNOWN'),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _searchCtrl,
                decoration: const InputDecoration(
                  prefixIcon: Icon(Icons.search_rounded),
                  hintText: 'بحث بالاسم أو الهاتف أو ACC...',
                  border: OutlineInputBorder(),
                  isDense: true,
                ),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 12),
              if (_loading)
                const LinearProgressIndicator()
              else if (_error != null)
                Text(_error!, style: const TextStyle(color: Colors.red))
              else if (filtered.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(24),
                  child: Center(child: Text('لا توجد ملفات ستارلينك مطابقة.')),
                )
              else
                for (final p in filtered)
                  Card(
                    margin: const EdgeInsets.only(bottom: 10),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        children: [
                          Row(
                            children: [
                              Checkbox(
                                value: _selected.contains(p['id']),
                                onChanged: (v) => setState(() {
                                  final id = p['id'].toString();
                                  if (v == true) {
                                    _selected.add(id);
                                  } else {
                                    _selected.remove(id);
                                  }
                                }),
                              ),
                              Expanded(
                                child: Text(
                                  (p['name'] ?? '').toString(),
                                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15),
                                ),
                              ),
                              if (canEdit)
                                IconButton(
                                  icon: const Icon(Icons.refresh_rounded, size: 20),
                                  onPressed: () => _openInAppPortal(p, clearCookies: true),
                                ),
                              Chip(
                                label: Text(_statusLabel((p['billingStatus'] ?? 'UNKNOWN').toString())),
                                backgroundColor: _statusColor((p['billingStatus'] ?? 'UNKNOWN').toString())
                                    .withValues(alpha: 0.14),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    'تاريخ الاستحقاق: ${p['dueDate'] != null ? p['dueDate'].toString().substring(0, 10) : '-'}',
                                    style: const TextStyle(fontSize: 12),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    (p['phone'] ?? '—').toString(),
                                    style: const TextStyle(fontWeight: FontWeight.w600),
                                  ),
                                  if (p['accountNumber'] != null)
                                    Text(
                                      p['accountNumber'].toString(),
                                      style: const TextStyle(fontSize: 11, color: Colors.black54),
                                    ),
                                ],
                              ),
                              Column(
                                children: [
                                  Text(
                                    (p['formattedAmount'] ?? '—').toString(),
                                    style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                                  ),
                                  const SizedBox(height: 6),
                                  SizedBox(
                                    width: 56,
                                    height: 56,
                                    child: Stack(
                                      alignment: Alignment.center,
                                      children: [
                                        CircularProgressIndicator(
                                          value: p['billingStatus'] == 'UNKNOWN' ? 0.0 : 1.0,
                                          strokeWidth: 5,
                                          color: _statusColor((p['billingStatus'] ?? 'UNKNOWN').toString()),
                                          backgroundColor: Colors.grey.shade300,
                                        ),
                                        Text(
                                          _statusLabel((p['billingStatus'] ?? 'UNKNOWN').toString()),
                                          style: const TextStyle(fontSize: 10, fontWeight: FontWeight.w600),
                                          textAlign: TextAlign.center,
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                          const Divider(height: 18),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                p['lastSyncedAt'] != null
                                    ? 'آخر تحديث: ${p['lastSyncedAt'].toString().substring(0, 10)}'
                                    : 'لم يُحدَّث بعد',
                                style: const TextStyle(fontSize: 12, color: Colors.black54),
                              ),
                              TextButton(
                                onPressed: () => _showOptions(p, canEdit),
                                child: const Text('خيارات'),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ),
            ],
          ),
        ),
      ),
    );
  }
}
