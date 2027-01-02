import 'dart:convert';
import 'dart:typed_data';

import 'package:admin_app/core/api/api_client.dart';
import 'package:admin_app/features/resources/hotspot_resources.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

class _Receipts implements HttpClientAdapter {
  final calls = <Map<String, dynamic>>[];
  bool mismatch = false;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final body = Map<String, dynamic>.from(options.data as Map);
    if (options.uri.path == '/api/hotspot/voucher/scope') {
      final system = body['kind'] == 'system';
      return ResponseBody.fromString(jsonEncode({
        'primaryRouter': system ? null : (body['ids'] as List).single,
        'digest':'fixture-digest','label':system ? 'جميع الشبكات' : 'شبكة المختبر',
        'extra':[], 'pending':[],
      }), 200, headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
    }
    expect(options.uri.path, '/api/hotspot/voucher/issue/part');
    expect(body.containsKey('batchCode'), isFalse);
    expect(body['issueKey'], matches(RegExp(r'^[A-Za-z0-9_-]{16,96}$')));
    calls.add(body);
    // Part 2 committed, but the client lost the response before recording it.
    if (calls.length == 2) {
      throw DioException(requestOptions: options, type: DioExceptionType.receiveTimeout);
    }
    final total = body['totalQuantity'] as int;
    final issued = calls.length == 1 ? 2000 : total;
    return ResponseBody.fromString(jsonEncode({
      'part': body['part'], 'count': body['quantity'], 'totalQuantity': total,
      'batchCode': mismatch ? 'other' : 'BATCH-0123456789abcdef01234567',
      'issued': issued, 'remaining': total - issued, 'replayed': calls.length >= 3,
    }), 200, headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('Voucher list shows the router name and supports filtering by creation day', () {
    final config = vouchersConfig();
    final card = <String, dynamic>{
      'batchCode': 'BATCH-hidden',
      'profile': {'name': 'يومية'},
      'router': {'name': 'نجم نت', 'shortname': 'abc-123'},
    };
    expect(config.createdOnFilter, isTrue);
    expect(config.subtitleOf!(card), 'يومية');
    expect(config.metaOf!(card), 'نجم نت');
  });

  test('Admin issues numbered parts and resumes a lost response under one batch key', () async {
    final receipts = _Receipts();
    ApiClient.instance.initForTest(receipts);
    final config = vouchersConfig(reviewBatch: (title, message) async => message.isNotEmpty,
      chooseQuantity: (label, proposed) async => proposed);
    final fields = config.fields!(null);
    expect(fields.where((f) => f.key == 'lockMac'), isEmpty);
    expect(fields.any((f) => !f.carriesValue && f.label.contains('ربط الكرت بأول جهاز')), isTrue);
    await expectLater(config.create!({'lockMac': true, 'quantity': 1}), throwsA(isA<ApiException>()));
    expect(receipts.calls, isEmpty);
    final key = fields.singleWhere((f) => f.key == 'issueKey');
    expect(key.readOnly, isTrue);
    expect(key.initial, isNotNull);
    final form = <String, dynamic>{'profileId': 'fixture', 'quantity': 4000, 'issueKey': key.initial};
    await expectLater(config.create!(form), throwsA(isA<ApiException>()));
    expect(receipts.calls, isEmpty);
    form['destinations'] = ['routers:nas-test'];
    await expectLater(config.create!(form), throwsA(isA<ApiException>()));
    await config.create!(form);
    expect(receipts.calls.map((r) => r['part']), orderedEquals([1, 2, 1]));
    expect(receipts.calls.every((r) => r['issueKey'] == key.initial && r['quantity'] == 2000 && r['totalQuantity'] == 4000), isTrue);
    expect(receipts.calls.every((r) => r['routerId'] == 'nas-test' && r['allRadius'] == false), isTrue);
    await config.create!({...form, 'destinations': ['system:*'], 'issueKey': 'new-batch-0123456789'});
    expect(receipts.calls.last['routerId'], isEmpty);
    expect(receipts.calls.last['allRadius'], isTrue);
    expect(receipts.calls.last['scopeIntent']['confirmSystem'], isTrue);
    expect(receipts.calls.every((r) => r['scopeDigest'] == 'fixture-digest'), isTrue);
    await config.create!({...form, 'independent': true, 'quantity': 5, 'issueKey': 'split-0123456789',
      'destinations':['routers:b','routers:a']});
    final separate = receipts.calls.sublist(receipts.calls.length - 2);
    expect(separate.map((r) => r['issueKey']), orderedEquals(['split-0123456789-1','split-0123456789-2']));
    expect(separate.map((r) => r['routerId']), orderedEquals(['a','b']));
    expect(separate.every((r) => r['quantity'] == 5), isTrue);
    final count = receipts.calls.length;
    final denied = vouchersConfig(reviewBatch: (title,message) async => false);
    await expectLater(denied.create!(form), throwsA(isA<ApiException>()));
    expect(receipts.calls.length, count);
    receipts.mismatch = true;
    await expectLater(config.create!(form), throwsA(isA<ApiException>()));
  });
}
