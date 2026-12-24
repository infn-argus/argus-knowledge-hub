/// Finding records in a scene by what is typed; the same rules as the web's webapp/src/scene/find.ts.
library;

import 'document.dart';

const _plain = {
  'a': 'àáâãäåā', 'c': 'çćč', 'e': 'èéêëēę', 'i': 'ìíîïī', 'n': 'ñń', 'o': 'òóôõöøō', 's': 'śš', 'u': 'ùúûüū', 'y': 'ýÿ', 'z': 'źżž',
};
final _accents = {for (final MapEntry(key: to, value: from) in _plain.entries) for (final c in from.split('')) c: to};
final _other = RegExp(r'[^\p{L}\p{N}]', unicode: true), _brackets = RegExp(r'\([^)]*\)');

String _squash(String s) => s.toLowerCase().split('').map((c) => _accents[c] ?? c).join().replaceAll(_other, '');

/// Numbers within a name count as numbers: Q2 before Q10.
int _byName(String a, String b) {
  String key(String s) => s.toLowerCase().replaceAllMapped(RegExp(r'\d+'), (m) => m[0]!.padLeft(12, '0'));
  return key(a).compareTo(key(b));
}

/// The records whose key, name or type hold every word typed, whatever their separators and accents ("ac 43" finds
/// LNF-AC-0043). Fewer than two letters or digits find nothing. Those whose key or name holds it come first.
List<SceneRecord> findIn(Iterable<SceneRecord> records, String text) {
  final words = [for (final w in text.split(RegExp(r'\s+'))) if (_squash(w).isNotEmpty) _squash(w)];
  if (words.join().length < 2) return const [];
  bool all(String s) => words.every(s.contains);
  int rank(SceneRecord r) {
    final key = _squash(r.key ?? ''), name = r.name ?? '';
    // What only mentions it in brackets ("valve TCV-2 (structure AS-2)") comes after what is called so.
    if (all(key) || all(_squash(name.replaceAll(_brackets, '')))) return 0;
    if (all(_squash(name))) return 1;
    return all('$key ${_squash(name)} ${_squash(r.type ?? '')}') ? 2 : 3;
  }

  final found = [for (final r in records) (r, rank(r))].where((x) => x.$2 < 3).toList()
    ..sort((a, b) => a.$2 != b.$2 ? a.$2 - b.$2 : _byName(a.$1.key ?? a.$1.title, b.$1.key ?? b.$1.title));
  return [for (final x in found) x.$1];
}
