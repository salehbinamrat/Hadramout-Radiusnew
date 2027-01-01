import 'dart:convert';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:workmanager/workmanager.dart';

import '../api/api_client.dart';

const _channelId = 'salfanet_collector_v2';
const _oldChannelId = 'salfanet_collector';
const _pollTask = 'salfanet-collector-notice-poll';

const _store = FlutterSecureStorage(
  aOptions: AndroidOptions(encryptedSharedPreferences: true),
);
const _configKey = 'push_config';
const _sinceKey = 'push_poll_since';
const _seenKey = 'push_poll_seen';

const _initSettings = InitializationSettings(
  android: AndroidInitializationSettings('@mipmap/ic_launcher'),
);

FirebaseOptions? _optionsFrom(dynamic fcm) {
  if (fcm is! Map) return null;
  final apiKey = fcm['apiKey'],
      appId = fcm['appId'],
      sender = fcm['messagingSenderId'],
      project = fcm['projectId'];
  if (apiKey is! String ||
      appId is! String ||
      sender is! String ||
      project is! String)
    return null;
  return FirebaseOptions(
    apiKey: apiKey,
    appId: appId,
    messagingSenderId: sender,
    projectId: project,
    storageBucket: fcm['storageBucket'] is String
        ? fcm['storageBucket'] as String
        : null,
  );
}

Future<Map<String, dynamic>?> _cachedConfig() async {
  try {
    final raw = await _store.read(key: _configKey);
    final decoded = raw == null ? null : jsonDecode(raw);
    return decoded is Map<String, dynamic> ? decoded : null;
  } catch (_) {
    return null;
  }
}

@pragma('vm:entry-point')
void retiredTask() {
  Workmanager().executeTask((_, _) async => true);
}

/// Retire the previous installation's notification identity. No collection
/// transaction is removed, replayed or loaded by this migration.
Future<void> retireCollector() async {
  const migrated = 'retired_collector_v1';
  if (await _store.read(key: migrated) == null) {
    await Workmanager().initialize(retiredTask);
    await Workmanager().cancelByUniqueName(_pollTask);
    final plugin = FlutterLocalNotificationsPlugin();
    await plugin.initialize(_initSettings);
    await plugin.cancelAll();
    final android = plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    for (final id in [_channelId, _oldChannelId]) {
      await android?.deleteNotificationChannel(id);
    }
    final options = _optionsFrom((await _cachedConfig())?['fcm']);
    if (options != null) {
      if (Firebase.apps.isEmpty) await Firebase.initializeApp(options: options);
      final messaging = FirebaseMessaging.instance;
      await messaging.setAutoInitEnabled(false);
      final token = await messaging.getToken();
      if (token != null) {
        try {
          await ApiClient.instance.removeCollectorRegistration(token);
        } catch (_) {
          // The old cookie may have expired. Invalidate the FCM address
          // independently. If this fails, retry retirement before login.
        }
        await messaging.deleteToken();
      }
    }
    for (final key in [_configKey, _sinceKey, _seenKey]) {
      await _store.delete(key: key);
    }
    await _store.write(key: migrated, value: '1');
  }
  await ApiClient.instance.clearSession();
}
