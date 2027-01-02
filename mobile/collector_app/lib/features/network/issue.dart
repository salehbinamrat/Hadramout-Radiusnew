import 'stock_parts.dart';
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

  final perDestination = <String,String>{};
  final pointIds = <String, String>{};
  bool stockOnly = false;
  int acknowledged = 0;

  @override
  void didUpdateWidget(IssuePanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.token == widget.token) return;
    options = preview = request = null;
    done = split = stockOnly = false;
    acknowledged = 0;
    error = profile = null;
    ids.clear();
    quantities.clear();
    perDestination.clear();
    pointIds.clear();
    batches = [];
    printed.clear();
    kind = 'routers';
    count = '1';
    query = '';
  }

  bool matches(dynamic p, [String? destination]) {
    if (p['targets']==null) return true;
    for(final s in options?['sites']??[]){
      if(s['linked']!=true)continue;
      final id = s[kind=='routers'?'id':'networkId'];
      if((destination == null ? kind=='owner'||ids.contains(id) : destination == id)&&
        !p['targets'].contains(s['id']))return false;
    }
    return true;
  }

  String? selected(String id) {
    final choice = perDestination[id] ?? profile;
    return options!['profiles'].any((p)=>p['id']==choice && matches(p,id)) ? choice : null;
  }

  // Point choices must be inside both the selected edition and this
  // line's granted destination. Ignore a stale selection on any scope edit.
  Map<String, String> points([String? line]) {
    final plan = line == null ? profile : selected(line);
    final result = <String, String>{};
    for (final p in options?['profiles'] ?? []) {
      if (p['id'] != plan || !matches(p, line)) continue;
      for (final site in options?['sites'] ?? []) {
        final key = site[kind == 'routers' ? 'id' : 'networkId'];
        if (site['linked'] != true || p['points'] is! List ||
            !(p['points'] as List).contains(site['id'])) continue;
        if (line == null ? kind != 'owner' && !ids.contains(key) : key != line) continue;
        result[site['id'] as String] = "${site['network']} · ${site['name']}";
      }
    }
    return result;
  }

  String? point([String? line]) {
    final value = pointIds[line ?? ''];
    return points(line).containsKey(value) ? value : null;
  }

  Widget pointChoice([String? line]) {
    final sites = points(line);
    if (sites.isEmpty) return const SizedBox.shrink();
    return DropdownButtonFormField<String>(
      key: ValueKey(('point', line, point(line), sites.keys.join(','))),
      initialValue: point(line) ?? '',
      decoration: const InputDecoration(labelText: 'تصميم نقطة البيع'),
      isExpanded: true,
      items: [
        const DropdownMenuItem(value: '', child: Text('تصميم الإصدار')),
        for (final site in sites.entries)
          DropdownMenuItem(value: site.key, child: Text(site.value)),
      ],
      onChanged: (v) => setState(() => pointIds[line ?? ''] = v ?? ''),
    );
  }

  void resume(Map receipt) {
    final payload = Map<String, dynamic>.from(receipt['payload'] as Map);
    setState(() {
      split = done = false;
      request = payload;
      preview = {...payload, 'label': receipt['label']};
      count = payload['total'].toString();
      acknowledged = receipt['issued'] as int;
      stockOnly = true;
      error = null;
    });
  }

  List get reviewed => independent ? preview!['lines'] as List : [preview!];
  bool get canPrepare => reviewed.any((l)=>l['print'] != null);

  Future<void> showPdf(String code, String token) async {
    final bytes = await ApiClient.instance.manager('pdf', {
      'batchCode': code,
      'reprint': printed.contains(code),
    }, token);
    if (!mounted || widget.token != token) return;
    printed.add(code);
    final file = Uint8List.fromList(List<int>.from(bytes as List));
    await Printing.layoutPdf(onLayout: (_) async => file);
  }

  Future<void> run(String action, [String? batchCode]) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    final token = widget.token;
    try {
      if (action == 'options') {
        final loaded = await ApiClient.instance.manager(action, {}, token);
        if (!mounted || widget.token != token) return;
        options = loaded;
      } else if (action == 'preview') {
        final total = int.tryParse(count);
        if (total == null ||
            total < 1 ||
            total > (independent ? 2000 : 25000) ||
            (!independent && (profile == null ||
            !options!['profiles'].any((p)=>p['id']==profile && matches(p)))) ||
            (kind != 'owner' && ids.isEmpty)) {
          error = independent ? 'اختر الوجهات وحدد كمية من 1 إلى 2000.'
              : 'حدد الباقة والوجهات وكمية حتى 25000. الطباعة المفوضة حتى 2000 كرت.';
          return;
        }
        final lines = [
          for (final id in ids)
            {'id': id, 'profileId': selected(id), if (point(id) != null) 'pointId': point(id), 'total': int.tryParse(quantities[id] ?? count) ?? 0},
        ];
        if (independent &&
            (ids.length < 2 ||
                ids.length > 64 ||
                lines.any((l) => l['profileId'] == null || (l['total'] as int) < 1) ||
                lines.fold<int>(0, (sum, l) => sum + (l['total'] as int)) >
                    2000)) {
          error =
              'اختر من وجهتين إلى 64 وجهة وحدد باقة وكمية موجبة لكل وجهة بإجمالي لا يتجاوز 2000.';
          return;
        }
        final data = <String, dynamic>{
          'profileId': independent ? lines.first['profileId'] : profile,
          if (independent) ...{
            'kind': kind,
            'lines': lines,
          } else ...{
            'total': total,
            'intent': {'kind': kind, 'ids': ids.toList()},
            if (point() != null) 'pointId': point(),
          },
        };
        final quote = await ApiClient.instance.manager(
          independent ? 'previewSplit' : 'preview',
          data,
          token,
        );
        if (!mounted || widget.token != token) return;
        if (quote is! Map || !RegExp(r'^BATCH-[0-9a-f]{24}$').hasMatch('${quote['batchCode']}') ||
            !RegExp(r'^[0-9a-f]{32}$').hasMatch('${quote['issueKey']}')) {
          error = 'تعذر التحقق من مرجع الدفعة. تأكد من توافق إصدار الخادم.';
          return;
        }
        if (total > 2000 && (quote['stockOnlyRequired'] != true || quote['print'] != null)) {
          error = 'تعذّر التحقق من حد المخزون.';
          return;
        }
        preview = quote;
        acknowledged = 0;
        stockOnly = total > 2000;
        request = {
          ...data,
          'digest': quote['digest'],
          'batchCode': quote['batchCode'],
          'issueKey': quote['issueKey'],
          if (!independent) 'part': 1,
        };
      } else if (action == 'issue') {
        dynamic output;
        if (!independent && request!['total'] > 2000) {
          if (!stockOnly) throw StateError('مخزون فقط');
          await issueStockParts(
            order: request!, acknowledged: acknowledged,
            send: (body) async {
              if (!mounted || widget.token != token) throw StateError('تغيرت الجلسة');
              return ApiClient.instance.manager('issue', body, token);
            },
            progress: (n) {
              if (mounted && widget.token == token) setState(() => acknowledged = n);
            },
          );
        } else {
          output = await ApiClient.instance.manager(
            independent ? 'issueSplit' : 'issue', request!, token,
          );
        }
        if (!mounted || widget.token != token) return;
        batches = independent
            ? output['batches']
            : [
                {
                  'batchCode': request!['batchCode'],
                  'label': preview!['label'],
                },
              ];
        done = true;
        final first = reviewed.indexWhere((l)=>l['print'] != null);
        if (!stockOnly && first >= 0) {
          await showPdf(batches[first]['batchCode'] as String, token);
        }
      } else if (action == 'pdf' && batchCode != null) {
        await showPdf(batchCode, token);
      }
    } catch (_) {
      if (!mounted || widget.token != token) return;
      error = done
          ? 'حُفظ المخزون وتعذّر فتح PDF. استخدم رقم الدفعة نفسه من سجل الدفعات.'
          : 'تعذّر تأكيد النتيجة. راجع صلاحية الطلب والاتصال وأعد محاولة الدفعة نفسها.';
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
            for (final r in options?['unfinished'] ?? [])
              if (!batches.any((b) => b['batchCode'] == r['payload']['batchCode']))
                OutlinedButton(
                  onPressed: () => resume(r as Map),
                  child: Text("مراجعة استكمال الدفعة · ${r['label']} · ثُبّت ${r['issued']} من ${r['payload']['total']}"),
                ),
            if (!independent) DropdownButtonFormField<String>(
              key:ValueKey((profile,kind,ids.join(','))),
              initialValue:options!['profiles'].any((p)=>p['id']==profile&&matches(p))?profile:null,
              isExpanded: true,
              hint: const Text('اختر الباقة'),
              items: [
                for (final p in options!['profiles']) if(matches(p))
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
                perDestination.clear();
    pointIds.clear();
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
            if (!independent) pointChoice(),
            if (independent)
              for (final id in ids) ...[
                DropdownButtonFormField<String>(
                  key: ValueKey((kind, id, selected(id))),
                  initialValue: selected(id),
                  isExpanded: true,
                  decoration: InputDecoration(labelText: 'باقة ${targets[id]}'),
                  items: [
                    for (final p in options!['profiles'])
                      if (matches(p,id)) DropdownMenuItem<String>(
                        value: p['id'], child: Text(p['name']),
                      ),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => perDestination[id] = v);
                  },
                ),
                pointChoice(id),
                TextFormField(
                  key: ValueKey((id, count)),
                  initialValue: quantities[id] ?? count,
                  keyboardType: TextInputType.number,
                  onChanged: (value) => quantities[id] = value,
                  decoration: InputDecoration(labelText: 'كمية ${targets[id]}'),
                ),
              ],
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
            if ((preview!['pending'] as List?)?.isNotEmpty ?? false)
              Text(
                "استُبعدت وجهات بانتظار الربط · ${(preview!['pending'] as List).join('، ')}",
              ),
            if (!done) ...[
              for (final line in reviewed)
                if (line['print'] == null)
                  Text("${line['label']} · مخزون فقط · ${line['unavailable'] ?? 'راجع جاهزية القالب وصلاحية الطباعة'}"),
              if (!independent && request!['total'] > 2000)
                Text("دفعة مخزون فقط · تأكد حفظ $acknowledged من ${request!['total']} · ${request!['batchCode']}"),
              if (canPrepare) SwitchListTile(
                title: const Text('إصدار المخزون فقط دون تجهيز PDF'),
                value: stockOnly,
                onChanged: (v)=>setState(()=>stockOnly=v),
              ),
              FilledButton(
                onPressed: () => run('issue'),
                child: Text(acknowledged > 0 ? 'استكمال الدفعة نفسها' : stockOnly || !canPrepare ? 'تأكيد إصدار المخزون فقط'
                  : 'تأكيد الإصدار وفتح أول ملف PDF مؤهل'),
              ),
            ] else ...[
              for (final b in batches) ...[
                Text("${b['label']} · ${b['batchCode']}"),
                if (reviewed[batches.indexOf(b)]['print'] != null && [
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
                acknowledged = 0;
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

class BatchHistoryPanel extends StatefulWidget {
  const BatchHistoryPanel({
    super.key,
    required this.token,
    required this.showStock,
  });
  final bool showStock;
  final String token;

  @override
  State<BatchHistoryPanel> createState() => _HistoryState();
}

class _HistoryState extends State<BatchHistoryPanel> {
  List? rows;
  int page = 1;
  bool busy = false, failed = false, more = false;

  Future<void> load(int target, [Map? batch]) async {
    if (busy) return;
    setState(() {
      busy = true;
      failed = false;
    });
    final session = widget.token;
    try {
      if (batch != null) {
        final bytes = await ApiClient.instance.manager('pdf', {
          'batchCode': batch['batchCode'],
          'reprint': batch['reprint'],
        }, session);
        if (!mounted || session != widget.token) return;
        await Printing.layoutPdf(
          onLayout: (_) async =>
              Uint8List.fromList(List<int>.from(bytes as List)),
        );
      }
      if (!mounted || session != widget.token) return;
      final result = await ApiClient.instance.manager('batches', {
        'page': target,
      }, session);
      if (!mounted || session != widget.token) return;
      rows = result['batches'] as List;
      more = result['more'] == true;
      page = target;
    } catch (_) {
      rows = null;
      more = false;
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Card(
    child: Column(
      children: [
        TextButton(
          onPressed: busy ? null : () => load(1),
          child: const Text('سجل الدفعات المصرح بها'),
        ),
        if (busy) const LinearProgressIndicator(),
        if (failed)
          const Text(
            'تعذر جلب الدفعات أو تسليم الملف. راجع الاتصال والصلاحيات.',
          ),
        if (rows?.isEmpty ?? false) const Text('لا توجد دفعات في هذه الصفحة'),
        for (final row in rows ?? const []) ...[
          ListTile(
            title: Text(
              "${row['label']} · ${row['issued']} من ${row['total']}",
            ),
            subtitle: Text("${row['batchCode']} · المتبقي ${row['remaining'] ?? '—'} · المسحوب ${row['removed'] ?? '—'} · أُعدّ للإخراج ${row['printed'] ?? '—'} ${row['reason'] ?? ''}"),
            trailing: row['printable'] == true
                ? IconButton(
                    icon: const Icon(Icons.print),
                    tooltip: row['reprint'] == true
                        ? 'إعادة الطباعة'
                        : 'طباعة PDF',
                    onPressed: busy ? null : () => load(page, row as Map),
                  )
                : null,
          ),
          if (widget.showStock)
            _StockPanel(
              key: ValueKey(row['batchCode']),
              session: widget.token,
              batch: row['batchCode'] as String,
            ),
        ],
        if (page > 1 && rows != null)
          TextButton(
            onPressed: busy ? null : () => load(page - 1),
            child: const Text('السابق'),
          ),
        if (more)
          TextButton(
            onPressed: busy ? null : () => load(page + 1),
            child: const Text('التالي'),
          ),
      ],
    ),
  );
}

class _StockPanel extends StatefulWidget {
  const _StockPanel({super.key, required this.session, required this.batch});
  final String session, batch;

  @override
  State<_StockPanel> createState() => _StockState();
}

class _StockState extends State<_StockPanel> {
  bool busy = false, more = false;
  int page = 1;
  List? cards;
  final selected = <String>{};
  bool batchRetire=false, batchDelete=false, expired=false;
  String message = '';
  static const commands = {
    'pause': 'تجميد',
    'stop': 'إيقاف',
    'resume': 'استئناف',
    'delete': 'معاينة الإزالة',
    'retire':'إزالة مع حفظ السجل',
    'archive': 'أرشفة',
    'retry': 'إعادة طلب الفصل',
  };
  Future<void> load(int index, [Map? card, String? action]) async {
    if (busy) return;
    final session = widget.session;
    final removing=const {'delete','retire','batchDelete','batchRetire','bulkDelete','bulkRetire','expired'}.contains(action);
    if (action=='balance' && card!=null) {
      setState(() {busy=true; message='';});
      try {
        final b=await ApiClient.instance.manager('balance',{'batchCode':widget.batch,'card':card['id']},session);
        if (!mounted || session!=widget.session) return;
        String amount(String metric,String unit) {
          if (b['limit$metric']==null) return 'غير محدود';
          final remaining=b['remaining$metric'];
          return remaining==null ? 'قياس غير مكتمل' : '$remaining $unit';
        }
        setState(() {message="كرت ${card['number']} · المتبقي ${amount('Bytes','بايت')} · ${amount('Seconds','ثانية')}";});
      } catch (_) {
        if (mounted && session==widget.session) setState(() {cards=null; selected.clear(); message='تعذر التحقق من الرصيد أو الصلاحية';});
      } finally {
        if (mounted) setState(() => busy=false);
      }
      return;
    }
    if (card != null && action != null && !removing) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text("${commands[action]} الكرت رقم ${card['number']}؟"),
          content: Text(widget.batch),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('رجوع'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('تأكيد'),
            ),
          ],
        ),
      );
      if (!mounted || confirmed != true || session != widget.session) return;
    }
    setState(() {
      busy = true;
      message = '';
    });
    try {
      if (removing) {
        final scope=action=='expired'?'expired':action=='batchDelete'||action=='batchRetire'?'batch':'selected';
        final retain=const {'retire','batchRetire','bulkRetire','expired'}.contains(action);
        final ids=card==null?selected.toList():[card['id']];
        final target={'scope':scope,'mode':retain?'RETIRE_ONLY':'AUTO','filters':{'batchCode':widget.batch},
          if(scope=='selected')'ids':ids};
        final plan=await ApiClient.instance.manager('removal',{...target,'action':'preview'},session);
        if(!mounted || session!=widget.session)return;
        if(plan['token'] is! String || plan['target'] is! int || plan['target']<1 ||
            (scope=='selected' && plan['target']!=ids.length) || plan['blocked']!=0 ||
            (retain && plan['hard']!=0))throw StateError('تعذرت المعاينة');
        final ok=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
          title:Text("معاينة إزالة ${plan['target']} كرت"),
          scrollable:true,
          content:Text("الدفعة ${widget.batch}\nالشبكات ${plan['networks']} · الراوترات ${plan['routers']}\nالباقة ${plan['profiles']}\nحذف نهائي لا يمكن التراجع عنه ${plan['hard']} · مع حفظ السجل ${plan['retired']}\nقد يحتاج إلى فصل ${plan['active']} من ${plan['target']}. التأكيد صالح لخمس دقائق."),
          actions:[
            TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('تراجع')),
            FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:Text("تأكيد إزالة ${plan['target']}")),
          ],
        ));
        if(!mounted || ok!=true || session!=widget.session)return;
        final request={...target,'token':plan['token']};
        dynamic result;
        try {
          result=await ApiClient.instance.manager('removal',{...request,'action':'confirm'},session);
        } catch (_) {
          if(!mounted || session!=widget.session)return;
          result=await ApiClient.instance.manager('removal',{...request,'action':'result'},session);
        }
        if(!mounted || session!=widget.session)return;
        if(result['remaining']!=0 || result['target']!=plan['target'] || result['hard']!=plan['hard'] || result['retired']!=plan['retired'])throw StateError('تعذر التحقق');
        message="حذف نهائي ${result['hard']} · حفظ السجل ${result['retired']} · الفصل قيد التحقق ${result['pending']}";
      } else if (card != null) {
        final result = await ApiClient.instance.manager('transition' , {
          'batchCode': widget.batch,
          'card': card['id'],
          'revision': card['revision'],
          'action': action,
          'confirm': true,
        }, session);
        if (!mounted || session != widget.session) return;
        message =
            ['pending', 'awaiting_stop'].contains(result['disconnectState'])
            ? 'حُفظ التغيير، وبانتظار إثبات انتهاء الجلسة'
            : 'حُفظ الإجراء';
      }
      final result = await ApiClient.instance.manager('stock', {
        'batchCode': widget.batch,
        'page': index,
      }, session);
      if (!mounted || session != widget.session) return;
      selected.clear();
      batchRetire=result['removeBatch']==true;
      batchDelete=result['deleteBatch']==true;
      expired=result['removeExpired']==true;
      cards = result['cards'] as List;
      page = index;
      more = result['more'] == true;
    } catch (_) {
      selected.clear();
      cards = null;
      more = false;
      message = 'تعذّر تأكيد النتيجة. حدّث السجل وتحقق من الصلاحيات.';
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      TextButton(
        onPressed: busy ? null : () => load(1),
        child: const Text('كروت الدفعة'),
      ),
      if (message.isNotEmpty) Text(message),
      if (cards?.isEmpty ?? false) const Text('لا توجد كروت متاحة'),
      if(cards!=null) Wrap(children:[
        if(batchRetire) TextButton(onPressed:busy?null:()=>load(1,null,'batchRetire'),child:const Text('سحب الدفعة مع الحفظ')),
        if(batchDelete) TextButton(onPressed:busy?null:()=>load(1,null,'batchDelete'),child:const Text('معاينة إزالة الدفعة')),
        if(expired) TextButton(onPressed:busy?null:()=>load(1,null,'expired'),child:const Text('سحب المنتهية في الدفعة')),
        if(selected.length>1 && cards!.where((c)=>selected.contains(c['id'])).every((c)=>c['bulkRetire']==true))
          TextButton(onPressed:busy?null:()=>load(page,null,'bulkRetire'),child:Text('سحب مع الحفظ (${selected.length})')),
        if(selected.length>1 && cards!.any((c)=>selected.contains(c['id'])&&c['bulkDelete']==true) &&
            cards!.where((c)=>selected.contains(c['id'])).every((c)=>c['bulkAuto']==true))
          TextButton(onPressed:busy?null:()=>load(page,null,'bulkDelete'),child:Text('معاينة إزالة (${selected.length})')),
      ]),
      for (final card in cards ?? const [])
        ListTile(
          title: Text("كرت ${card['number']} · ${card['state'] == 'ARCHIVED' ? 'مؤرشف' : card['state']}"),
          subtitle: Wrap(
            children: [
              if(card['bulkDelete']==true || card['bulkRetire']==true)
                Checkbox(value:selected.contains(card['id']),onChanged:busy?null:(checked)=>setState((){
                  if(checked==true){selected.add(card['id'] as String);}else{selected.remove(card['id']);}
                })),
              if(card['balance']==true)
                TextButton(onPressed:busy?null:()=>load(page,card as Map,'balance'),child:const Text('الرصيد')),
              for (final op in card['actions'])
                TextButton(
                  onPressed: busy
                      ? null
                      : () => load(page, card as Map, op as String),
                  child: Text(commands[op] ?? ''),
                ),
            ],
          ),
        ),
      if (page > 1 && cards != null)
        TextButton(
          onPressed: busy ? null : () => load(page - 1),
          child: const Text('السابق'),
        ),
      if (more)
        TextButton(
          onPressed: busy ? null : () => load(page + 1),
          child: const Text('التالي'),
        ),
    ],
  );
}
