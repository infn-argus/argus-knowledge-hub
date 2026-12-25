import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart' show sha256;
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart' show parseHttpDate;

import '../core/local_store.dart';

/// Keeps a copy of the records the person opened, and serves it when ARGUS cannot be reached
/// (flutter-app-design §5.1). It sits under the generated client, so every screen gets the same
/// behaviour without knowing about it.
///
/// - Only reads of records and of the person's own work are kept. Searches, lookups by label,
///   the assistant and uploads are never kept.
/// - A copy holds only what the server sent this person, so a restricted record they may not read
///   is never on the device (A72).
/// - A copy older than the offline retention (U22) is not served, and is removed.
/// - Every answer tells [onReachable] whether ARGUS answered, and [onServerTime] the server's clock,
///   so pending commands can be stamped in server time.
class CachingClient extends http.BaseClient {
  CachingClient(
    this._inner,
    this._store, {
    required this.retention,
    required this.scope,
    this.onReachable,
    this.onServerTime,
    this.maxEntries = 400,
    this.fresh = Duration.zero,
    this.maxBytes = 24 << 20,
    LocalStore? marks,
  }) : _marks = marks ?? _store;

  /// How long a copy is served instead of asking ARGUS again (U23): going back to a screen, or between
  /// tabs, need not cost a request. Any change sent from here (anything but a read) makes every copy taken
  /// before it stale, so what the person just did is never hidden by what they saw a moment earlier.
  final Duration fresh;
  DateTime _lastWrite = DateTime.fromMillisecondsSinceEpoch(0, isUtc: true);

  final http.Client _inner;
  final LocalStore _store;

  /// Where what the person may do is remembered: longer than any copy.
  final LocalStore _marks;
  final Duration retention;

  /// Whose copies these are (workspace and person): another scope never sees them.
  final String Function() scope;
  final void Function(bool reachable)? onReachable;
  final void Function(DateTime serverNow)? onServerTime;
  final int maxEntries;

  /// A larger answer is not kept (a browser has room for little).
  final int maxBytes;

  static const prefix = 'argus.cache.';
  static const offlineHeader = 'x-argus-offline-copy';

  static final _kept = [
    RegExp(r'^/v1/me(/workspaces)?$'),
    RegExp(r'^/v1/assets/[^/]+$'),
    RegExp(r'^/v1/hub/(assets|tickets|documents)/[^/]+/context$'),
    RegExp(r'^/v1/installations$'),
    RegExp(r'^/v1/issues$'),
    RegExp(r'^/v1/issues/[^/]+(/(comments|attachments|transitions))?$'),
    RegExp(r'^/v1/documents/[^/]+(/current)?$'),
    RegExp(r'^/v1/schemas$'),
    RegExp(r'^/v1/ledger/review/mine$'),
    RegExp(r'^/v1/notifications$'),
    RegExp(r'^/v1/links/resolve$'),
    // Where a record is indoors, and the floor plans with their 3D.
    RegExp(r'^/v1/assets/[^/]+/indoors$'),
    RegExp(r'^/v1/plans/[^/]+(/(image|scene|scene3d|ways/kept))?$'),
    RegExp(r'^/v1/geometry/blobs/[^/]+$'),
    RegExp(r'^/v1/tours$'),
  ];

  /// Always asked about: a plan drawn or a thing moved a moment ago is shown as it is now.
  static final _indoors = RegExp(r'^/v1/(plans/|geometry/|tours$|assets/[^/]+/indoors$)');

  /// Large and seldom changed: asked for again only if they are not what the copy is.
  static final _large = RegExp(r'^/v1/(plans/[^/]+/(image|scene3d|ways/kept)|geometry/blobs/[^/]+)$');

  static bool keeps(Uri url) => _kept.any((r) => r.hasMatch(url.path));

  /// Whether a copy of this is here that would be served without a network.
  Future<bool> holds(Uri url) async {
    final at = await _store.keptAt(_key(url));
    return at != null && DateTime.now().toUtc().difference(at.toUtc()) <= retention;
  }

  String _key(Uri url) => '$prefix${sha256.convert(utf8.encode('${scope()}|$url'))}';

  /// The server's word for what the person may do in this workspace, when the copies were taken.
  static const scopeHeader = 'x-argus-scope';
  static const _scopePrefix = 'argus.cache-scope.';
  final _scopes = <String, String>{};

