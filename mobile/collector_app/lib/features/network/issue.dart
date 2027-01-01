import 'dart:math';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:printing/printing.dart';
import '../../core/api/api_client.dart';

class IssuePanel extends StatefulWidget {
  const IssuePanel({super.key, required this.token, required this.rights});
  final String token;
  final Map rights;
  @override
  State<IssuePanel> createState() => _IssueState();
}

class _IssueState extends State<IssuePanel> {
  String kind = 'routers', query = '', count = '1';
  String? profile, error;
  final ids = <String>{};
  Map? options, preview;
  Map<String, dynamic>? request;
  bool busy = false, done = false, split = false;
  final printed = <String>{};
  final quantities = <String, String>{};
  List batches = [];
  bool get independent => split && kind != 'owner';

  Future<void> run(String action, [String? batchCode]) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    Future<dynamic> call(Object data) =>
        ApiClient.instance.manager(action, data, widget.token);
    try {
      if (action == 'options') {
        options = await call({});
      } else if (action == 'preview') {
        final total = int.tryParse(count);
        if (total == null ||
            total < 1 ||
            total > 2000 ||
            profile == null ||
            (kind != 'owner' && ids.isEmpty)) {
          error = 'اختر الباقة والوجهات وحدد كمية من 1 إلى 2000.';
          return;
        }
        final lines = [
          for (final id in ids)
            {'id': id, 'total': int.tryParse(quantities[id] ?? count) ?? 0},
        ];
        if (independent &&
            (ids.length < 2 ||
                ids.length > 64 ||
                lines.any((l) => (l['total'] as int) < 1) ||
                lines.fold<int>(0, (sum, l) => sum + (l['total'] as int)) >
                    2000)) {
          error =
              'اختر من وجهتين إلى 64 وجهة وحدد كمية موجبة لكل وجهة بإجمالي لا يتجاوز 2000.';
          return;
        }
        final data = <String, dynamic>{
          'profileId': profile,
          if (independent) ...{
            'kind': kind,
            'lines': lines,
          } else ...{
            'total': total,
            'intent': {'kind': kind, 'ids': ids.toList()},
          },
        };
        preview = await ApiClient.instance.manager(
          independent ? 'previewSplit' : 'preview',
          data,
          widget.token,
        );
        final random = Random.secure();
        final suffix = List.generate(
          12,
          (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
        ).join();
        request = {
          ...data,
          'digest': preview!['digest'],
          'batchCode': 'BATCH-$suffix',
          if (!independent) 'part': 1,
        };
      } else if (action == 'issue') {
        final output = await ApiClient.instance.manager(
          independent ? 'issueSplit' : 'issue',
          request!,
          widget.token,
        );
        batches = independent
            ? output['batches']
            : [
                {
                  'batchCode': request!['batchCode'],
                  'label': preview!['label'],
                },
              ];
        done = true;
      } else if (action == 'pdf' && batchCode != null) {
        final bytes = await call({
          'batchCode': batchCode,
          'reprint': printed.contains(batchCode),
        });
        if (!mounted) return;
        printed.add(batchCode);
        await Printing.layoutPdf(
          onLayout: (_) async =>
              Uint8List.fromList(List<int>.from(bytes as List)),
        );
      }
    } catch (_) {
      error =
          'تعذّر تأكيد النتيجة. راجع الصلاحية والاتصال وأعد محاولة الدفعة نفسها.';
    } finally {
      if (mounted)
        setState(() {
          busy = false;
        });
    }
  }

