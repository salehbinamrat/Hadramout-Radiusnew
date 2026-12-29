part of 'hadramout_connection.dart';

/// Persist only through the existing server settings store, never accept a
/// cloud fallback supplied by a QR. The trusted LAN endpoint nominates it.
class HadramoutPaths {
  const HadramoutPaths._(
    this.lan,
    this.cloud,
    this.installation,
    this.role,
    this.viaCloud,
  );
  final HadramoutEndpoint lan, cloud;
  final String installation, role;
  final bool viaCloud;
  HadramoutEndpoint get active => viaCloud ? cloud : lan;

  String get stored => jsonEncode({
    'hybrid': 1,
    'lan': lan.stored,
    'cloud': cloud.origin,
    'installation': installation,
    'app': role,
    'viaCloud': viaCloud,
  });

  static HadramoutPaths? read(String text) {
    if (!text.startsWith('{')) return null;
    final data = jsonDecode(text);
    if (data is! Map || !data.containsKey('hybrid')) return null;
    if (data['hybrid'] != 1 ||
        !_portalPaths.containsKey(data['app']) ||
        data['viaCloud'] is! bool ||
        data['installation'] is! String ||
        !RegExp(r'^[0-9a-f]{64}$').hasMatch(data['installation'] as String)) {
      throw const FormatException('إعداد ربط غير صالح');
    }
    final local = HadramoutEndpoint.parse(data['lan'] as String);
    final remote = HadramoutEndpoint.parse(data['cloud'] as String);
    if (local == null ||
        !local.local ||
        remote == null ||
        remote.local ||
        remote.origin != data['cloud'] ||
        !_publicOrigin(remote.origin)) {
      throw const FormatException('عنوان غير صالح');
    }
    return HadramoutPaths._(
      local,
      remote,
      data['installation'] as String,
      data['app'] as String,
      data['viaCloud'] as bool,
    );
  }

  static bool _publicOrigin(String origin) {
    final uri = Uri.parse(origin);
    return uri.scheme == 'https' &&
        uri.port == 443 &&
        uri.host.contains('.') &&
        InternetAddress.tryParse(uri.host) == null &&
        !uri.host.endsWith('.local');
  }

  bool matches(HadramoutConnectionInfo info) =>
      info.installation == installation &&
      info.cloudOrigin == cloud.origin &&
      info.loginConfigured;

  static Future<HadramoutPaths> pair(
    HadramoutEndpoint local,
    String role,
    HadramoutConnectionInfo info, {
    Future<HadramoutConnectionInfo> Function(String, String) probe =
        probeHadramoutConnection,
  }) async {
    final remote = HadramoutEndpoint.parse(info.cloudOrigin ?? '', role: role);
    if (!local.local ||
        !_portalPaths.containsKey(role) ||
        remote == null ||
        remote.origin != info.cloudOrigin ||
        !_publicOrigin(remote.origin) ||
        !RegExp(r'^[0-9a-f]{64}$').hasMatch(info.installation ?? '') ||
        !info.loginConfigured) {
      throw const HadramoutConnectionException(
        'لم يحدد الخادم المحلي نطاقًا سحابيًا موثوقًا لهذا التطبيق.',
      );
    }
    final pair = HadramoutPaths._(
      local,
      remote,
      info.installation!,
      role,
      false,
    );
    if (!pair.matches(await probe(remote.origin, role))) {
      throw const HadramoutConnectionException(
        'تعذّر مطابقة هوية المؤسسة والخادم عبر العنوانين.',
      );
    }
    return pair;
  }

  // Only unauthenticated GET probes are retried. Never wrap Dio requests,
  // uploads, a payment or the replay of an interrupted operation.
  Future<String?> select(
    String app, {
    Future<HadramoutConnectionInfo> Function(String, String) probe =
        probeHadramoutConnection,
    Duration pause = const Duration(milliseconds: 300),
  }) async {
    if (app != role) return null;
    Future<bool> ready(HadramoutEndpoint endpoint) async {
      try {
        return matches(
          await probe(endpoint.stored, app).timeout(const Duration(seconds: 4)),
        );
      } catch (_) {
        return false;
      }
    }

    var ok = await ready(lan);
    if (viaCloud && ok) {
      await Future<void>.delayed(pause);
      ok = await ready(lan);
    } else if (!viaCloud && !ok) {
      await Future<void>.delayed(pause);
      ok = await ready(lan);
    }
    if (!ok && !await ready(cloud)) return null;
    return HadramoutPaths._(lan, cloud, installation, role, !ok).stored;
  }
}
