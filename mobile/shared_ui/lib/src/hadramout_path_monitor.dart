part of 'hadramout_connection.dart';

/// One monitor per application API client. It never retains request bodies,
/// tokens or cookies, and only the separate anonymous probe may be retried.
class HadramoutPathMonitor with WidgetsBindingObserver {
  HadramoutPathMonitor(
    this._dio,
    this._session, {
    required this.role,
    required this.persist,
    required this.onMoved,
    this.probe = probeHadramoutConnection,
    this.now = DateTime.now,
    this.stability = const Duration(seconds: 2),
  }) {
    _session.addListener(_invalidate);
    _dio.interceptors.add(_guard);
  }

  final Dio _dio;
  final PrivateUploadSession _session;
  final String role;
  final Future<void> Function(String) persist;
  final VoidCallback onMoved;
  final Future<HadramoutConnectionInfo> Function(String, String) probe;
  final DateTime Function() now;
  final Duration stability;

  HadramoutPaths? _pair;
  HadramoutPaths? get current => _pair?.role == role ? _pair : null;
  bool _changing = false, _checking = false, _foreground = true;
  bool _failed = false;
  int _epoch = 0, _activity = 0, _inFlight = 0, _outages = 0;
  Timer? _retry;
  DateTime? _nextProbe;
  DateTime? _nextReturn;
  final _requests = Expando<int>();

  static bool _gateway(int? status) => const {502, 503, 504}.contains(status);
  static bool _transport(DioException e) =>
      e.type == DioExceptionType.connectionError ||
      e.type == DioExceptionType.connectionTimeout ||
      e.type == DioExceptionType.receiveTimeout ||
      e.type == DioExceptionType.sendTimeout ||
      e.type == DioExceptionType.badCertificate ||
      e.error is SocketException ||
      e.error is HandshakeException ||
      _gateway(e.response?.statusCode);

  static bool _write(RequestOptions options) =>
      !const {'GET', 'HEAD', 'OPTIONS'}.contains(options.method.toUpperCase()) &&
      !RegExp(r'/(auth|login|logout|verify-otp)(/|$)').hasMatch(options.uri.path);

  static bool uncertainWrite(DioException error) =>
      _write(error.requestOptions) && _transport(error);

  // Last request gate, after asynchronous token/cookie lookup and the
  // existing session generation guards. Refuse requests during a cutover.
  late final _guard = InterceptorsWrapper(
    onRequest: (options, handler) {
      if (_changing ||
          HadramoutEndpoint.needsVerification(_dio) ||
          (_pair != null && options.uri.origin != _pair!.active.origin)) {
        handler.reject(DioException(
          requestOptions: options,
          type: DioExceptionType.cancel,
          error: const HadramoutConnectionException('تحقق من الربط ثم سجل الدخول.'),
        ));
        if (!_changing) _checkLocked();
        return;
      }
      if (_pair != null) {
        _requests[options] = _epoch;
        _activity++;
        _inFlight++;
      }
      handler.next(options);
    },
    onResponse: (response, handler) {
      final failed = _gateway(response.statusCode);
      final status = response.statusCode ?? 0;
      _finished(response.requestOptions, failed,
          healthy: status >= 200 && status < 300);
      if (_pair != null && failed && _write(response.requestOptions)) {
        handler.reject(DioException(
          requestOptions: response.requestOptions,
          response: response,
          type: DioExceptionType.badResponse,
        ));
        return;
      }
      handler.next(response);
    },
    onError: (error, handler) {
      _finished(error.requestOptions, _transport(error));
      handler.next(error);
    },
  );

  void _finished(RequestOptions options, bool failed, {bool healthy = false}) {
    if (_requests[options] != _epoch) return;
    _requests[options] = null;
    _inFlight--;
    _failed |= failed;
    if (_inFlight == 0 &&
        (_failed || (healthy && _pair?.viaCloud == true && options.method == 'GET'))) {
      unawaited(check());
    }
  }

