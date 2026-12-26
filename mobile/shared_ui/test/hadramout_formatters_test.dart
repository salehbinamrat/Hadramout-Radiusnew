import 'package:flutter_test/flutter_test.dart';
import 'package:salfanet_shared_ui/salfanet_shared_ui.dart';

void main() {
  test('formatCurrency and formatCompactCurrency format Yemeni Riyal cleanly', () {
    expect(formatCurrency(1500), '1,500 ر.ي');
    expect(formatCompactCurrency(51000), '51,000 ر.ي');
    expect(formatCompactCurrency(3160000), '3,16 مليون ر.ي');
    expect(formatCompactCurrency(1200000000), '1,2 مليار ر.ي');
  });

  test('formatDateTime converts UTC instants to Aden (UTC+3)', () {
    final utc = DateTime.utc(2026, 12, 25, 22, 30);
    expect(formatDate(utc), '2026-12-26');
    expect(formatDateTime(utc), '2026-12-26 01:30');
  });

  test('formatDuration produces concise Arabic units', () {
    expect(formatDuration(const Duration(days: 2, hours: 4)), '2 يوم 4 ساعة');
    expect(formatDuration(const Duration(hours: 3, minutes: 15)), '3 ساعة 15 دقيقة');
    expect(formatDuration(const Duration(minutes: 12)), '12 دقيقة');
    expect(formatDuration(const Duration(seconds: 20)), 'الآن');
  });

  test('safe JSON accessors handle nulls and mixed numeric strings', () {
    final m = <String, dynamic>{'name': 'Ali', 'empty': '', 'price': '2500', 'n': 42};
    expect(str(m, 'name'), 'Ali');
    expect(str(m, 'empty'), isNull);
    expect(numOf(m, 'price'), 2500);
    expect(numOf(m, 'n'), 42);
    expect(numOf(m, 'missing'), 0);
  });
}
