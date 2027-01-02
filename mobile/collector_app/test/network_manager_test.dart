import 'dart:async';
import 'dart:io' show File;
import 'dart:convert';
import 'dart:typed_data';

import 'package:collector_app/core/api/api_client.dart';
import 'package:collector_app/features/network/issue.dart';
import 'package:collector_app/features/network/plans.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class _Portal implements HttpClientAdapter {
  Map<String,dynamic>? offer;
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
        if (options.data['action'] == 'plans') 'plans': [
          if (offer != null)
            {...offer!, 'profileId':'p', 'targets':['r1'], 'actions':[], 'cards':offer!['quantity']}
          else
          {'title':'خطة تريم','edition':1,'profileId':'p','targets':['r1'],'actions':[],
           'quota':'3145728000','unit':'MiB','price':500,'cost':300,'fee':35,'unitMargin':165},
        ],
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

class _DelayedLogout implements HttpClientAdapter {
  final started = Completer<void>();
  final reply = Completer<ResponseBody>();

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    if (options.data['action'] == 'logout') {
      started.complete();
      return reply.future;
    }
    expect(options.path, '/api/admin/auth/pre-login');
    expect(options.headers['Authorization'], isNull);
    return ResponseBody.fromString(
      '{"requires2FA":false}',
      200,
      headers: {
        Headers.contentTypeHeader: ['application/json'],
      },
    );
  }
}

void main() {
  final rights = jsonDecode(File('test/fixtures/store-rights.json').readAsStringSync()) as List;
  for (final plan in rights.cast<Map<String,dynamic>>()) {
    testWidgets("C07 M25 paid offer in manager list ${plan['unit']}", (tester) async {
      final portal = _Portal()..offer = plan;
      ApiClient.instance.initForTest(portal);
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: ListView(children: [
        PlansPanel(token:'fixture',rights:{
          'plans.view':['r1'],'plans.view_statistics':['r1'],
        }),
      ]))));
      await tester.tap(find.text('باقاتي'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('تحديث الباقات'));
      await tester.pumpAndSettle();
      expect(portal.calls,['plans']);
      expect(find.textContaining('متجر تريم · v1'),findsOneWidget);
      expect(find.text('500 ر.ي · 7 أيام · 1M/4M'),findsOneWidget);
      expect(find.text('الدخول برقم الكرت فقط'),findsOneWidget);
      expect(find.text('الكروت الصادرة 2'),findsOneWidget);
      expect(find.text("3000 ${plan['unit']} · ${plan['quota']} بايت"),findsOneWidget);
    });
  }
  testWidgets('M19 clear cost immediately and reject stale cost on a fresh list', (tester) async {
    final portal = _Portal();
    ApiClient.instance.initForTest(portal);
    Widget manager(bool cost) => MaterialApp(home:Scaffold(body:ListView(children:[
      PlansPanel(token:'fixture',rights:{
        'plans.view':['r1'],'plans.manage_commission':['r1'],'plans.view_profit':['r1'],
        if (cost) 'plans.view_cost':['r1'],
      }),
    ])));
    await tester.pumpWidget(manager(true));
    await tester.tap(find.text('باقاتي'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('تحديث الباقات'));
    await tester.pumpAndSettle();
    expect(find.text('التكلفة 300'),findsOneWidget);
    expect(find.text('هامش الوحدة المتوقع 165'),findsOneWidget);
    expect(find.text('3000 MiB · 3145728000 بايت'),findsOneWidget);
    await tester.pumpWidget(manager(false));
    await tester.pumpAndSettle();
    expect(find.text('التكلفة 300'),findsNothing);
    await tester.tap(find.text('تحديث الباقات'));
    await tester.pumpAndSettle();
    expect(find.text('التكلفة 300'),findsNothing);
    expect(find.text('هامش الوحدة المتوقع 165'),findsNothing);
    expect(find.text('العمولة 35'),findsOneWidget);
    expect(portal.calls,['plans','plans']);
  });

  test('J06 reject JSON in place of an issued PDF without repeating issuance', () async {
    final portal = _Portal();
    final api = ApiClient.instance;
    api.initForTest(portal);
    await expectLater(
      api.manager('pdf', {'batchCode':'BATCH-000000000000000000000001','reprint':false}, 'fixture'),
      throwsA(isA<ApiException>()),
    );
    expect(portal.calls, ['pdf']);
  });

  test('T71 late logout 401 cannot reset a new login', () async {
    final portal = _DelayedLogout();
    final api = ApiClient.instance;
    api.initForTest(portal);
    var resets = 0;
    api.onUnauthorized = () {
      resets++;
    };
    addTearDown(() {
      api.onUnauthorized = null;
    });
    final logout = api.manager('logout', null, 'old');
    await portal.started.future;
    final result = await api.manager('preflight', {'username': 'next'}, null);
    expect(result['requires2FA'], isFalse);
    final rejected = expectLater(logout, throwsA(isA<ApiException>()));
    portal.reply.complete(ResponseBody.fromString('{}', 401));
    await rejected;
    expect(resets, 0);
  });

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