  /// Something the person might do or see has changed: a copy may hold what is no longer theirs, so none is kept
  /// (docs/3d-architecture.md §9.6). Before the answer that tells so is shown.
  /// Whether that happened.
  Future<bool> _sameScope(http.BaseRequest request, String? said) async {
    if (said == null) return false;
    // Each workspace asked about has its own.
    final about = '${scope()}|${request.headers['x-workspace-id'] ?? ''}';
    final key = '$_scopePrefix${sha256.convert(utf8.encode(about))}', was = _scopes[key] ?? await _marks.read(key);
    if (was == said) {
      _scopes[key] = said;
      return false;
    }
    if (was != null) await _store.clear(prefix);
    await _marks.write(key, said);
    _scopes[key] = said;
    return was != null;
  }

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final cacheable = request.method == 'GET' && keeps(request.url), whose = scope();
    if (request.method != 'GET' && request.method != 'HEAD') {
      _lastWrite = DateTime.now().toUtc();
    } else if (cacheable && fresh > Duration.zero && !_indoors.hasMatch(request.url.path)) {
      final copy = await _copy(request.url, freshOnly: true);
      if (copy != null) return copy;
    }
    final saved = cacheable && _large.hasMatch(request.url.path) ? await _saved(request.url) : null;
    final etag = saved?['etag'] as String?;
    if (etag != null) request.headers['if-none-match'] = etag;
    http.StreamedResponse response;
    try {
      response = await _inner.send(request);
    } catch (e) {
      if (e is! http.ClientException && e is! TimeoutException && !e.toString().contains('SocketException')) {
        rethrow;
      }
      onReachable?.call(false);
      if (cacheable) {
        final copy = await _copy(request.url);
        if (copy != null) return copy;
      }
      rethrow;
    }
    onReachable?.call(true);
    final date = response.headers['date'];
    if (date != null && onServerTime != null) {
      try {
        onServerTime!(parseHttpDate(date));
      } catch (_) {}
    }
    final dropped = await _sameScope(request, response.headers[scopeHeader]);
    // What was read from the copy is what the server would send this person now.
    if (etag != null && response.statusCode == 304) return _unchanged(request.url, saved!, dropped);
    if (!cacheable || response.statusCode != 200) {
      // A record that is gone, or no longer visible, is gone from the device too.
      if (cacheable && (response.statusCode == 404 || response.statusCode == 403)) {
        await _forget(request.url);
      }
      return response;
    }
    final bytes = await response.stream.toBytes();
    // Signed out, or in another workspace, while it was on its way: nothing of it stays on the device.
    if (bytes.length <= maxBytes && scope() == whose) await _keep(request.url, response, bytes);
    return http.StreamedResponse(Stream.value(bytes), response.statusCode,
        headers: response.headers, request: response.request, reasonPhrase: response.reasonPhrase);
  }

  Future<Map<String, dynamic>?> _saved(Uri url) async {
    final raw = await _store.read(_key(url));
    return raw == null ? null : jsonDecode(raw) as Map<String, dynamic>;
  }

  /// The copy is what the server has: served as its answer, and kept from now.
  Future<http.StreamedResponse> _unchanged(Uri url, Map<String, dynamic> m, bool dropped) async {
    final now = DateTime.now().toUtc();
    if (dropped || now.difference(DateTime.parse(m['at'] as String)) > const Duration(hours: 12)) {
      await _store.write(_key(url), jsonEncode({...m, 'at': now.toIso8601String()}));
    }
    return http.StreamedResponse(Stream.value(base64Decode(m['body'] as String)), 200, headers: {
      'content-type': (m['type'] as String?) ?? 'application/json',
      'etag': m['etag'] as String,
    });
  }

  /// Removes a copy; with a plan, all that is kept of it and the models it was drawn with: what still shows one
  /// gets it again.
  Future<void> _forget(Uri url) async {
    final plan = RegExp(r'^/v1/plans/[^/]+').stringMatch(url.path);
    if (plan != null && (url.path == plan || url.path.endsWith('/scene3d'))) {
      final m = await _saved(url.resolve('$plan/scene3d'));
      final body = m == null ? '' : utf8.decode(base64Decode(m['body'] as String), allowMalformed: true);
      for (final h in {for (final x in RegExp(r'sha256:([0-9a-f]{64})').allMatches(body)) x[1]!}) {
        await _store.delete(_key(url.resolve('/v1/geometry/blobs/$h')));
      }
      for (final part in ['', '/image', '/scene', '/scene3d', '/ways/kept']) {
        await _store.delete(_key(url.resolve('$plan$part')));
      }
    }
    await _store.delete(_key(url));
  }

  Future<void> _keep(Uri url, http.StreamedResponse r, List<int> bytes) async {
    await _store.write(
        _key(url),
        jsonEncode({
          'at': DateTime.now().toUtc().toIso8601String(),
          'type': r.headers['content-type'],
          'etag': r.headers['etag'],
          'body': base64Encode(bytes),
        }));
    await _evict();
  }

  Future<http.StreamedResponse?> _copy(Uri url, {bool freshOnly = false}) async {
    final raw = await _store.read(_key(url));
    if (raw == null) return null;
    final m = jsonDecode(raw) as Map<String, dynamic>;
    final at = DateTime.parse(m['at'] as String);
    if (freshOnly) {
      final now = DateTime.now().toUtc();
      if (now.difference(at) > fresh || !at.isAfter(_lastWrite)) return null;
      return http.StreamedResponse(Stream.value(base64Decode(m['body'] as String)), 200, headers: {
        'content-type': (m['type'] as String?) ?? 'application/json',
        if (m['etag'] != null) 'etag': m['etag'] as String,
      });
    }
    if (DateTime.now().toUtc().difference(at) > retention) {
      await _store.delete(_key(url)); // past the retention: hidden, then deleted (§5.6)
      return null;
    }
    final bytes = base64Decode(m['body'] as String);
    return http.StreamedResponse(Stream.value(bytes), 200, headers: {
      'content-type': (m['type'] as String?) ?? 'application/json',
      if (m['etag'] != null) 'etag': m['etag'] as String,
      offlineHeader: at.toIso8601String(),
    });
  }

  Future<void> _evict() async {
    final all = await _store.stamps(prefix);
    if (all.length <= maxEntries) return;
    final dated = all.entries.toList()..sort((a, b) => a.value.compareTo(b.value));
    for (final e in dated.take(all.length - maxEntries)) {
      await _store.forget(e.key);
    }
  }

  /// Remove copies past the retention (run at start and after a sync).
  Future<int> purge() async {
    var n = 0;
    for (final e in (await _store.stamps(prefix)).entries) {
      if (DateTime.now().toUtc().difference(e.value.toUtc()) > retention) {
        await _store.forget(e.key);
        n++;
      }
    }
    return n;
  }

  @override
  void close() => _inner.close();
}
