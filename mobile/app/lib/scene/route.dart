/// A way to walk to a record, as `GET /v1/routes` answers it.
library;

import 'dart:math' as math;

Map<String, Object?> _map(Object? o) => o is Map ? o.cast<String, Object?>() : const {};
Iterable<Map<String, Object?>> _maps(Object? o) => o is List ? o.map(_map) : const [];
double _num(Object? o) => o is num ? o.toDouble() : 0;
String? _called(Object? o) {
  final m = _map(o);
  return [m['name'], m['key']].whereType<String>().where((t) => t.isNotEmpty).firstOrNull;
}

/// The part of the way on one plan.
class RouteLeg {
  RouteLeg(Map<String, Object?> m)
      : planUid = _map(m['plan'])['uid'] as String? ?? '',
        planName = _map(m['plan'])['name'] as String? ?? '',
        metres = _num(m['m']),
        points = [for (final p in m['points'] is List ? m['points']! as List : const []) if (p is List && p.length >= 2) (_num(p[0]), _num(p[1]))],
        by = [for (final b in _maps(m['by'])) if (b['name'] is String) b['name']! as String],
        thenKind = _map(m['then'])['kind'] as String?,
        thenPlan = _map(m['then'])['to_plan'] as String?;

  final String planUid, planName;
  final double metres;

  /// Metres on that plan: across, and down the drawing.
  final List<(double, double)> points;

  /// The doors, stairs and lifts it goes by that have a name.
  final List<String> by;

  /// How it goes on to the next plan: door, exit, stairs, lift, ramp.
  final String? thenKind, thenPlan;
}

class RouteAnswer {
  RouteAnswer(Map<String, Object?> m, {this.onDevice = false})
      : from = _called(m['from']),
        to = _called(m['to']) ?? '',
        found = m['found'] == true,
        reason = m['reason'] as String?,
        metres = _num(m['m']),
        minutes = _num(m['minutes']).round(),
        legs = [for (final l in _maps(m['legs'])) RouteLeg(l)],
        restricted = [for (final r in _maps(m['restricted'])) (name: _called(r) ?? '', why: r['uid'] == null ? null : r['why'] as String?)],
        unsure = [for (final u in m['unsure'] is List ? m['unsure']! as List : const []) if (u is String) u];

  /// Found by the device from what it kept, with no network: what was closed since is not known.
  final bool onDevice;

  final String? from;
  final String to;
  final bool found;

  /// Why there is no way.
  final String? reason;
  final double metres;
  final int minutes;
  final List<RouteLeg> legs;

  /// What it goes through that is not entered freely.
  final List<({String name, String? why})> restricted;
  final List<String> unsure;
}

/// Where one is after [m] metres of a way, and whether that is its end.
({(double, double) at, bool done}) along(List<(double, double)> way, double m) {
  var left = m;
  for (var k = 0; k + 1 < way.length; k++) {
    final a = way[k], b = way[k + 1], long = _apart(a, b);
    if (left <= long && long > 0) return (at: (a.$1 + (b.$1 - a.$1) * left / long, a.$2 + (b.$2 - a.$2) * left / long), done: false);
    left -= long;
  }
  return (at: way.last, done: true);
}

double _apart((double, double) a, (double, double) b) => math.sqrt(math.pow(b.$1 - a.$1, 2) + math.pow(b.$2 - a.$2, 2));

double lengthOf(List<(double, double)> way) => [for (var k = 0; k + 1 < way.length; k++) _apart(way[k], way[k + 1])].fold(0, (a, b) => a + b);

/// From where one stands at a stop of a tour to where one stands at the next: along the way between what they are
/// about, without its ends, which are those things themselves.
List<(double, double)> tourWay((double, double) from, List<(double, double)> way, (double, double) to) =>
    [from, if (way.length > 2) ...way.sublist(1, way.length - 1), to];
