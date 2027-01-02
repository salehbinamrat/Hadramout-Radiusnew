import 'package:collector_app/features/network/stock_parts.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  for (final n in [1999, 2000, 2001, 5000, 10000, 25000, 25001]) {
    test('M37 stock-only policy and lost receipt at $n', () async {
      final order = {'batchCode': 'fixture', 'total': n, 'issueKey': 'same'};
      var saved = 0;
      var interrupted = true;
      final calls = <int>[];
      Future<void> run() => issueStockParts(
        order: order,
        acknowledged: saved,
        progress: (count) => saved = count,
        send: (body) async {
          final part = body['part'] as int;
          calls.add(part);
          expect(body, {...order, 'part':part, 'stockOnly':true});
          if (part == 2 && interrupted) {
            interrupted = false;
            throw StateError('lost reply');
          }
          final issued = part * 2000 < n ? part * 2000 : n;
          return {
            ...body, 'totalQuantity': n, 'issued':issued,
            'remaining': n-issued, 'count':issued-(part-1)*2000,
          };
        },
      );
      await expectLater(run(), throwsStateError);
      if (n <= 2000 || n > 25000) {
        expect(calls, isEmpty);
      } else {
        expect(saved, 2000);
        await run();
        expect(saved,n);
        expect(calls.take(3), [1,2,2]);
        expect(calls.toSet().length, (n+1999)~/2000);
      }
    });
  }
}
