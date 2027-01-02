import 'dart:math';

import 'package:flutter/material.dart';
import 'package:printing/printing.dart';

import '../../core/api/api_client.dart';
import '../../core/widgets/dialogs.dart';

/// Transient first handoff. Neither the challenge nor the document goes to
/// storage. A retry uses the same sale receipt and cannot mint new stock.
Future<void> deliverCashVoucher(BuildContext context, String id, num price, int generation) async {
  final api = ApiClient.instance;
  final server = api.baseUrl;
  final random = Random.secure();
  final nonce = List.generate(32, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
  final timer = Stopwatch()..start();
  const path = '/api/agent/vouchers/sell';
  bool session() => api.uploads.generation == generation && api.baseUrl == server;
  bool paid = false;
  try {
    while (context.mounted && session() && timer.elapsed < const Duration(minutes: 5)) {
      try {
        if (!paid) {
          final receipt = await api.post(path, data: {
            'voucherId': id, 'expectedPrice': price, 'idempotencyKey': 'cash-$id', 'nonce': nonce,
          });
          if (receipt is! Map || receipt['id'] != 'cash-$id' || receipt['price'] != price) {
            throw const FormatException();
          }
          paid = true;
        }
        if (!context.mounted || !session()) return;
        final bytes = await api.firstCashPdf(id, nonce);
        if (!context.mounted || !session()) return;
        if (await Printing.raster(bytes, dpi: 18).length != 1) throw const FormatException();
        if (!context.mounted || !session()) return;
        final sent = await Printing.layoutPdf(
          name: 'delivery.pdf',
          dynamicLayout: false,
          onLayout: (_) {
            if (!session() || timer.elapsed >= const Duration(minutes: 5)) throw const FormatException();
            return bytes;
          },
        );
        if (sent) {
          if (context.mounted && session()) {
            showToast(context, 'سُجل البيع وأُرسل الملف إلى نظام الطباعة. راجع خروج الورقة قبل التسليم.');
          }
          return;
        }
      } catch (_) {
        // Keep the same challenge even if the sale response itself was lost.
      }
      if (!context.mounted || !session()) return;
      if (!await confirmAction(context,
        title: paid ? 'البيع مسجل. لم يتأكد تسليم الملف.' : 'لم يتأكد الرد على البيع.',
        message: 'المرجع cash-$id. تحقق من الورق قبل إعادة المحاولة خلال خمس دقائق. الإلغاء يغلق نافذة التسليم ولا يعكس البيع.',
        confirmLabel: 'إعادة المحاولة بنفس الإيصال',
      )) return;
    }
    if (context.mounted && session()) showToast(context, 'انتهت المهلة. راجع الإيصال cash-$id دون إنشاء كرت آخر.');
  } finally {
    if (session()) {
      try {
        await api.post(path, data: {'voucherId': id, 'action': 'close', 'nonce': nonce});
      } catch (_) {
        // The server also expires an unconfirmed handoff five minutes after sale.
      }
    }
  }
}
