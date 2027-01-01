import 'package:admin_app/models/pppoe_user.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('An uncertain PPPoE receipt cannot appear as confirmed online', () {
    final user = PppoeUser.fromJson({'sessionUnknown': true, 'isOnline': true});
    expect(user.sessionUnknown, isTrue);
    expect(user.isOnline, isFalse);
  });

  test('A complete empty reading and a confirmed session remain distinct', () {
    for (final active in [false, true]) {
      final user = PppoeUser.fromJson({'sessionUnknown': false, 'isOnline': active});
      expect(user.sessionUnknown, isFalse);
      expect(user.isOnline, active);
    }
  });
}
