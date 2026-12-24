/// A tour through the 3D of a workspace's plans, as `GET /v1/tours` answers it (docs/3d-architecture.md §16).
library;

import 'package:vector_math/vector_math.dart' show Vector3;

import 'camera.dart';

Map<String, Object?> _map(Object? o) => o is Map ? o.cast<String, Object?>() : const {};
Iterable<Object?> _list(Object? o) => o is List ? o : const [];
Vector3 _v3(Object? o) => o is List && o.length >= 3 && o.every((v) => v is num)
    ? Vector3((o[0]! as num).toDouble(), (o[1]! as num).toDouble(), (o[2]! as num).toDouble())
    : Vector3.zero();

/// How one goes about in a scene: around a point, on foot, or in flight.
enum ViewMode {
  orbit,
  walk,
  fly;

  static ViewMode read(Object? o) => values.where((m) => m.name == o).firstOrNull ?? orbit;
}

class TourStop {
  TourStop(Map<String, Object?> m)
      : id = m['id'] as String? ?? '',
        title = m['title'] as String? ?? '',
        text = m['text'] as String? ?? '',
        planUid = m['plan_uid'] as String? ?? '',
        recordUid = m['record_uid'] as String?,
        recordName = [_map(m['record'])['name'], _map(m['record'])['key']].whereType<String>().where((t) => t.isNotEmpty).firstOrNull,
        mode = ViewMode.read(m['mode']),
        eye = _v3(_map(m['camera'])['t']),
        target = _v3(_map(m['camera'])['target']),
        dwell = Duration(milliseconds: ((m['dwell_s'] is num ? (m['dwell_s']! as num).toDouble() : 8.0).clamp(2.0, 600.0) * 1000).round()),
        also = [for (final u in _list(m['also'])) if (u is String) u],
        unread = m['origin'] == 'ask';

  final String id, title, text, planUid;

  /// What it is about; null also when this person may not see it.
  final String? recordUid, recordName;
  final ViewMode mode;

  /// Where it is looked from and at, in metres in the plan's frame.
  final Vector3 eye, target;

  /// How long it lasts when the tour plays by itself.
  final Duration dwell;

  /// Other records pointed out here.
  final List<String> also;

  /// Written by Ask ARGUS, and read by nobody yet.
  final bool unread;

  OrbitCamera get camera {
    final c = OrbitCamera.from(eye, target);
    return mode == ViewMode.orbit ? c : c.near4;
  }
}

class Tour {
  Tour(Map<String, Object?> m)
      : uid = m['uid'] as String? ?? '',
        name = m['name'] as String? ?? '',
        description = m['description'] as String?,
        published = m['published'] == true,
        stops = [for (final s in _list(m['stops'])) TourStop(_map(s))],
        leftOut = m['left_out'] is num ? (m['left_out']! as num).toInt() : 0;

  final String uid, name;
  final String? description;
  final bool published;
  final List<TourStop> stops;

  /// Stops on plans this person may not see.
  final int leftOut;
}

/// The language a text is in, for the voice that reads it: Italian or English, by its small words; as on the web.
String languageOf(String text) {
  final words = RegExp(r'\p{L}+', unicode: true).allMatches(text.toLowerCase()).map((m) => m[0]!).toList();
  int of(Set<String> these) => words.where(these.contains).length;
  return of(const {'il', 'la', 'di', 'che', 'è', 'per', 'un', 'una', 'con', 'del', 'della', 'sono', 'gli', 'qui', 'nel'}) >
          of(const {'the', 'of', 'and', 'is', 'to', 'in', 'it', 'that', 'are', 'with', 'for', 'here', 'its', 'from'})
      ? 'it-IT'
      : 'en-GB';
}
