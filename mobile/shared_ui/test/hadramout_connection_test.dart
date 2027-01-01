import 'dart:async';
import 'dart:typed_data';
import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:salfanet_shared_ui/salfanet_shared_ui.dart';
class _InterruptedWrite implements HttpClientAdapter {
  int requests = 0;
  final entered = Completer<void>();
  Completer<ResponseBody>? waiting;
  @override
  Future<ResponseBody> fetch(
    RequestOptions options, Stream<Uint8List>? stream, Future<void>? cancel,
  ) async {
    requests++;
    if (!entered.isCompleted) entered.complete();
    final reply = waiting;
    if (reply != null) return reply.future;
    throw DioException(requestOptions: options, type: DioExceptionType.receiveTimeout);
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('network manager URL is limited to the collector installation role', () {
    const url = 'https://cloud.example.org/network-manager';
    expect(HadramoutEndpoint.parse(url, role: 'collector')?.origin,
        'https://cloud.example.org');
    for (final other in ['admin', 'customer', 'agent', 'technician']) {
      expect(HadramoutEndpoint.parse(url, role: other), isNull);
    }
    expect(HadramoutEndpoint.parse('$url/other', role: 'collector'), isNull);
    expect(HadramoutEndpoint.parse(url), isNull);
  });

  group('runtime hybrid paths', () {
    const cloud = 'https://cloud.example.org';
    final local = HadramoutEndpoint.parse(jsonEncode({
      'product': 'hadramout-radius', 'apiVersion': 1,
      'origin': 'https://10.0.0.4', 'localCa': base64Encode(List.filled(320, 1)),
    }))!;
    final verified = HadramoutConnectionInfo('fixture', '1', true,
        installation: 'a' * 64, cloudOrigin: cloud);
    final mismatch = HadramoutConnectionInfo('fixture', '1', true,
        installation: 'b' * 64, cloudOrigin: cloud);
    late Dio dio;
    late PrivateUploadSession session;
    late HadramoutPathMonitor monitor;
    late _InterruptedWrite adapter;
    late DateTime now;
    late HadramoutPaths pair;
    late Completer<void> moved;
    late List<String> switches;
    late Future<HadramoutConnectionInfo> Function(String) probe;

    setUp(() async {
      now = DateTime.utc(2026);
      moved = Completer<void>();
      switches = [];
      dio = Dio(BaseOptions(followRedirects: false));
      session = PrivateUploadSession(() => dio)..bind();
      adapter = _InterruptedWrite();
      pair = await HadramoutPaths.pair(local, 'agent', verified,
          probe: (_, _) async => verified);
      probe = (_) async => verified;
      monitor = HadramoutPathMonitor(
        dio, session, role: 'agent', now: () => now, stability: Duration.zero,
        probe: (url, role) async {
          expect(role, 'agent');
          return probe(url);
        },
        persist: (value) async {
          switches.add(value);
          session.invalidate();
          HadramoutEndpoint.restore(dio, value);
        },
        onMoved: () => moved.complete(),
      );
      await monitor.start(pair.stored);
      dio.httpClientAdapter = adapter;
      monitor.didChangeAppLifecycleState(AppLifecycleState.resumed);
    });

    tearDown(() {
      monitor.dispose();
      dio.close(force: true);
      session.dispose();
    });

    test('a lost payment response triggers only anonymous probes and a single cutover', () async {
      final probed = <String>[];
      probe = (url) async {
        probed.add(url);
        return url == cloud ? verified : mismatch;
      };
      await expectLater(
        dio.post<void>('/api/payments', data: {'amount': 14}),
        throwsA(isA<DioException>().having(
          HadramoutPathMonitor.uncertainWrite, 'uncertain write', true,
        )),
      );
      await moved.future.timeout(const Duration(seconds: 2));
      expect(adapter.requests, 1);
      expect(probed, [local.stored, local.stored, cloud]);
      expect(switches, hasLength(1));
      expect(HadramoutPaths.read(switches.single)!.active.origin, cloud);
      expect(session.generation, 1);
      expect(HadramoutEndpoint.savedFor(dio), isNull);
      expect(dio.options.baseUrl, cloud);
      // Healthy cloud traffic must not immediately bounce back to LAN.
      await monitor.check();
      expect(probed, hasLength(3));
    });

    test('unverified paths are blocked, backed off and recover without replacing a session', () async {
      var attempts = 0;
      now = now.add(const Duration(minutes: 2));
      probe = (_) async {
        attempts++;
        return mismatch;
      };
      await monitor.check();
      expect(HadramoutEndpoint.needsVerification(dio), isTrue);
      expect(attempts, 3);
      await expectLater(dio.get<void>('/api/private'), throwsA(isA<DioException>()));
      expect(adapter.requests, 0);
      now = now.add(const Duration(seconds: 1));
      await monitor.check();
      expect(attempts, 3);
      now = now.add(const Duration(seconds: 1));
      await monitor.check();
      expect(attempts, 6);
      now = now.add(const Duration(seconds: 3));
      await monitor.check();
      expect(attempts, 6);
      now = now.add(const Duration(seconds: 1));
      probe = (_) async => verified;
      await monitor.check();
      expect(HadramoutEndpoint.needsVerification(dio), isFalse);
      expect(session.generation, 0);
      expect(switches, isEmpty);
      expect(moved.isCompleted, isFalse);
    });

    test('transport probes never interrupt a pending write or mistake 401 for a path failure', () async {
      var attempts = 0;
      probe = (_) async {
        attempts++;
        return mismatch;
      };
      now = now.add(const Duration(minutes: 2));
      final waiting = Completer<ResponseBody>();
      adapter.waiting = waiting;
      final write = dio.post<void>('/api/payments', data: {'amount': 9});
      await adapter.entered.future.timeout(const Duration(seconds: 2));
      await monitor.check();
      expect(attempts, 0);
      waiting.complete(ResponseBody.fromString('{}', 401));
      await expectLater(write, throwsA(isA<DioException>().having(
        HadramoutPathMonitor.uncertainWrite, 'clear rejection', false,
      )));
      expect(attempts, 0);
      expect(adapter.requests, 1);
      expect(switches, isEmpty);
      expect(session.generation, 0);
    });

    test('background and revoked sessions cannot switch from a delayed health check', () async {
      final pending = Completer<HadramoutConnectionInfo>();
      final started = Completer<void>();
      now = now.add(const Duration(minutes: 2));
      probe = (url) async {
        if (url != cloud) return mismatch;
        started.complete();
        return pending.future;
      };
      final current = monitor.check();
      await started.future.timeout(const Duration(seconds: 2));
      monitor.didChangeAppLifecycleState(AppLifecycleState.paused);
      session.invalidate();
      pending.complete(verified);
      await current;
      expect(switches, isEmpty);
      expect(moved.isCompleted, isFalse);
    });

    test('coalesces concurrent checks, ignores old probes after a manual edit', () async {
      final pending = Completer<HadramoutConnectionInfo>();
      var cloudAttempts = 0;
      final started = Completer<void>();
      now = now.add(const Duration(minutes: 2));
      probe = (url) async {
        if (url == cloud) {
          cloudAttempts++;
          if (!started.isCompleted) started.complete();
          return pending.future;
        }
        return mismatch;
      };
      final current = monitor.check();
      await monitor.check();
      await started.future.timeout(const Duration(seconds: 2));
      expect(cloudAttempts, 1);
      const replacement = 'https://replacement.example.org';
      await monitor.configure(replacement);
      pending.complete(verified);
      await current;
      expect(dio.options.baseUrl, replacement);
      expect(moved.isCompleted, isFalse);
      expect(switches, [replacement]);
    });
  });

  test('hybrid endpoints bind each role, require stable return and refuse mismatched origins', () async {
    final local=HadramoutEndpoint.parse(jsonEncode({'product':'hadramout-radius','apiVersion':1,'origin':'https://10.0.0.4',
      'localCa':base64Encode(List.filled(320,1))}))!;
    const cloud='https://cloud.example.org';
    final verified=HadramoutConnectionInfo('fixture','1',true,installation:'a'*64,cloudOrigin:cloud);
    const other=HadramoutConnectionInfo('fixture','1',true);
    for(final role in ['agent','admin','collector','technician','customer']){
      final pair=await HadramoutPaths.pair(local,role,verified,probe:(url,app)async=>verified);
      expect(await pair.select('other'),isNull);
      final switched=await pair.select(role,pause:Duration.zero,probe:(url,app)async=>url==cloud?verified:other);
      final backup=HadramoutPaths.read(switched!)!;
      expect(backup.active.origin,cloud);
      var n=0;
      expect(await backup.select(role,pause:Duration.zero,probe:(url,app)async=>++n==2?other:verified),switched);
      expect(await backup.select(role,pause:Duration.zero,probe:(url,app)async=>verified),pair.stored);
      expect(await backup.select(role,pause:Duration.zero,probe:(url,app)async=>other),isNull);
      await expectLater(HadramoutPaths.pair(local,role,verified,probe:(url,app)async=>other),throwsA(isA<HadramoutConnectionException>()));
    }
  });
  test('each app accepts only its portal and normalizes to the HTTPS server', () {
    const portals = {
      'admin': '/admin/login', 'agent': '/agent', 'collector': '/collector/login',
      'technician': '/technician/login', 'customer': '/customer/login',
    };
    for (final entry in portals.entries) {
      final path = entry.value;
      final role = entry.key;
      String? resolve(String value) => HadramoutEndpoint.parse(value, role: role)?.origin;
      expect(resolve('http://10.0.3.39$path'), 'https://10.0.3.39');
      expect(resolve('http://192.168.1.1:80$path/'), 'https://192.168.1.1');
      expect(resolve('10.0.3.39'), 'https://10.0.3.39');
      expect(resolve('https://isp.example.org:8443$path'), 'https://isp.example.org:8443');
      for (final other in portals.entries) {
        final qr = jsonEncode({'product': 'hadramout-radius', 'apiVersion': 1,
          'origin': 'https://isp.example.org', 'role': other.key});
        final expected = other.key == role ? 'https://isp.example.org' : null;
        expect(resolve(qr), expected);
        expect(resolve('https://isp.example.org${other.value}'), expected);
      }
      for (final bad in ['http://isp.example.org$path', 'http://10.0.3.39:8080$path',
        'http://172.32.0.1$path', 'https://@isp.example.org$path', 'https://isp.example.org/..$path',
        'https://isp.example.org$path?token=x', 'https://isp.example.org$path#',
        'https://isp.example.org$path//', 'https://isp.example.org/api']) {
        expect(resolve(bad), isNull, reason: bad);
      }
    }
  });

  test('local QR requires a private address and the independent origin-bound pin', () {
    const authority = 'MIIBeDCCAR+gAwIBAgIUMVQuhTh9VLM/sZ9KTNBxXzRhGLMwCgYIKoZIzj0EAwIwEjEQMA4GA1UEAwwHRml4dHVyZTAeFw0yNjEyMjEyMDU0NDRaFw0yNzAyMTkyMDU0NDRaMBIxEDAOBgNVBAMMB0ZpeHR1cmUwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARN0Pf2TMaYirieiKcutu4o2CUhidAq3m9CCLZ7W5F4YgTknIMlVDqyiKtXD35XuANSJars1x9hTcwL6nk5mPlio1MwUTAdBgNVHQ4EFgQUFoholue3XlmfSUvnl4QEZL5c4W4wHwYDVR0jBBgwFoAUFoholue3XlmfSUvnl4QEZL5c4W4wDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiBY+gVDw6gsiA9WMTQzkFUVaqhiucTjtzyP/LXhWak7nQIgLn8hb1opHc/vuPBCIwCYzVpvUdzhNzFmV1j1q+fz8zI=';
    String payload(String origin, [String cert = authority]) => jsonEncode({
      'product': 'hadramout-radius', 'apiVersion': 1, 'origin': origin, 'localCa': cert,
    });
    const address = 'https://10.0.3.39';
    final endpoint = HadramoutEndpoint.parse(payload(address))!;
    expect(endpoint.origin, address);
    expect(HadramoutEndpoint.parse('http://10.0.3.39/agent', role: 'agent', saved: endpoint), same(endpoint));
    expect(HadramoutEndpoint.parse('$address/agent', role: 'admin', saved: endpoint), isNull);
    expect(HadramoutEndpoint.parse('https://10.0.3.40/agent', role: 'agent', saved: endpoint)!.local, isFalse);
    final changed = HadramoutEndpoint.parse(payload(address, base64Encode(List.filled(320, 1))),
        role: 'agent', saved: endpoint)!;
    expect(changed, isNot(same(endpoint)));
    expect(changed.verifies('65d505aa92e0837b'), isFalse);
    expect(endpoint.verifies(''), isFalse);
    expect(endpoint.verifies('65d505aa92e0837b'), isTrue);
    expect(HadramoutEndpoint.parse(endpoint.stored)!.verifies('65d505aa92e0837b'), isTrue);
    expect(HadramoutEndpoint.parse(payload('https://10.0.3.40'))!.verifies('65d505aa92e0837b'), isFalse);
    endpoint.newClient().close(force: true);
    final api = Dio()..options.headers['Authorization'] = 'test-session';
    HadramoutEndpoint.restore(api, endpoint.stored);
    expect(HadramoutEndpoint.savedFor(api)?.stored, endpoint.stored);
    final download = HadramoutEndpoint.downloadClient(api, '$address/app.apk');
    expect(download.options.headers.containsKey('Authorization'), isFalse);
    expect(download.options.followRedirects, isFalse);
    download.close(force: true);
    expect(() => HadramoutEndpoint.downloadClient(api, 'http://10.0.3.39/app.apk'), throwsFormatException);
    final external = HadramoutEndpoint.downloadClient(api, 'https://example.org/app.apk');
    expect(external.options.headers.containsKey('Authorization'), isFalse);
    external.close(force: true);
    HadramoutEndpoint.restore(api, 'https://example.org');
    expect(HadramoutEndpoint.savedFor(api), isNull);
    api.close(force: true);
    for (final bad in ['https://public.example', 'http://10.0.3.39', 'https://10.0.3.39:8443',
        'https://172.32.0.1', 'https://127.0.0.1', 'https://169.254.1.1']) {
      expect(HadramoutEndpoint.parse(payload(bad)), isNull);
    }
    expect(HadramoutEndpoint.parse(payload(address, 'bad')), isNull);
  });
  test('connection accepts an HTTPS origin and compatible pairing only', () {
    expect(parseHadramoutPairing('radius.example.org'), 'https://radius.example.org');
    expect(parseHadramoutPairing('{"product":"hadramout-radius","apiVersion":1,"origin":"https://radius.example.org"}'), 'https://radius.example.org');
    expect(parseHadramoutPairing('{"product":"hadramout-radius","apiVersion":1.0,"origin":"https://radius.example.org"}'), isNull);
    expect(parseHadramoutPairing('https://radius.example.org:8443/'), 'https://radius.example.org:8443');
    for (final input in ['http://radius.example.org', 'https://u:p@radius.example.org', 'https://radius.example.org/api', '{"product":"other","apiVersion":1,"origin":"https://radius.example.org"}']) {
      expect(parseHadramoutPairing(input), isNull);
    }
  });
  test('readiness cannot imply that actual login is verified', () {
    final result = <String,dynamic>{'success':true,'product':'hadramout-radius','apiVersion':1,'role':'agent','databaseReady':true,'loginConfigured':false};
    expect(validateHadramoutConnection(result,'agent').loginConfigured, isFalse);
    expect(() => validateHadramoutConnection({...result,'databaseReady':false},'agent'), throwsA(isA<HadramoutConnectionException>()));
    expect(() => validateHadramoutConnection({...result,'apiVersion':2},'agent'), throwsA(isA<HadramoutConnectionException>()));
    expect(() => validateHadramoutConnection({...result,'apiVersion':1.0},'agent'), throwsA(isA<HadramoutConnectionException>()));
    expect(() => validateHadramoutConnection(result,'customer'), throwsA(isA<HadramoutConnectionException>()));
    for (final role in ['admin', 'agent', 'collector', 'customer', 'technician']) {
      expect(validateHadramoutConnection({...result, 'role': role}, role).loginConfigured, isFalse);
    }
    expect(() => validateHadramoutConnection({...result, 'role': 'unknown'}, 'unknown'), throwsA(isA<HadramoutConnectionException>()));
    expect(() => validateHadramoutConnection('<html>not JSON</html>', 'agent'), throwsA(isA<HadramoutConnectionException>()));
  });
}
