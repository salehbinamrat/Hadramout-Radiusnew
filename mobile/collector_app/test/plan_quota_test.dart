import 'package:collector_app/features/network/quota_units.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('M25 exact bytes, Arabic decimal input and round trip', () {
    expect(quotaBytes('٣٠٠٠', 'MB'), '3000000000');
    expect(quotaBytes('3000', 'MiB'), '3145728000');
    expect(quotaBytes('٠٫٥', 'MiB'), '524288');
    expect(quotaBytes('0.1', 'B'), isNull);
    expect(quotaBytes('0', 'B'), isNull);
    expect(quotaBytes('9223372036854775808', 'B'), isNull);
    for (final unit in quotaScales.keys) {
      for (final bytes in ['1','3145728000','9223372036854775807']) {
        final (text, chosen) = quotaField(bytes, unit);
        expect(quotaBytes(text, chosen), bytes);
      }
    }
  });
}
