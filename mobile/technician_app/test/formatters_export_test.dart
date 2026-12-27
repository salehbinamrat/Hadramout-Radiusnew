import 'package:flutter_test/flutter_test.dart';
import 'package:technician_app/core/formatters.dart';

void main() {
  group('technician_app core formatters', () {
    test('str safely converts values and handles null', () {
      expect(str({'value': 'hello'}, 'value'), 'hello');
      expect(str({'value': 42}, 'value'), '42');
      expect(str(null, 'value'), isNull);
      expect(str({'value': ''}, 'value'), isNull);
    });

    test('numOf parses numeric and string values safely', () {
      expect(numOf({'value': 15}, 'value'), 15);
      expect(numOf({'value': '250.5'}, 'value'), 250.5);
      expect(numOf({'value': 'not-a-number'}, 'value'), 0);
      expect(numOf(null, 'value'), 0);
    });

    test('mapOf returns map or null for invalid input', () {
      expect(mapOf({'value': {'a': 1}}, 'value'), {'a': 1});
      expect(mapOf(null, 'value'), isNull);
      expect(mapOf({'value': {1: 'bad key'}}, 'value'), isNull);
      expect(mapOf({'value': 'text'}, 'value'), isNull);
    });
  });
}
