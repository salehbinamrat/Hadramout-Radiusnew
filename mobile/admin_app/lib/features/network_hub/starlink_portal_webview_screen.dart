import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../core/api/api_client.dart';

const _profilesPath = '/api/network/starlink/profiles';
const _starlinkHomeUrl = 'https://www.starlink.com/account/home';
const _starlinkBillingUrl = 'https://www.starlink.com/account/billing';

/// Isolated in-app Starlink Portal WebView mirroring the "Starlink Cash" workflow:
/// - User signs in directly on starlink.com (passwords are NEVER stored or intercepted).
/// - Once the Home page renders (ACC- + Balance Due detected), automatically captures
///   the read-only billing text and syncs it to /api/network/starlink/profiles/[id].
/// - Supports Desktop View toggle, Billing/Card page shortcut, WhatsApp, and Sign Out
///   (clearing WebView cookies cleanly).
class StarlinkPortalWebViewScreen extends StatefulWidget {
  const StarlinkPortalWebViewScreen({
    super.key,
    required this.profile,
    this.clearCookiesOnStart = false,
  });

  final Map<String, dynamic> profile;
  final bool clearCookiesOnStart;

  @override
  State<StarlinkPortalWebViewScreen> createState() => _StarlinkPortalWebViewScreenState();
}

class _StarlinkPortalWebViewScreenState extends State<StarlinkPortalWebViewScreen> {
  late final WebViewController _controller;
  final WebViewCookieManager _cookieManager = WebViewCookieManager();

