import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show MethodChannel, MissingPluginException, PlatformException;
import 'package:printing/printing.dart';

const _share = MethodChannel('hadramout/admin_card_pdf');

/// On Android expose one read-only URI backed by memory, never a cache file.
Future<bool> shareVoucherPdf({required Uint8List bytes, required String filename}) async {
  if (bytes.length < 5 || String.fromCharCodes(bytes.take(5)) != '%PDF-') {
    throw const FormatException();
  }
  if (defaultTargetPlatform != TargetPlatform.android) {
    return Printing.sharePdf(bytes: bytes, filename: filename);
  }
  await _share.invokeMethod<void>('share', bytes);
  return true;
}

Future<void> clearVoucherShare() async {
  if (defaultTargetPlatform != TargetPlatform.android) return;
  try {
    await _share.invokeMethod<void>('clear');
  } on MissingPluginException {
    // No grant on a platform without the provider.
  } on PlatformException {
    // The grant expires independently. Do not block logout.
  }
}
