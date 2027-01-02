import 'package:flutter/material.dart';
import 'package:salfanet_shared_ui/quota_units.dart';

/// The form lives in the session subtree, so changing memberships disposes
/// even unsubmitted costs and draft terms. No persisted offline actions.
class PlanForm extends StatefulWidget {
  const PlanForm({super.key, required this.base, required this.operation,
    required this.sites, required this.templates, required this.allowed,
    required this.onSave, required this.onCancel});
  final Map? base;
  final String operation;
  final List sites, templates;
  final bool Function(String, String) allowed;
  final ValueChanged<Map> onSave;
  final VoidCallback onCancel;
  @override
  State<PlanForm> createState() => _PlanFormState();
}

String _aden(dynamic time) => time == null ? '' :
    DateTime.parse(time as String).toUtc().add(const Duration(hours: 3)).toIso8601String().substring(0, 19);

String? _utc(String text) {
  final value = latinNumber(text).replaceFirst(' ', 'T');
  if (value.isEmpty) return null;
  if (!RegExp(r'^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$').hasMatch(value)) return null;
  final time = DateTime.tryParse('$value+03:00')?.toUtc().toIso8601String();
  return time != null && _aden(time).startsWith(value) ? time : null;
}

class _PlanFormState extends State<PlanForm> {
  final form = GlobalKey<FormState>();
  final selected = <String>{};
  final values = <String, String>{};
  String mode = 'same', unit = 'MB', design = '';
  bool unlimited = false;
  bool all(String op) => selected.isNotEmpty && selected.every((r) => widget.allowed(op, r));

  @override
  void initState() {
    super.initState();
    final p = widget.base;
    if (p == null) return;
    selected.addAll(List<String>.from(p['targets']));
    mode = p['mode'] ?? 'same';
    unlimited = p['quota'] == null;
    if (!unlimited) {
      final q = quotaField(p['quota'].toString(), p['unit']);
      values['quota'] = q.$1;
      unit = q.$2;
    }
    final speed = p['speed'].toString().split('/');
    values['up'] = speed.first.replaceFirst('M', '');
    values['down'] = speed.last.replaceFirst('M', '');
    for (final k in ['title','description','category','price','minutes','days','fee','cost']) {
      values[k] = p[k]?.toString() ?? '';
    }
    values['startsAt'] = _aden(p['startsAt']);
    values['endsAt'] = _aden(p['endsAt']);
  }

  bool get mayCost => all('view_cost') && (widget.base?.containsKey('cost') ?? true);
  bool get mayFee => all('manage_commission') && (widget.base?.containsKey('fee') ?? true);
  bool get mayAssign => all('manage_templates') && all('templates.view') && all('templates.assign');
  String text(String k) => (values[k] ?? '').trim();

  Widget field(String key, String label, {bool words = false, bool optional = false, bool date = false}) {
    return TextFormField(
      key: ValueKey(key), initialValue: text(key),
      decoration: InputDecoration(labelText: label),
      keyboardType: words || date ? TextInputType.text : const TextInputType.numberWithOptions(decimal: true),
      onChanged: (s) => setState(() => values[key] = words ? s : latinNumber(s)),
      validator: (s) {
        if (text(key).isEmpty) return optional ? null : 'مطلوب';
        if (words) return null;
        if (date) return _utc(text(key)) == null ? 'أدخل تاريخًا صحيحًا بتوقيت عدن' : null;
        if (key == 'quota') return quotaBytes(text(key), unit) == null ? 'أدخل حصة تعادل عددًا صحيحًا من البايتات' : null;
        final n = int.tryParse(text(key));
        if (n == null || n < (['cost','price','fee'].contains(key) ? 0 : 1) || n > 2147483647) return 'قيمة غير صالحة';
        if (key == 'fee' && n > (int.tryParse(text('price')) ?? 0)) return 'العمولة تتجاوز السعر';
        return null;
      },
    );
  }

