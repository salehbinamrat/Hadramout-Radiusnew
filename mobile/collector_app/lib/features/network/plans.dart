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

  Future<void> load(int index, [Map? command]) async {
    if (loading) return;
    final token = widget.token;
    setState(() {
      loading = true;
      message = null;
    });
    try {
      final client = ApiClient.instance;
      if (command != null) {
        await client.manager('plans', command, token);
      }
      if (!mounted || widget.token != token) return;
      final current = await client.manager('plans', {'op':'list','page':index}, token);
      if (!mounted || widget.token != token) return;
      setState(() {
        result = current as Map;
        page = index;
      });
    } catch (_) {
      if (!mounted || widget.token != token) return;
      setState(() {
        result = null;
        message = 'تعذر تأكيد النتيجة. حدّث القائمة وراجع الصلاحيات قبل المحاولة.';
      });
    } finally {
      if (mounted && widget.token == token) setState(() => loading = false);
    }
  }

  bool allowed(String operation, String router) =>
      (widget.rights['plans.$operation'] as List?)?.contains(router) == true;

  Future<void> create(List sites) async {
    final token = widget.token;
    final form = GlobalKey<FormState>();
    final selected = <String>{};
    var unit = 'MB';
    var mode = 'same';
    const scales = {'KB':1000,'MB':1000000,'GB':1000000000,'TB':1000000000000,
      'KiB':1024,'MiB':1048576,'GiB':1073741824,'TiB':1099511627776};
    const fields = {
      'title':'اسم الباقة','price':'السعر بالريال','quota':'حصة البيانات','minutes':'وقت الاستخدام بالدقائق (اختياري)','fee':'عمولة بالريال (اختياري)',
      'up':'الرفع Mbps','down':'التنزيل Mbps','days':'الصلاحية بالأيام',
    };
    final values = <String,String>{};
    final input = await showDialog<Map>(
      context:context,builder:(context)=>StatefulBuilder(builder:(context,refresh)=>AlertDialog(
        title:const Text('إنشاء باقة خاصة'),
        content:SingleChildScrollView(child:Form(key:form,child:Column(mainAxisSize:MainAxisSize.min,children:[
          DropdownButton<String>(value:unit,items:[for(final u in scales.keys) DropdownMenuItem(value:u,child:Text(u))],
            onChanged:(v)=>refresh(()=>unit=v??unit)),
          DropdownButton<String>(value:mode,items:const [
            DropdownMenuItem(value:'same',child:Text('كلمة المرور مطابقة')),
            DropdownMenuItem(value:'different',child:Text('كلمة مرور مستقلة')),
            DropdownMenuItem(value:'username_only',child:Text('رقم الكرت فقط'))],
            onChanged:(v)=>refresh(()=>mode=v??mode)),
          for(final key in fields.keys)
            if(key!='fee'||sites.any((s)=>allowed('manage_commission',s['id']))) TextFormField(
            decoration:InputDecoration(labelText:fields[key]),
            keyboardType:key=='title'?TextInputType.text:TextInputType.number,
            onSaved:(s)=>values[key]=s!.trim(),
            validator:(s){
              if((key=='fee'||key=='minutes') && (s??'').trim().isEmpty)return null;
              if(s==null||s.trim().isEmpty)return 'مطلوب';
              if(key=='fee'&&s=='0')return null;
              if(key!='title' && !RegExp(r'^[1-9][0-9]{0,8}$').hasMatch(s))return 'أدخل عددًا موجبًا';
              return null;
            },
          ),
          const Text('جلسة واحدة · اترك الوقت فارغًا للاستخدام دون حد تراكمي. للتصميم والجدولة استخدم باقاتي في بوابة الويب.'),
          for(final s in sites) CheckboxListTile(
            value:selected.contains(s['id']),title:Text("${s['network']} · ${s['name']}"),
            onChanged:(on)=>refresh((){
              if(on==true){selected.add(s['id']);}else{selected.remove(s['id']);}
            }),
          ),
        ]))),
        actions:[
          TextButton(onPressed:()=>Navigator.pop(context),child:const Text('إلغاء')),
          FilledButton(onPressed:selected.isEmpty?null:(){
            if(!form.currentState!.validate())return;
            form.currentState!.save();
            if((values['fee']??'').isNotEmpty && !selected.every((r)=>allowed('manage_commission',r))){
              ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content:Text('صلاحية إدارة العمولة مطلوبة لكل وجهة.')));
              return;
            }
            Navigator.pop(context,{
              'title':values['title'],'quota':(BigInt.parse(values['quota']!)*BigInt.from(scales[unit]!)).toString(),'unit':unit,'mode':mode,
              for(final k in ['price','days','up','down'])k:int.parse(values[k]!),
              'minutes':int.tryParse(values['minutes']??''),'kind':'routers','ids':selected.toList(),
              if((values['fee']??'').isNotEmpty && selected.every((r)=>allowed('manage_commission',r))) 'fee':int.parse(values['fee']!),
            });
          },child:const Text('حفظ مسودة')),
        ],
      )),
    );
    if(input!=null && mounted && token==widget.token)await load(1,{'op':'create','input':input});
  }

  Future<void> change(Map p,String operation,String title) async {
    final token=widget.token;
    String reason='';
    final confirmed=await showDialog<bool>(context:context,builder:(context)=>AlertDialog(
      title:Text("$title · ${p['title']} · v${p['edition']}"),
      content:TextField(decoration:const InputDecoration(labelText:'سبب الإجراء'),maxLength:191,onChanged:(s)=>reason=s.trim()),
      actions:[
        TextButton(onPressed:()=>Navigator.pop(context),child:const Text('إلغاء')),
        FilledButton(onPressed:(){if(reason.isNotEmpty)Navigator.pop(context,true);},child:const Text('تأكيد')),
      ],
    ));
    if(confirmed==true && mounted && token==widget.token){
      await load(page,{'op':operation,'profileId':p['profileId'],'revision':p['revision'],'reason':reason});
    }
  }

  @override
  Widget build(BuildContext context) {
    final sites=(result?['sites'] as List?)??[];
    final writable=sites.where((s)=>s['linked']==true&&
        ['create','assign_routers','manage_pricing','manage_limits'].every((op)=>allowed(op,s['id']))).toList();
    const actions={'publish':'نشر','unpublish':'إيقاف البيع','archive':'أرشفة','request_approval':'طلب اعتماد'};
    const labels={'PUBLISHED':'منشورة','DRAFT':'مسودة','SCHEDULED':'مجدولة','UNPUBLISHED':'متوقفة',
      'PENDING_APPROVAL':'بانتظار الموافقة','ARCHIVED':'مؤرشفة','REJECTED':'مرفوضة'};
    return Card(child:ExpansionTile(title:const Text('باقاتي'),children:[
      if(loading)const LinearProgressIndicator(),
      if(message!=null)Text(message!),
      Wrap(children:[
        TextButton(onPressed:loading?null:()=>load(1),child:const Text('تحديث الباقات')),
        if(writable.isNotEmpty)FilledButton(onPressed:loading?null:()=>create(writable),child:const Text('إنشاء باقة')),
      ]),
      for(final p in result?['plans']??[]) ListTile(
        title:Text("${p['title']} · v${p['edition']} · ${labels[p['status']]??'غير متاح'}"),
        subtitle:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          Text("${p['price']} ر.ي · ${p['days']} أيام · ${p['speed']}"),
          Text(p['quota']==null?'بيانات غير محدودة':"${p['quota']} بايت"),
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
    ]));
  }
}
