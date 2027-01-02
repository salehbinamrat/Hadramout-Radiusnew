import 'package:flutter/material.dart';
import '../../core/api/api_client.dart';

const _techEndpoint = '/api/technician/antennas/quick-services';

/// تبويب صيانة وخدمات الانتينات السريعة لتطبيق الفني الميداني (ضمن نطاق راوترات الفني فقط).
class TechnicianAntennasTab extends StatefulWidget {
  const TechnicianAntennasTab({super.key});

  @override
  State<TechnicianAntennasTab> createState() => _TechnicianAntennasTabState();
}

class _TechnicianAntennasTabState extends State<TechnicianAntennasTab>
    with AutomaticKeepAliveClientMixin {
  bool _loading = true;
  String? _error;
  String _search = '';
  List<Map<String, dynamic>> _items = const [];

  @override
  bool get wantKeepAlive => true;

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
      final res = await ApiClient.instance.get(_techEndpoint);
      final raw = res is Map ? res['items'] : null;
      final list = raw is List
          ? raw
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList()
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
      if (mounted)
        setState(() {
          _items = [];
          _loading = false;
          _error = 'تعذّر تحميل الانتينات';
        });
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    const states = {
      'ONLINE': 'متصل',
      'BLOCKED': 'محظور',
      'DEGRADED': 'إدارة غير مؤكدة',
      'OFFLINE': 'غير متصل',
      'UNKNOWN': 'تعذر التحقق',
      'REBOOTING': 'جارٍ إعادة التشغيل',
    };
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(12),
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          TextField(
            decoration: const InputDecoration(
              labelText: 'اسم الانتينا أو IP أو المنطقة',
            ),
            onChanged: (s) => setState(() => _search = s.toLowerCase()),
          ),
          if (_loading) const LinearProgressIndicator(),
          if (_error != null) Text(_error!),
          if (!_loading && _items.isEmpty)
            const Text('لا توجد انتينات متاحة ضمن نطاقك'),
          for (final n in _items.where(
            (r) => [
              r['name'],
              r['address'],
              r['area'],
            ].join(' ').toLowerCase().contains(_search),
          ))
            Card(
              child: ListTile(
                leading: const Icon(Icons.cell_tower),
                title: Text(n['name']),
                subtitle: Text(
                  [
                    n['address'],
                    n['area'],
                    states[n['state']],
                    n['detail'],
                    if (n['linked'] != null)
                      n['linked'] == true ? 'الربط قائم' : 'الربط منقطع',
                    if (n['signal'] != null) "${n['signal']} dBm",
                    if (n['at'] != null)
                      "آخر فحص ${DateTime.fromMillisecondsSinceEpoch(n['at'])}",
                  ].whereType<String>().join(' · '),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
