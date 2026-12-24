import 'dart:convert';

import 'package:crypto/crypto.dart' show sha256;

import '../core/local_store.dart';
import 'caching_client.dart';

/// A floor plan opened on this phone, and so kept on it.
typedef KeptPlan = ({String uid, String name, bool in3d, DateTime at});

/// The floor plans a person opened, the last first: without a network, how they are found again. Only their names, with
/// the saved copies and gone with them (a sign-out, a change of what the person may do, the retention).
class KeptPlans {
  KeptPlans(this._store, {required this.scope, required this.retention});

  final LocalStore _store;
  final String Function() scope;
  final Duration retention;
  static const _most = 12;

  String get _key => '${CachingClient.prefix}plans.${sha256.convert(utf8.encode(scope()))}';

  Future<List<KeptPlan>> read() async {
    final raw = await _store.read(_key);
    if (raw == null) return const [];
    final now = DateTime.now().toUtc();
    return [
      for (final p in ((jsonDecode(raw) as Map)['plans'] as List).cast<Map>())
        if (DateTime.parse(p['at'] as String) case final at when now.difference(at) <= retention)
          (uid: p['uid'] as String, name: p['name'] as String, in3d: p['3d'] == true, at: at),
    ];
  }

  Future<void> opened(String uid, String name, {required bool in3d}) async =>
      _write([(uid: uid, name: name, in3d: in3d, at: DateTime.now().toUtc()), for (final p in await read()) if (p.uid != uid) p]);

  /// Not there, or not this person's to see any more.
  Future<void> forget(String uid) async {
    final all = await read();
    if (all.any((p) => p.uid == uid)) await _write([for (final p in all) if (p.uid != uid) p]);
  }

  Future<void> _write(List<KeptPlan> plans) => _store.write(
      _key,
      jsonEncode({
        'at': DateTime.now().toUtc().toIso8601String(),
        'plans': [for (final p in plans.take(_most)) {'uid': p.uid, 'name': p.name, '3d': p.in3d, 'at': p.at.toIso8601String()}],
      }));
}