  @override
  Widget build(BuildContext context) {
    final sites = options?['sites'] ?? [];
    final targets = <String, String>{
      for (final s in sites)
        if (kind == 'networks')
          s['networkId']: s['network']
        else
          s['id']:
              "${s['network']} · ${s['name']}${s['linked'] == true ? '' : ' · بانتظار الربط'}",
    };
    return AbsorbPointer(
      absorbing: busy,
      child: Column(
        children: [
          if (busy) const LinearProgressIndicator(),
          if (error != null) Text(error!),
          if (options == null)
            FilledButton(
              onPressed: () => run('options'),
              child: const Text('تحميل الباقات والوجهات'),
            )
          else if (preview == null) ...[
            DropdownButtonFormField<String>(
              initialValue: profile,
              isExpanded: true,
              hint: const Text('اختر الباقة'),
              items: [
                for (final p in options!['profiles'])
                  DropdownMenuItem<String>(
                    value: p['id'],
                    child: Text(p['name']),
                  ),
              ],
              onChanged: (v) => setState(() {
                profile = v;
              }),
            ),
            TextFormField(
              initialValue: count,
              keyboardType: TextInputType.number,
              onChanged: (v) => setState(() {
                count = v;
              }),
              decoration: const InputDecoration(labelText: 'الكمية'),
            ),
            const Text('أين يعمل الكرت؟'),
            DropdownButtonFormField<String>(
              initialValue: kind,
              isExpanded: true,
              items: [
                const DropdownMenuItem(
                  value: 'routers',
                  child: Text('راوتر واحد أو راوترات محددة'),
                ),
                const DropdownMenuItem(
                  value: 'networks',
                  child: Text('شبكة واحدة أو شبكات محددة'),
                ),
                if (widget.rights.containsKey('vouchers.owner'))
                  const DropdownMenuItem(
                    value: 'owner',
                    child: Text('جميع الشبكات المصرّح لي بها'),
                  ),
              ],
              onChanged: (v) => setState(() {
                kind = v!;
                quantities.clear();
                ids.clear();
                query = '';
              }),
            ),
            if (kind != 'owner' &&
                widget.rights.containsKey('vouchers.independent'))
              SwitchListTile(
                title: const Text('دفعات مستقلة لكل وجهة'),
                value: split,
                onChanged: (v) => setState(() {
                  split = v;
                }),
              ),
            if (kind != 'owner') ...[
              TextField(
                key: ValueKey(kind),
                onChanged: (v) => setState(() {
                  query = v;
                }),
                decoration: const InputDecoration(labelText: 'بحث في الوجهات'),
              ),
              for (final s in targets.entries.where(
                (e) => e.value.contains(query),
              ))
                CheckboxListTile(
                  title: Text(s.value),
                  value: ids.contains(s.key),
                  onChanged: (v) => setState(() {
                    if (v == true) {
                      ids.add(s.key);
                    } else {
                      ids.remove(s.key);
                    }
                  }),
                ),
            ],
            if (independent)
              for (final id in ids)
                TextFormField(
                  key: ValueKey((id, count)),
                  initialValue: quantities[id] ?? count,
                  keyboardType: TextInputType.number,
                  onChanged: (value) => quantities[id] = value,
                  decoration: InputDecoration(labelText: 'كمية ${targets[id]}'),
                ),
            FilledButton(
              onPressed: () => run('preview'),
              child: const Text('معاينة النطاق'),
            ),
          ] else ...[
            if (independent) ...[
              for (final l in preview!['lines'])
                Text("${l['label']} · ${l['total']}"),
              Text("الإجمالي ${preview!['total']} كرتًا"),
            ] else
              Text("${preview!['label']} · $count كرتًا"),
            if (!done)
              FilledButton(
                onPressed: () => run('issue'),
                child: const Text('تأكيد الإصدار'),
              )
            else ...[
              for (final b in batches) ...[
                Text("${b['label']} · ${b['batchCode']}"),
                if ([
                  'vouchers.print',
                  'vouchers.codes',
                  'vouchers.qr',
                  if (printed.contains(b['batchCode'])) 'vouchers.reprint',
                ].every(widget.rights.containsKey))
                  FilledButton(
                    onPressed: () => run('pdf', b['batchCode']),
                    child: Text(
                      printed.contains(b['batchCode'])
                          ? 'إعادة الطباعة'
                          : 'طباعة PDF',
                    ),
                  ),
              ],
            ],
            TextButton(
              onPressed: () => setState(() {
                done = false;
                printed.clear();
                batches = [];
                request = null;
                preview = null;
                query = '';
              }),
              child: Text(done ? 'دفعة جديدة' : 'تعديل'),
            ),
          ],
        ],
      ),
    );
  }
}
