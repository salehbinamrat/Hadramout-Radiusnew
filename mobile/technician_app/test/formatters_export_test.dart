import 'package:flutter_test/flutter_test.dart';
import 'package:technician_app/core/formatters.dart';

void main() {
  group('technician_app core formatters', () {
    test('str safely converts values and handles null', () {
      expect(str('hello'), 'hello');
      expect(str(42), '42');
      expect(str(null), '');
    });

    test('numOf parses numeric and string values safely', () {
      expect(numOf(15), 15);
      expect(numOf('250.5'), 250.5);
      expect(numOf('not-a-number'), 0);
      expect(numOf(null), 0);
    });

    test('mapOf returns map or empty map for invalid input', () {
      expect(mapOf({'a': 1}), {'a': 1});
      expect(mapOf(null), isEmpty);
      expect(mapOf('text'), isEmpty);
    });
  });
}
