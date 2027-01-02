/// The server signs off each part. Never infer delivery from a network timeout.
Future<void> issueStockParts({
  required Map<String, dynamic> order,
  required int acknowledged,
  required Future<dynamic> Function(Map<String, dynamic>) send,
  required void Function(int) progress,
}) async {
  final total = order['total'];
  if (total is! int || total <= 2000 || total > 25000 ||
      acknowledged < 0 || acknowledged >= total || acknowledged % 2000 != 0) {
    throw StateError('كمية غير صالحة');
  }
  for (var offset = acknowledged; offset < total; offset += 2000) {
    final part = 1 + offset ~/ 2000;
    final count = total - offset > 2000 ? 2000 : total - offset;
    final receipt = await send({...order, 'part': part, 'stockOnly': true});
    if (receipt is! Map || receipt['batchCode'] != order['batchCode'] ||
        receipt['totalQuantity'] != total || receipt['part'] != part ||
        receipt['count'] != count || receipt['issued'] is! int ||
        receipt['issued'] < offset + count || receipt['issued'] > total ||
        receipt['remaining'] != total - receipt['issued']) {
      throw StateError('إيصال غير مطابق');
    }
    progress(offset + count);
  }
}
