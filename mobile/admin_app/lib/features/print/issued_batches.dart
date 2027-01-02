import 'package:flutter/material.dart';
import 'package:printing/printing.dart';
import 'package:provider/provider.dart';

import '../../core/api/api_client.dart';
import '../../core/api/voucher_share.dart';
import '../../core/push/push_service.dart';
import '../auth/auth_provider.dart';

typedef IssuedBatch = ({String label,String batch,String profile,int total,int pages});

BuildContext? get _context => PushService.instance.navigatorKey.currentState?.overlay?.context;

bool canOpenIssuedPdf() {
  final ctx = _context;
  if (ctx == null || !ctx.mounted) return false;
  final auth = ctx.read<AuthProvider>();
  final user = auth.user;
  return auth.status == AuthStatus.authenticated && user != null &&
      user.can('vouchers.view') && user.can('vouchers.print');
}

/// This widget has no issuance callback. Even when a native viewer fails it
/// can only request an already committed batch again, under live authorization.
Future<void> openIssuedBatches(List<IssuedBatch> batches, int generation, {bool reprint = false}) async {
  final ctx = _context;
  if (ctx == null || !ctx.mounted || batches.isEmpty ||
      generation != ApiClient.instance.uploads.generation || !canOpenIssuedPdf()) return;
  await showDialog<void>(context:ctx,builder:(_)=>_Output(batches,generation,reprint));
}

class _Output extends StatefulWidget {
  const _Output(this.batches,this.generation,this.reprint);
  final bool reprint;
  final List<IssuedBatch> batches;
  final int generation;
  @override
  State<_Output> createState() => _OutputState();
}

class _OutputState extends State<_Output> {
  bool busy = false;
  final tried = <String>{};
  String? notice;

  @override
  void initState() {
    super.initState();
    if (widget.reprint) tried.addAll(widget.batches.map((b) => b.batch));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) deliver(widget.batches.first);
    });
  }

  bool get current => mounted && widget.generation == ApiClient.instance.uploads.generation && canOpenIssuedPdf();

  Future<void> deliver(IssuedBatch batch, {bool share=false}) async {
    if (busy || !current) return;
    final retry = !tried.add(batch.batch);
    setState(() {busy=true;notice=null;});
    try {
      final bytes = await ApiClient.instance.issuedVoucherPdf(batch.batch,batch.profile,batch.total,retry);
      if (!current) return;
      final pages = await Printing.raster(bytes,dpi:18).length;
      if (!current) return;
      if (pages != batch.pages) throw const FormatException();
      final filename = '${batch.batch}.pdf';
      final ok = share ? await shareVoucherPdf(bytes:bytes,filename:filename)
          : await Printing.layoutPdf(name:filename,dynamicLayout:false,onLayout:(_) {
              if (!current) throw const FormatException();
              return bytes;
            });
      if (!ok) notice = 'أُغلق العارض. الدفعة محفوظة.';
    } catch (_) {
      notice = 'تم حفظ الكروت وتعذر عرض الملف. راجع صلاحياتك وأعد تجهيز الدفعة نفسها.';
    } finally {
      if (mounted) setState(()=>busy=false);
    }
  }

  @override
  Widget build(BuildContext context) {
    context.watch<AuthProvider>();
    return AlertDialog(
      title:const Text('دفعات محفوظة'),
      content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
        if (!current) const Text('تغيّرت الجلسة أو الصلاحيات.') else ...[
          if (busy) const LinearProgressIndicator(),
          if (notice != null) Text(notice!),
          for (final item in widget.batches) ...[
            Text('${item.label} · ${item.total} كرت · ${item.pages} صفحة'),
            SelectableText(item.batch),
            Wrap(children:[
              TextButton(onPressed:busy ? null : ()=>deliver(item),
                child:Text(tried.contains(item.batch) ? 'إعادة تجهيز PDF لنفس الدفعة' : 'فتح PDF')),
              TextButton(onPressed:busy ? null : ()=>deliver(item,share:true),child:const Text('مشاركة PDF')),
            ]),
          ],
        ],
      ])),
      actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('إغلاق'))],
    );
  }
}
