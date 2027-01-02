import 'dart:typed_data';
import 'package:printing/printing.dart';
import 'plan_form.dart';
import 'package:salfanet_shared_ui/quota_units.dart';
import 'package:flutter/material.dart';
import '../../core/api/api_client.dart';

/// Session-bound data. No offline commands or credentials in persisted drafts.
class PlansPanel extends StatefulWidget {
  const PlansPanel({super.key, required this.token, required this.rights});
  final String token;
  final Map rights;
  @override
  State<PlansPanel> createState() => _PlansState();
}

class _PlansState extends State<PlansPanel> {
  Map? result;
  String? message;
  bool loading = false;
  int page = 1;
  int generation = 0;
  String search = '';
  String? history;
  String? operation;
  Map? base;

  @override
  void didUpdateWidget(PlansPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.token != widget.token || oldWidget.rights != widget.rights) {
      generation++;
      result = null;
      operation = history = message = null;
      base = null;
      search = '';
      loading = false;
      page = 1;
    }
  }

  Future<void> load(int index, [Map? command]) async {
    if (loading) return;
    final token = widget.token;
    final stamp = generation;
    setState(() {
      operation = null;
      base = null;
      loading = true;
      message = null;
    });
    try {
      final client = ApiClient.instance;
      if (command != null) {
        await client.manager('plans', command, token);
      }
      if (!mounted || widget.token != token || generation != stamp) return;
      final current = await client.manager('plans', {
        'op':'list','page':index,
        if (history != null) 'historyId':history else 'search':search,
      }, token);
      if (!mounted || widget.token != token || generation != stamp) return;
      setState(() {
        result = current as Map;
        page = index;
      });
    } catch (_) {
      if (!mounted || widget.token != token || generation != stamp) return;
      setState(() {
        result = null;
        message = 'تعذر تأكيد النتيجة. حدّث القائمة وراجع الصلاحيات قبل المحاولة.';
      });
    } finally {
      if (mounted && widget.token == token && generation == stamp) setState(() => loading = false);
    }
  }

  bool allowed(String operation, String router) {
    final code = operation.startsWith('templates.') ? operation : 'plans.$operation';
    return (widget.rights[code] as List?)?.contains(router) == true;
  }

  List eligible(String operation) => ((result?['sites'] as List?) ?? []).where((s) =>
      [operation == 'edit' ? 'edit' : 'create','assign_routers','manage_pricing','manage_limits']
        .every((op) => allowed(op,s['id']))).toList();

  Future<void> preview(Map p) async {
    final stamp = generation;
    setState(() { loading = true; message = null; });
    try {
      final data = await ApiClient.instance.manager('plans', {
        'op':'preview_pdf','profileId':p['profileId'],'revision':p['revision'],
      },widget.token);
      if (!mounted || generation != stamp) return;
      final file = Uint8List.fromList(List<int>.from(data as List));
      await Printing.layoutPdf(onLayout: (_) async {
        if (!mounted || generation != stamp) throw StateError('انتهى التفويض');
        return file;
      });
    } catch (_) {
      if (mounted && generation == stamp) setState(() {
        result = null;
        message = 'تعذرت المعاينة. أعد التحقق من التفويض والتصميم.';
      });
    } finally {
      if (mounted && generation == stamp) setState(() => loading=false);
    }
  }

  List<Widget> details(Map p) {
    bool all(String op) => (p['targets'] as List).isNotEmpty &&
        (p['targets'] as List).every((r) => allowed(op,r));
    final q = quotaField(p['quota']?.toString() ?? '',p['unit']);
    return [
      Text(!p.containsKey('quota') ? 'الحصة غير معروفة' : p['quota']==null ?
          'بيانات غير محدودة' : "${q.$1} ${q.$2} · ${p['quota']} بايت"),
      if (p['mode'] != null) Text(switch (p['mode']) {
        'username_only' => 'الدخول برقم الكرت فقط',
        'same' => 'كلمة المرور مطابقة لرقم الكرت',
        'different' => 'كلمة مرور مستقلة',
        _ => 'نمط الدخول غير موثق',
      }),
      if (p['minutes'] != null) Text("وقت الاستخدام ${p['minutes']} دقيقة"),
      if (p.containsKey('cost') && all('view_cost')) Text("التكلفة ${p['cost'] ?? 'غير معروفة'}"),
      if (p.containsKey('fee') && all('manage_commission')) Text("العمولة ${p['fee']}"),
      if (p['unitMargin'] != null && all('view_cost') && all('manage_commission') && all('view_profit'))
        Text("هامش الوحدة المتوقع ${p['unitMargin']}"),
      if (p['cards'] != null && all('view_statistics')) Text("الكروت الصادرة ${p['cards']}"),
      Wrap(children:[
        if (p['mayHistory'] == true && history == null)
          TextButton(onPressed:loading ? null : () { history=p['profileId']; load(1); },child:const Text('تاريخ الإصدارات')),
        if (p['mayPreview'] == true)
          TextButton(onPressed:loading ? null : () => preview(p),child:const Text('معاينة PDF')),
        for (final op in ['edit','clone'])
          if (p['actions'].contains(op) && (p['targets'] as List).every((r) => eligible(op).any((s)=>s['id']==r)))
            TextButton(onPressed:loading ? null : () => setState(() { operation=op; base=p; }),
              child:Text(op == 'edit' ? 'إصدار جديد' : 'نسخ الباقة')),
      ]),
    ];
  }

  Future<void> change(Map p,String operation,String title) async {
    final token=widget.token;
    final stamp = generation;
    String reason='';
    final confirmed=await showDialog<bool>(context:context,builder:(context)=>AlertDialog(
      title:Text("$title · ${p['title']} · v${p['edition']}"),
      content:TextField(decoration:const InputDecoration(labelText:'سبب الإجراء'),maxLength:191,onChanged:(s)=>reason=s.trim()),
      actions:[
        TextButton(onPressed:()=>Navigator.pop(context),child:const Text('إلغاء')),
        FilledButton(onPressed:(){if(reason.isNotEmpty)Navigator.pop(context,true);},child:const Text('تأكيد')),
      ],
    ));
    if(confirmed==true && mounted && token==widget.token && stamp==generation){
      await load(page,{'op':operation,'profileId':p['profileId'],'revision':p['revision'],'reason':reason});
    }
  }

  @override
  Widget build(BuildContext context) {
    final sites=(result?['sites'] as List?)??[];
    final writable=eligible('create');
    const actions={'delete':'حذف المسودة','publish':'نشر','unpublish':'إيقاف البيع','archive':'أرشفة','request_approval':'طلب اعتماد'};
    const labels={'PUBLISHED':'منشورة','DRAFT':'مسودة','SCHEDULED':'مجدولة','UNPUBLISHED':'متوقفة',
      'PENDING_APPROVAL':'بانتظار الموافقة','ARCHIVED':'مؤرشفة','REJECTED':'مرفوضة'};
    return Card(child:ExpansionTile(title:const Text('باقاتي'),children:[
      if(loading)const LinearProgressIndicator(),
      if(message!=null)Text(message!),
      if (operation != null)
        PlanForm(base:base,operation:operation!,sites:eligible(operation!),
          templates:result?['templates'] ?? [],allowed:allowed,
          onCancel:()=>setState(() { operation=null; base=null; }),
          onSave:(data){ history=null; load(1,data); })
      else ...[
      if (history == null)
        TextFormField(key:ValueKey(generation),initialValue:search,maxLength:80,
          decoration:const InputDecoration(labelText:'البحث في الباقات'),
          onChanged:(s)=>search=s.trim(),onFieldSubmitted:(_)=>load(1))
      else
        TextButton(onPressed:loading ? null : () {history=null; load(1);},child:const Text('كل الباقات')),
      Wrap(children:[
        TextButton(onPressed:loading?null:()=>load(1),child:const Text('تحديث الباقات')),
        if(writable.isNotEmpty)FilledButton(onPressed:loading?null:()=>setState(()=>operation='create'),child:const Text('إنشاء باقة')),
      ]),
      for(final p in result?['plans']??[]) ListTile(
        title:Text("${p['title']} · v${p['edition']} · ${labels[p['status']]??'غير متاح'}"),
        subtitle:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          Text("${p['price']} ر.ي · ${p['days']} أيام · ${p['speed']}"),
          ...details(p),
          Text(sites.where((s)=>p['targets'].contains(s['id'])).map((s)=>s['name']).join('، ')),
          if(p['capacity']!=null)Text("${p['template']} · ${p['capacity']} كرتًا في الصفحة"),
          Wrap(children:[for(final k in actions.keys)if(p['actions'].contains(k))
            TextButton(onPressed:loading?null:()=>change(p,k,actions[k]!),child:Text(actions[k]!))]),
        ]),
      ),
      Wrap(children:[
        if(page>1)TextButton(onPressed:loading?null:()=>load(page-1),child:const Text('السابق')),
        if(result?['more']==true)TextButton(onPressed:loading?null:()=>load(page+1),child:const Text('التالي')),
      ]),
      ],
    ]));
  }
}
