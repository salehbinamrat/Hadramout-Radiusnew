import 'dart:typed_data';
import 'package:admin_app/core/api/voucher_share.dart';
import 'package:flutter/services.dart' show MethodChannel;
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('M46 Android handoff and revoke use only the memory provider', () async {
    const channel = MethodChannel('hadramout/admin_card_pdf');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'share') expect(call.arguments, isA<Uint8List>());
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final invalid = Uint8List.fromList('<html>'.codeUnits);
    await expectLater(shareVoucherPdf(bytes: invalid, filename: 'cards.pdf'), throwsFormatException);
    final sample = Uint8List.fromList('%PDF-1.7'.codeUnits);
    await shareVoucherPdf(bytes: sample, filename: 'cards.pdf');
    await clearVoucherShare();
    expect(calls, ['share', 'clear']);
  });
}