  bool _loading = true;
  bool _syncing = false;
  bool _syncedOnce = false;
  bool _desktopMode = false;
  String _statusBanner = 'سجّل الدخول في حساب ستارلينك ليتم سحب بيانات الفاتورة تلقائيًا';

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (request) {
            final uri = Uri.tryParse(request.url);
            if (uri == null || (uri.scheme != 'https' && uri.scheme != 'http')) {
              return NavigationDecision.prevent;
            }
            return NavigationDecision.navigate;
          },
          onPageStarted: (_) {
            if (mounted) setState(() => _loading = true);
          },
          onPageFinished: (url) async {
            if (!mounted) return;
            setState(() => _loading = false);
            if (url.contains('starlink.com/account') && !_syncedOnce) {
              await _attemptAutoCapture(silent: true);
            }
          },
        ),
      );
    _initSession();
  }

  Future<void> _initSession() async {
    if (widget.clearCookiesOnStart) {
      await _cookieManager.clearCookies();
    }
    await _controller.loadRequest(Uri.parse(_starlinkHomeUrl));
  }

  String _decodeJsString(Object? raw) {
    if (raw == null) return '';
    final str = raw.toString();
    try {
      final decoded = jsonDecode(str);
      if (decoded is String) return decoded;
    } catch (_) {}
    return str;
  }

  Future<void> _attemptAutoCapture({bool silent = false}) async {
    if (_syncing) return;
    try {
      final rawBody = await _controller.runJavaScriptReturningResult(
        'document.body ? document.body.innerText : ""',
      );
      final pageText = _decodeJsString(rawBody).trim();
      final hasAccount = RegExp(r'ACC-\d{4,12}-\d{3,10}-\d{1,4}', caseSensitive: false).hasMatch(pageText);
      final hasBalance = RegExp(r'(Balance\s+Due|US\$|₱|\$\s*\d)', caseSensitive: false).hasMatch(pageText);

      if (!hasAccount && !hasBalance) {
        if (!silent && mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('انتظر تحميل صفحة Home في ستارلينك ثم أعد المحاولة.')),
          );
        }
        return;
      }

      if (mounted) {
        setState(() {
          _syncing = true;
          _statusBanner = 'جارٍ مزامنة بيانات الحساب والفاتورة...';
        });
      }

      final id = widget.profile['id'].toString();
      await ApiClient.instance.patch('$_profilesPath/$id', data: {
        'action': 'save_session',
        'rawText': pageText,
      });

      if (!mounted) return;
      setState(() {
        _syncing = false;
        _syncedOnce = true;
        _statusBanner = 'تمت مزامنة حساب ستارلينك بنجاح (صالحة للتجديد 15 يومًا)';
      });

      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          backgroundColor: Colors.teal,
          content: Text('تمت قراءة وتحديث بيانات حساب ستارلينك تلقائيًا.'),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _syncing = false);
      if (!silent) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('تعذّرت المزامنة: $e')),
        );
      }
    }
  }

  Future<void> _toggleDesktopMode() async {
    setState(() => _desktopMode = !_desktopMode);
    await _controller.setUserAgent(
      _desktopMode
          ? 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
          : null,
    );
    await _controller.reload();
  }

  Future<void> _signOutSession() async {
    await _cookieManager.clearCookies();
    await _controller.clearLocalStorage();
    final id = widget.profile['id'].toString();
    try {
      await ApiClient.instance.patch('$_profilesPath/$id', data: {'action': 'sign_out'});
    } catch (_) {}
    if (!mounted) return;
    setState(() {
      _syncedOnce = false;
      _statusBanner = 'تم تسجيل الخروج ومسح جلسة هذا الملف';
    });
    await _controller.loadRequest(Uri.parse(_starlinkHomeUrl));
  }

  Future<void> _openWhatsApp() async {
    final wa = widget.profile['whatsappUrl']?.toString();
    if (wa == null || wa.isEmpty) return;
    final uri = Uri.tryParse(wa);
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) {
    final profileName = (widget.profile['name'] ?? 'حساب ستارلينك').toString();
    final hasWa = (widget.profile['whatsappUrl']?.toString() ?? '').isNotEmpty;

    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_forward_rounded),
          onPressed: () => Navigator.of(context).pop(_syncedOnce),
        ),
        title: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          decoration: BoxDecoration(
            border: Border.all(color: Colors.teal.shade700, width: 1.5),
            borderRadius: BorderRadius.circular(24),
          ),
          child: Text(
            profileName,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
          ),
        ),
        actions: [
          IconButton(
            tooltip: 'تحديث الصفحة',
            icon: const Icon(Icons.refresh_rounded),
            onPressed: () => _controller.reload(),
          ),
          PopupMenuButton<String>(
            icon: const Icon(Icons.menu_rounded),
            onSelected: (value) async {
              switch (value) {
                case 'sync':
                  await _attemptAutoCapture(silent: false);
                  break;
                case 'wa':
                  await _openWhatsApp();
                  break;
                case 'billing':
                  await _controller.loadRequest(Uri.parse(_starlinkBillingUrl));
                  break;
                case 'desktop':
                  await _toggleDesktopMode();
                  break;
                case 'signout':
                  await _signOutSession();
                  break;
              }
            },
            itemBuilder: (_) => [
              const PopupMenuItem(
                value: 'sync',
                child: ListTile(
                  dense: true,
                  leading: Icon(Icons.sync_rounded, color: Colors.teal),
                  title: Text('مزامنة فورية الآن'),
                ),
              ),
              if (hasWa)
                const PopupMenuItem(
                  value: 'wa',
                  child: ListTile(
                    dense: true,
                    leading: Icon(Icons.chat_rounded, color: Colors.green),
                    title: Text('مراسلة واتساب'),
                  ),
                ),
              const PopupMenuItem(
                value: 'billing',
                child: ListTile(
                  dense: true,
                  leading: Icon(Icons.credit_card_rounded, color: Colors.teal),
                  title: Text('تغيير البطاقة الائتمانية'),
                ),
              ),
              PopupMenuItem(
                value: 'desktop',
                child: ListTile(
                  dense: true,
                  leading: Icon(
                    _desktopMode ? Icons.check_box_rounded : Icons.check_box_outline_blank_rounded,
                  ),
                  title: const Text('عرض سطح المكتب'),
                ),
              ),
              const PopupMenuItem(
                value: 'signout',
                child: ListTile(
                  dense: true,
                  leading: Icon(Icons.logout_rounded, color: Colors.red),
                  title: Text('تسجيل خروج', style: TextStyle(color: Colors.red)),
                ),
              ),
            ],
          ),
        ],
      ),
      body: Column(
        children: [
          Container(
            width: double.infinity,
            color: _syncedOnce ? Colors.teal.shade700 : Colors.blueGrey.shade800,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _statusBanner,
                    style: const TextStyle(color: Colors.white, fontSize: 12),
                  ),
                ),
                TextButton(
                  style: TextButton.styleFrom(foregroundColor: Colors.white),
                  onPressed: _syncing ? null : () => _attemptAutoCapture(silent: false),
                  child: Text(_syncing ? '...' : 'مزامنة'),
                ),
              ],
            ),
          ),
          if (_loading) const LinearProgressIndicator(minHeight: 2),
          Expanded(child: WebViewWidget(controller: _controller)),
        ],
      ),
    );
  }
}
