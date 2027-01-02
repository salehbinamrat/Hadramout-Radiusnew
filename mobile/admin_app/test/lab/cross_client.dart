import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:admin_app/core/api/api_client.dart';
import 'package:admin_app/features/resources/hotspot_resources.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

/// Replace only HTTP transport. No server listening port or test credentials
/// are exposed. The child runs production route handlers against MariaDB.
class _Lab implements HttpClientAdapter {
  _Lab(this.process)
      : replies = StreamIterator(process.stdout
            .transform(utf8.decoder)
            .transform(const LineSplitter())
            .where((s) => s.startsWith('LAB:')));
  final Process process;
  final StreamIterator<String> replies;
  final calls = <String>[];

  Future<Map<String, dynamic>> read() async {
    if (!await replies.moveNext().timeout(const Duration(seconds: 30))) {
      throw StateError('The local database lab did not return a receipt');
    }
    return jsonDecode(replies.current.substring(4)) as Map<String, dynamic>;
  }

  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    expect(options.method, 'POST');
    final path = options.uri.path;
    calls.add(path);
    process.stdin.writeln(jsonEncode({'path': path, 'data': options.data}));
    final reply = await read();
    final headers = Map<String, String>.from(reply['headers'] as Map);
    return ResponseBody.fromBytes(
      base64Decode(reply['bytes'] as String),
      reply['status'] as int,
      headers: headers.map((key, value) => MapEntry(key, [value])),
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('M13 M14 Flutter and web exchange two server-backed PDF batches', () async {
    expect(Platform.environment['V24_DISPOSABLE_DB'], 'yes');
    final process = await Process.start(
      'node',
      ['--conditions=react-server', '--import', 'tsx', 'tests/cross-client-pdf.lab.cjs'],
      workingDirectory: '../../backend',
    );
    final errors = process.stderr.drain<void>();
    final lab = _Lab(process);
    addTearDown(() async {
      process.kill();
      await lab.replies.cancel();
      await errors;
    });
    final fixture = await lab.read();
    final api = ApiClient.instance;
    api.initForTest(lab);
    final reopen = Platform.environment['V24_BRIDGE_REOPEN'] == 'yes';
    if (!reopen) {
      final config = vouchersConfig(
        reviewBatch: (title, message) async => message.isNotEmpty,
        chooseQuantity: (label, proposed) async => proposed,
      );
      final key = config.fields!(null).singleWhere((f) => f.key == 'issueKey');
      await config.create!({
        'issueKey': key.initial,
        'profileId': fixture['id'],
        'quantity': 2,
        'codeLength': 10,
        'codeType': 'numeric',
        'voucherType': 'same',
        'stockOnly': true,
        'destinations': ['system:*'],
      });
    }
    // Discard the previous active generation. Rebuild the whole receipt
    // from the inventory reference without resubmitting create.
    api.uploads.invalidate();
    api.initForTest(lab);
    final batch = fixture['webBatch'] as String;
    final receipt = await api.recoverBatch(batch);
    expect(receipt.pages, 1);
    expect(receipt.total, 2);
    expect(receipt.reprint, isTrue);
    final bytes = await api.issuedVoucherPdf(
      batch, receipt.profile, receipt.total, receipt.reprint,
    );
    expect(String.fromCharCodes(bytes.take(5)), '%PDF-');
    expect(lab.calls, [
      if (!reopen) '/api/hotspot/voucher/scope',
      if (!reopen) '/api/hotspot/voucher/issue/part',
      '/api/hotspot/voucher/issue/pdf',
      '/api/hotspot/voucher/issue/pdf',
    ]);
    process.stdin.writeln('done');
    await process.stdin.close();
    expect(await process.exitCode.timeout(const Duration(seconds: 20)), 0);
  }, timeout: const Timeout(Duration(minutes: 2)));
}
