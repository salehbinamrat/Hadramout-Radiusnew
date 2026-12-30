import 'dart:math';

import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/api/api_client.dart';

/// No account passwords, browser credentials or page contents cross this channel.
class StarlinkPortal {
  static const path = '/api/network/starlink/profiles';
  static const _channel = MethodChannel('hadramout/starlink');
  static const _storage = FlutterSecureStorage();
  static String? _id;
  static Future<String>? _loading;

  // Coalesce concurrent first opens. A completed Future belongs to its
  // original zone, and a transient secure-storage error must be retryable.
  static Future<String> installation() {
    final current = _id;
    if (current != null) return Future.value(current);
    return _loading ??= _load().then((value) {
      _id = value;
      return value;
    }).whenComplete(() {
      _loading = null;
    });
  }

  static Future<String> _load() async {
    const name = 'starlink.installation';
    final previous = await _storage.read(key: name);
    if (previous != null) return previous;
    final rng = Random.secure();
    final value = List.generate(
      32,
      (_) => rng.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    await _storage.write(key: name, value: value);
    return value;
  }

  static Future<String?> pickPhone() => _channel.invokeMethod<String>('phone');

  static Future<String?> visit(
    Map<String, dynamic> row, {
    bool clear = false,
  }) async {
    final endpoint = '$path/${row['id']}';
    final install = await installation();
    final api = ApiClient.instance;
    final grant = await api.patch(
      endpoint,
      data: {
        'action': 'open',
        if (clear) 'clearing': true,
        'installation': install,
        'version': row['version'],
      },
    );
    row['version'] = grant['version'];
    final key = grant['profile'] as String;
    if (clear) {
      final removed = await _channel.invokeMethod<bool>('clear', {
        'profile': key,
      });
      if (removed != true) throw StateError('clear');
      await api.patch(
        endpoint,
        data: {'action': 'clear', 'profile': key, 'installation': install},
      );
      return null;
    }
    final result = await _channel.invokeMethod<String>('open', {
      'profile': key,
      'label': "${row['name']} · ${grant['masked'] ?? 'Starlink'}",
    });
    if (result == 'expired') {
      await api.patch(
        endpoint,
        data: {'action': 'expired', 'profile': key, 'installation': install},
      );
      return null;
    }
    // Back, cancellation and blocked navigation must leave a new account pending.
    return result == 'confirm' ? key : null;
  }
}
