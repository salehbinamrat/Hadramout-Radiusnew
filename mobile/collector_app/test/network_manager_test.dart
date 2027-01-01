import 'dart:convert';
import 'dart:typed_data';

import 'package:collector_app/core/api/api_client.dart';
import 'package:collector_app/features/network/issue.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class _Portal implements HttpClientAdapter {
  final calls = <String>[];
  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    expect(options.path, '/api/network-manager');
    expect(options.headers['X-HR-Channel'], 'app');
    expect(options.headers['Authorization'], 'Bearer fixture');
    expect(options.headers['Cookie'], isNull);
    calls.add(options.data['action']);
    return ResponseBody.fromString(
      jsonEncode({
        'profiles': [
          {'id': 'p', 'name': 'باقة اختبار'},
        ],
        'sites': [
          {
            'id': 'r1',
            'networkId': 'n1',
            'name': 'السوق',
            'network': 'تريم',
            'linked': true,
          },
          {
            'id': 'r2',
            'networkId': 'n2',
            'name': 'البحر',
            'network': 'المكلا',
            'linked': false,
          },
        ],
      }),
      200,
      headers: {
        Headers.contentTypeHeader: ['application/json'],
      },
    );
  }
}

void main() {
  for (final independent in [false, true]) {
    testWidgets('manager issue options are permission bound ($independent)', (
      tester,
    ) async {
      final portal = _Portal();
      ApiClient.instance.initForTest(portal);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: IssuePanel(
                token: 'fixture',
                rights: {
                  'vouchers.issue': ['r1', 'r2'],
                  if (independent) 'vouchers.independent': ['r1', 'r2'],
                },
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('تحميل الباقات والوجهات'));
      await tester.pumpAndSettle();
      expect(portal.calls, ['options']);
      expect(find.textContaining('بانتظار الربط'), findsOneWidget);
      expect(
        find.text('دفعات مستقلة لكل وجهة'),
        independent ? findsOneWidget : findsNothing,
      );
      expect(find.text('تأكيد الإصدار'), findsNothing);
      expect(find.textContaining('التحصيل'), findsNothing);
    });
  }
}
