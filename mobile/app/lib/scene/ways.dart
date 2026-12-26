/// Ways found on the device, without the server (docs/3d-architecture.md §6, §9.6): over the network, the joins and the
/// restricted stretches that `GET /v1/plans/{uid}/ways/kept` gave this person. The rules are the server's
/// (backend/app/scene/ways.py `find`, services/routes.py `route`); test/route_test.dart holds both to the same answers.
library;

import 'dart:math' as math;

import '../i18n/i18n.dart';
import 'route.dart';

const _pace = 1.2, _stairs = 3.0, _lift = 25.0;

typedef Json = Map<String, Object?>;
Json _map(Object? o) => o is Map ? o.cast<String, Object?>() : const {};
List<Json> _maps(Object? o) => o is List ? [for (final x in o) _map(x)] : const [];
double _num(Object? o) => o is num ? o.toDouble() : 0;
double _round(double v, int digits) => double.parse(v.toStringAsFixed(digits));

typedef _At = (double, double);
double _dist(_At a, _At b) => math.sqrt(math.pow(a.$1 - b.$1, 2) + math.pow(a.$2 - b.$2, 2));

/// Why there is no way, in words for the person.
class _NoWay implements Exception {
  _NoWay(this.reason);
  final String reason;
}

/// How one goes from a place to the next: along [edge] of a plan, or by [link] to another plan.
class _Step {
  _Step(this.to, this.metres, this.cost, this.restricted, {this.edge, this.link, this.from = 0, this.until = 0});
  final (String, String) to;
  final double metres, cost, restricted;
  final int? edge, link;

  /// The stretch of the edge it goes along, 0…1.
  final double from, until;
}

class KeptWays {
  KeptWays(Json m)
      : _plans = {for (final p in _maps(m['plans'])) p['uid'].toString(): p},
        _links = _maps(m['links']),
        _areas = _maps(m['areas']),
        _spots = _maps(m['spots']),
        _records = _map(m['records']);

  final Map<String, Json> _plans;
  final List<Json> _links, _areas, _spots;
  final Json _records;

  /// No ways are drawn on the plan they were kept for.
  bool get isEmpty => _plans.isEmpty;

  /// The answer `GET /v1/routes` would give, in its form. [today] as yyyy-mm-dd.
  RouteAnswer route({required String from, required String to, required bool stepFree, required String today}) =>
      RouteAnswer(answer(from: from, to: to, stepFree: stepFree, today: today), onDevice: true);

  Json answer({required String from, required String to, required bool stepFree, required String today}) {
    final about = {'from': _about(from), 'to': _about(to)};
    if (isEmpty) return {...about, 'found': false, 'reason': tr('The ways to walk on this plan are not drawn yet.')};
    try {
      return {...about, 'found': true, ..._route(from, to, stepFree, today)};
    } on _NoWay catch (e) {
      return {...about, 'found': false, 'reason': e.reason};
    }
  }

  Json? _about(String uid) {
    final r = _map(_records[uid]);
    return r.isEmpty ? null : {'uid': uid, 'key': r['key'], 'name': r['name']};
  }

  String _name(String uid) {
    final r = _map(_records[uid]);
    return (r['key'] ?? r['name'] ?? tr('What you look for')).toString();
  }

  Json _spot(String uid) {
    final r = _map(_records[uid]);
    if (r.isEmpty) throw _NoWay(tr('{name} is not on the floor plans kept on this device.', {'name': _name(uid)}));
    return _spots[_num(r['spot']).toInt()];
  }

  Json _join(Json spot, String uid, bool stepFree) {
    final j = _map(spot[stepFree ? 'free' : 'any']);
    if (j.isEmpty) {
      throw _NoWay([
        tr('No way drawn on “{plan}” comes to {name}.', {'plan': _plans[spot['plan']]!['name'], 'name': _name(uid)}),
        if (stepFree) tr('There may be one with steps.'),
      ].join(' '));
    }
    return j;
  }

  static bool _shutNow(Json e, String today) {
    final until = e['closed_until'] as String?;
    return e['closed'] == true && (until == null || until.compareTo(today) >= 0);
  }

  static bool _usable(Json e, bool stepFree, String today) => !_shutNow(e, today) && !(stepFree && e['step_free'] == false);

  /// Whether a point of an edge is in an area that is walked around when it can be: one that only asks for a badge is not.
  bool _keptOut(Json edge, double t) => (edge['through'] is List ? edge['through']! as List : const [])
      .any((i) => i is List && _num(i[1]) <= t && t <= _num(i[2]) && _num(_areas[_num(i[0]).toInt()]['level']) > 1);

  static _At _along(_At a, _At b, double t) => (a.$1 + (b.$1 - a.$1) * t, a.$2 + (b.$2 - a.$2) * t);