  void submit() {
    if (!form.currentState!.validate()) return;
    final template = design.isEmpty ? null : widget.templates.firstWhere((t) => t['id'] == design);
    final p = widget.base;
    widget.onSave({
      'op': widget.operation,
      if (p != null) ...{'profileId':p['profileId'],'revision':p['revision']},
      'input': {
        for (final k in ['title','description','category']) k:text(k),
        'quota': unlimited ? null : quotaBytes(text('quota'), unit),
        if (!unlimited) 'unit':unit,
        'mode':mode,
        for (final k in ['days','price','up','down']) k:int.parse(text(k)),
        'minutes':int.tryParse(text('minutes')),
        if (mayFee && text('fee').isNotEmpty) 'fee':int.parse(text('fee')),
        if (mayCost) 'cost':int.tryParse(text('cost')),
        for (final k in ['startsAt','endsAt'])
          k: p != null && text(k) == _aden(p[k]) ? p[k] : _utc(text(k)),
        'kind':'routers','ids':selected.toList(),
        'prepareUnlinked':widget.sites.any((s) => selected.contains(s['id']) && s['linked'] != true),
        'templateAction':template == null ? 'KEEP_EXISTING' : 'REPLACE_TEMPLATE',
        if (template != null) ...{'templateId':template['id'],'templateVersion':template['updatedAt']},
      },
    });
  }

  @override
  Widget build(BuildContext context) {
    final schedules = all('manage_schedules');
    final blocked = !schedules && (text('startsAt').isNotEmpty || text('endsAt').isNotEmpty);
    return Form(key:form, child:Column(children:[
      Text(switch (widget.operation) {'edit'=>'مسودة إصدار جديد','clone'=>'نسخة مستقلة',_=>'إنشاء باقة خاصة'}),
      field('title','اسم الباقة',words:true),
      field('description','الوصف',words:true,optional:true),
      field('category','الفئة',words:true,optional:true),
      for (final s in widget.sites) CheckboxListTile(
        value:selected.contains(s['id']),
        title:Text("${s['network']} · ${s['name']}${s['linked'] == true ? '' : ' · بانتظار الربط'}"),
        onChanged:(v)=>setState((){
          if (v == true) { selected.add(s['id']); } else { selected.remove(s['id']); }
          design = '';
        }),
      ),
      field('price','السعر بالريال'),
      if (mayFee) field('fee','العمولة بالريال', optional:true),
      if (mayCost) field('cost','التكلفة الموثقة بالريال', optional:true),
      SwitchListTile(value:unlimited,title:const Text('بيانات غير محدودة'),onChanged:(v)=>setState(()=>unlimited=v)),
      if (!unlimited) ...[
        DropdownButton<String>(value:unit,items:[for (final u in quotaScales.keys) DropdownMenuItem(value:u,child:Text(u))],
          onChanged:(v)=>setState(()=>unit=v??unit)),
        field('quota','حصة البيانات'),
        Text("${quotaBytes(text('quota'), unit) ?? '—'} بايت"),
      ],
      field('up','الرفع Mbps'), field('down','التنزيل Mbps'),
      field('days','الصلاحية بالأيام'),
      field('minutes','وقت الاستخدام بالدقائق (اختياري)', optional:true),
      const Text('جلسة واحدة · اترك الوقت فارغًا للاستخدام دون حد تراكمي'),
      DropdownButton<String>(value:mode,items:const [
        DropdownMenuItem(value:'same',child:Text('كلمة المرور مطابقة')),
        DropdownMenuItem(value:'different',child:Text('كلمة مرور مستقلة')),
        DropdownMenuItem(value:'username_only',child:Text('رقم الكرت فقط'))],
        onChanged:(v)=>setState(()=>mode=v??mode)),
      if (schedules) ...[
        const Text('بتوقيت عدن YYYY-MM-DD HH:mm'),
        field('startsAt','بداية العرض',date:true,optional:true),
        field('endsAt','نهاية العرض',date:true,optional:true),
      ],
      if (blocked) const Text('تحتاج صلاحية الجدولة لجميع الوجهات.'),
      if (mayAssign) DropdownButton<String>(isExpanded:true, value:design, items:[
        DropdownMenuItem(value:'',child:Text(widget.base?['hasDesign']==true ? 'الاحتفاظ بالتصميم المثبت' : 'دون قالب')),
        for (final t in widget.templates)
          if (selected.contains(t['routerId'])) DropdownMenuItem(value:t['id'] as String, child:Text(t['name'])),
      ],onChanged:(v)=>setState(()=>design=v??'')),
      Wrap(children:[
        TextButton(onPressed:widget.onCancel,child:const Text('إلغاء')),
        FilledButton(onPressed:selected.isEmpty || blocked ? null : submit,child:const Text('حفظ مسودة')),
      ]),
    ]));
  }
}
