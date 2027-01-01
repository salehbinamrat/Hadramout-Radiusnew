import '../../core/api/api_client.dart';

/// A failed read and an unverified session are distinct from known offline.
/// Only publish a result after all pages for this poll have arrived.
Future<({Set<String> online, Set<String> unknown})?> fetchOnlineUsernames(
  Iterable<String> usernames,
) async {
  final names = usernames.where((u) => u.isNotEmpty).toSet().toList();
  final unknown = <String>{};
  final online = <String>{};
  // Chunked: usernames go in the query string, and a few hundred of them in
  // one GET can exceed the reverse proxy's request-line limit (nginx: 8KB).
  const chunk = 80;
  try {
    for (var i = 0; i < names.length; i += chunk) {
      final part = names.sublist(i, i + chunk > names.length ? names.length : i + chunk);
      final res = await ApiClient.instance.get('/api/pppoe/users/online-status', query: {'usernames': part.join(',')});
      if (res is! Map<String, dynamic> || res['online'] is! List) return null;
      final status = res['statusMap'];
      final uncertain = res['unknown'];
      if (uncertain is! List || status is! Map) return null;
      unknown.addAll(uncertain.whereType<String>());
      unknown.addAll(part.where((name) => !status.containsKey(name)));
      online.addAll((res['online'] as List).map((e) => e.toString()));
    }
    return (online: online, unknown: unknown);
  } on ApiException catch (_) {
    return null;
  }
}
