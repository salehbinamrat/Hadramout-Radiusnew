import 'dart:typed_data';

import 'package:admin_app/core/api/api_client.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

const _batch = 'BATCH-0123456789abcdef01234567';

class _BatchReply implements HttpClientAdapter {
  String file = _batch;
  String body = '%PDF-1.7\n';
  bool expired = false;
  final calls = <bool>[];

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream,
      Future<void>? cancelFuture) async {
    expect(options.uri.path, '/api/hotspot/voucher/issue/pdf');
    expect(options.method, 'POST');
    expect(options.data['batchCode'], _batch);
    expect(options.data['templateId'], '@original');
    expect(options.data['totalQuantity'], 60);
    expect(options.followRedirects, isFalse);
    calls.add(options.data['reprint'] as bool);
    if (expired) ApiClient.instance.uploads.invalidate();
    return ResponseBody.fromString(body, 200, headers: {
      Headers.contentTypeHeader: ['application/pdf'],
      'content-disposition': ['inline; filename="$file.pdf"'],
    });
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('M14 M46 repeat only PDF delivery, reject stale account, HTML and another batch', () async {
    final fixture = _BatchReply();
    final api = ApiClient.instance;
    api.initForTest(fixture);
    Future<Uint8List> open(bool retry) => api.issuedVoucherPdf(_batch,'profile',60,retry);
    expect(await open(false),startsWithByteSignature);
    fixture.file = 'BATCH-1123456789abcdef01234567';
    await expectLater(open(true),throwsFormatException);
    fixture.file = _batch;
    fixture.body = '<html>login</html>';
    await expectLater(open(true),throwsFormatException);
    fixture.body = '%PDF-1.7\n';
    // The shared session interceptor cancels a response from the old
    // generation before the PDF parser can see its bytes.
    fixture.expired = true;
    await expectLater(open(true),throwsA(isA<DioException>()
        .having((e)=>e.type,'type',DioExceptionType.cancel)));
    expect(fixture.calls,[false,true,true,true]);
  });
}

// Transport only. The native renderer checks syntax and page count on-device.
final startsWithByteSignature = predicate<Uint8List>((data) =>
    String.fromCharCodes(data.take(5)) == '%PDF-');