  Json _route(String from, String to, bool stepFree, String today) {
    final start = _spot(from), end = _spot(to);
    final a = _join(start, from, stepFree), b = _join(end, to, stepFree);
    final at = <(String, String), _At>{}, closed = <(String, String)>{};
    final near = <(String, String), List<_Step>>{};
    void lay((String, String) p, _Step s, [bool oneWay = false]) {
      (near[p] ??= []).add(s);
      if (!oneWay) {
        (near[s.to] ??= []).add(_Step(p, s.metres, s.cost, s.restricted, edge: s.edge, link: s.link, from: s.until, until: s.from));
      }
    }

    _plans.forEach((uid, plan) {
      for (final n in _maps(plan['nodes'])) {
        at[(uid, n['id'].toString())] = (_num(n['x']), _num(n['z']));
        // Closed stairs or a closed lift only lead nowhere.
        if (!const {'junction', 'stairs', 'lift'}.contains(n['kind']) && _shutNow(n, today)) closed.add((uid, n['id'].toString()));
      }
      final edges = _maps(plan['edges']);
      for (var k = 0; k < edges.length; k++) {
        final e = edges[k], p = (uid, e['a'].toString()), q = (uid, e['b'].toString());
        if (!_usable(e, stepFree, today) || at[p] == null || at[q] == null) continue;
        final on = [
          for (final (name, spot, j) in [('S', start, a), ('E', end, b)])
            if (spot['plan'] == uid && _num(j['edge']).toInt() == k) (_num(j['t']), name),
        ]..sort((x, y) => x.$1 != y.$1 ? x.$1.compareTo(y.$1) : x.$2.compareTo(y.$2));
        for (final (t, name) in on) {
          at[(uid, name)] = _along(at[p]!, at[q]!, t);
          if (t > 0 && t < 1) continue;
          // What is beyond a door is reached by it.
          final corner = t >= 1 ? q : p;
          if (!closed.contains(corner)) lay(corner, _Step((uid, name), 0, 0, 0, edge: k, from: t, until: t));
        }
        final stops = [(0.0, p), for (final (t, name) in on) if (t > 0 && t < 1) (t, (uid, name)), (1.0, q)];
        for (var i = 1; i < stops.length; i++) {
          final (t0, n0) = stops[i - 1];
          final (t1, n1) = stops[i];
          if (closed.contains(n0) || closed.contains(n1)) continue;
          final m = _dist(at[n0]!, at[n1]!);
          final bad = [t0, (t0 + t1) / 2, t1].any((t) => _keptOut(e, t));
          lay(n0, _Step(n1, m, m * (e['kind'] == 'stairs' ? 1.3 : 1), bad ? m : 0, edge: k, from: t0, until: t1), e['one_way'] == true);
        }
      }
    });
    for (var n = 0; n < _links.length; n++) {
      final k = _links[n], p = (k['plan'].toString(), k['node'].toString()), q = (k['to_plan'].toString(), k['to_node'].toString());
      if (at[p] == null || at[q] == null || closed.contains(p) || closed.contains(q)) continue;
      if ((stepFree && k['kind'] == 'stairs') || _shutNow(k, today)) continue;
      final lift = k['kind'] == 'lift', m = _num(k['m']);
      lay(p, _Step(q, lift ? 0 : m, lift ? _lift : _num(k['rise_m']).abs() * _stairs + m, 0, link: n));
    }

    final s = (start['plan'].toString(), 'S'), e = (end['plan'].toString(), 'E');
    final steps = _shortest(near, s, e);
    if (steps == null) {
      throw _NoWay(stepFree
          ? tr('The ways drawn do not join these two places without steps.')
          : tr('The ways drawn do not join these two places.'));
    }

    final unsure = <String>{}, through = <int, String>{};
    final legs = <_Leg>[_Leg(s.$1)];
    void passes(int area) => through.putIfAbsent(area, () => _plans[legs.last.plan]!['name'].toString());
    legs.last
      ..points.addAll([_pair(start['at']), at[s]!])
      ..metres += _num(a['off']);
    for (final n in a['through'] is List ? a['through']! as List : const []) {
      passes(_num(n).toInt());
    }
    var between = 0.0, seconds = 0.0;
    for (final step in steps) {
      if (step.link != null) {
        final k = _links[step.link!], name = _plans[step.to.$1]!['name'];
        legs.last.then = {'kind': k['kind'], 'to_plan': name, 'm': k['m'] == null ? null : _round(_num(k['m']), 1), 'rise_m': k['rise_m']};
        if (k['m'] == null) {
          unsure.add(tr('How far it is from “{place}” to “{other}” is not known, and not counted.',
              {'place': _plans[legs.last.plan]!['name'], 'other': name}));
        } else if (k['outside'] == true && _num(k['m']) > 1) {
          unsure.add(tr('Outside, between buildings, the distance is in a straight line.'));
        }
        between += _num(k['m']);
        if (k['kind'] == 'lift') seconds += 40;
        if (k['kind'] == 'stairs') seconds += _num(k['rise_m']) * 3;
        legs.add(_Leg(step.to.$1));
      }
      final leg = legs.last, plan = _plans[step.to.$1]!;
      leg.points.add(at[step.to]!);
      if (step.edge != null) {
        leg.metres += step.metres;
        final edge = _maps(plan['edges'])[step.edge!];
        if (stepFree && edge['step_free'] == null) unsure.add(tr('Nobody has said whether all of this way is free of steps.'));
        final lo = math.min(step.from, step.until), hi = math.max(step.from, step.until);
        final passed = [
          for (final i in edge['through'] is List ? edge['through']! as List : const [])
            if (i is List && _num(i[1]) <= hi && _num(i[2]) >= lo) (step.from <= step.until ? _num(i[1]) : -_num(i[2]), _num(i[0]).toInt()),
        ]..sort((x, y) => x.$1.compareTo(y.$1));
        for (final (_, n) in passed) {
          passes(n);
        }
      }
      final node = _maps(plan['nodes']).where((n) => n['id'] == step.to.$2).firstOrNull;
      if (node != null && node['kind'] != 'junction') leg.by.add({'kind': node['kind'], 'name': node['name']});
    }
    legs.last
      ..points.add(_pair(end['at']))
      ..metres += _num(b['off']);
    for (final n in b['through'] is List ? b['through']! as List : const []) {
      passes(_num(n).toInt());
    }

    final total = legs.fold(0.0, (n, l) => n + _round(l.metres, 1)) + between;
    seconds += total / _pace;
    final told = through.entries.toList();
    return {
      'm': _round(total, 1),
      'minutes': math.max(1, (seconds / 60).round()),
      'step_free': stepFree,
      'legs': [
        for (final l in legs)
          {
            'plan': {for (final k in const ['uid', 'name', 'level', 'floor_m']) k: _plans[l.plan]![k]},
            'points': [
              for (var i = 0; i < l.points.length; i++)
                if (i == 0 || _dist(l.points[i - 1], l.points[i]) > 0.01) [_round(l.points[i].$1, 2), _round(l.points[i].$2, 2)],
            ],
            'm': _round(l.metres, 1),
            'by': l.by,
            'then': ?l.then,
          },
      ],
      // The strictest first; those as strict in the order they are met.
      'restricted': [
        for (final level in {for (final t in told) _num(_areas[t.key]['level'])}.toList()..sort((x, y) => y.compareTo(x)))
          for (final t in told)
            if (_num(_areas[t.key]['level']) == level) {..._areas[t.key], 'plan': t.value},
      ],
      'unsure': unsure.toList(),
    };
  }