  void _invalidate() {
    _epoch++;
    _inFlight = 0;
    _failed = false;
    _retry?.cancel();
  }

  void _bind(String saved) {
    _invalidate();
    if (_pair != null) WidgetsBinding.instance.removeObserver(this);
    _pair = HadramoutPaths.read(saved);
    _outages = 0;
    _nextProbe = null;
    _nextReturn = now().add(const Duration(minutes: 1));
    if (_pair != null) {
      WidgetsBinding.instance.addObserver(this);
      _foreground = WidgetsBinding.instance.lifecycleState == null ||
          WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
      if (HadramoutEndpoint.needsVerification(_dio)) _backOff();
    }
  }

  Future<void> start(String saved) async {
    var active = saved;
    await HadramoutEndpoint.start(_dio, saved, role, (value) async {
      await persist(value);
      active = value;
    }, probe: probe, onLocked: _checkLocked);
    _bind(active);
  }

  /// A manual change invalidates any health result still in flight.
  Future<void> configure(String saved) async {
    if (_changing) throw const HadramoutConnectionException('يجري تغيير المسار.');
    final pair = HadramoutPaths.read(saved);
    if (pair != null && pair.role != role) {
      throw const HadramoutConnectionException('رمز الربط مخصص لتطبيق آخر.');
    }
    _changing = true;
    _invalidate();
    try {
      await persist(saved);
      _bind(saved);
    } finally {
      _changing = false;
    }
  }

  void _backOff() {
    // Three automatic recovery checks per outage. Continued use and app
    // resume can request further probes, capped at one per minute.
    if (_outages < 6) _outages++;
    final delay = Duration(seconds: _outages == 6 ? 60 : 1 << _outages);
    _nextProbe = now().add(delay);
    _retry?.cancel();
    if (_foreground && _outages <= 3) {
      _retry = Timer(delay, _checkLocked);
    }
  }

  void _checkLocked() {
    _failed = true;
    unawaited(check());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground) {
      unawaited(check());
    } else {
      _activity++;
      _retry?.cancel();
    }
  }

  /// Do not change the adapter in the middle of another request, or use a
  /// delayed probe result after logout, new credentials or a manual edit.
  Future<void> check() async {
    final pair = _pair;
    if (pair == null || !_foreground || _changing || _checking || _inFlight > 0) return;
    final at = now();
    if (_nextProbe?.isAfter(at) == true) return;
    if (!_failed && _nextReturn?.isAfter(at) == true) return;
    _checking = true;
    final epoch = _epoch;
    final activity = _activity;
    try {
      final selected = await pair.select(role, probe: probe, pause: stability);
      if (_epoch != epoch || !_foreground || _inFlight != 0) return;
      if (_activity != activity) {
        // A newer call could have succeeded, including sign-in. Do not
        // cut over using older evidence or invalidate its result.
        if (_failed) _backOff();
        return;
      }
      if (selected == null) {
        HadramoutEndpoint._locked[_dio] = true;
        _backOff();
        return;
      }
      if (selected == pair.stored) {
        HadramoutEndpoint._locked[_dio] = false;
        _outages = 0;
        _failed = false;
        _retry?.cancel();
        _nextProbe = at.add(const Duration(seconds: 5));
        _nextReturn = at.add(const Duration(minutes: 1));
        return;
      }
      // The app's own setter clears the previous credentials and invalidates
      // pending uploads before persisting the trusted endpoint and adapter.
      await configure(selected);
      onMoved();
    } catch (_) {
      // Storage errors must not enable the new connection or replay a write.
      HadramoutEndpoint._locked[_dio] = true;
      _backOff();
    } finally {
      _checking = false;
    }
  }

  void dispose() {
    _invalidate();
    if (_pair != null) WidgetsBinding.instance.removeObserver(this);
    _pair = null;
    _session.removeListener(_invalidate);
    _dio.interceptors.remove(_guard);
  }
}
