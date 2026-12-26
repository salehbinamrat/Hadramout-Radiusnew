import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Encrypted device storage shared across Hadramout RADIUS Flutter applications
/// (OWASP MASVS-STORAGE: Android EncryptedSharedPreferences).
class AppStorage {
  AppStorage._internal();
  static final AppStorage instance = AppStorage._internal();

  final _storage = const FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );

  static const _serverUrlKey = 'server_base_url';
  static const _themeModeKey = 'theme_mode';

  Future<void> saveServerUrl(String url) => _storage.write(key: _serverUrlKey, value: url);
  Future<String?> readServerUrl() => _storage.read(key: _serverUrlKey);

  Future<void> saveThemeMode(String mode) => _storage.write(key: _themeModeKey, value: mode);
  Future<String?> readThemeMode() => _storage.read(key: _themeModeKey);

  Future<String?> readKey(String key) => _storage.read(key: key);
  Future<void> writeKey(String key, String value) => _storage.write(key: key, value: value);
  Future<void> deleteKey(String key) => _storage.delete(key: key);
}