  static _At _pair(Object? o) => o is List && o.length >= 2 ? (_num(o[0]), _num(o[1])) : (0, 0);

  /// The way with the least of it in areas to be kept out of, then the shortest.
  static List<_Step>? _shortest(Map<(String, String), List<_Step>> near, (String, String) s, (String, String) e) {
    final best = <(String, String), (double, double)>{s: (0, 0)}, done = <(String, String)>{};
    final back = <(String, String), ((String, String), _Step)>{};
    bool less((double, double) a, (double, double) b) => a.$1 != b.$1 ? a.$1 < b.$1 : a.$2 < b.$2;
    final queue = <((double, double), (String, String))>[((0, 0), s)];
    while (queue.isNotEmpty) {
      // A heap: the smallest at the top.
      final (cost, p) = queue.first;
      final last = queue.removeLast();
      if (queue.isNotEmpty) {
        var i = 0;
        while (true) {
          var c = 2 * i + 1;
          if (c >= queue.length) break;
          if (c + 1 < queue.length && less(queue[c + 1].$1, queue[c].$1)) c++;
          if (!less(queue[c].$1, last.$1)) break;
          queue[i] = queue[c];
          i = c;
        }
        queue[i] = last;
      }
      if (!done.add(p)) continue;
      if (p == e) break;
      for (final step in near[p] ?? const <_Step>[]) {
        if (done.contains(step.to)) continue;
        final to = (_round(cost.$1 + step.restricted, 6), cost.$2 + step.cost);
        if (best[step.to] != null && !less(to, best[step.to]!)) continue;
        best[step.to] = to;
        back[step.to] = (p, step);
        queue.add((to, step.to));
        for (var i = queue.length - 1; i > 0;) {
          final up = (i - 1) ~/ 2;
          if (!less(queue[i].$1, queue[up].$1)) break;
          final x = queue[i];
          queue[i] = queue[up];
          queue[up] = x;
          i = up;
        }
      }
    }
    if (!done.contains(e)) return null;
    final out = <_Step>[];
    for (var p = e; p != s;) {
      final (q, step) = back[p]!;
      out.add(step);
      p = q;
    }
    return out.reversed.toList();
  }
}

class _Leg {
  _Leg(this.plan);
  final String plan;
  final points = <_At>[];
  final by = <Json>[];
  double metres = 0;
  Json? then;
}
