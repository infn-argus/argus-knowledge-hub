/// Where one can stand in a scene: never inside a cabinet, a machine or a wall. Worked out from the document alone, as
/// webapp/src/scene/footing.ts does it, with the same numbers; both are held to docs/scene/fixtures/footing.kept.json.
library;

import 'dart:math' as math;

import 'package:vector_math/vector_math.dart';

import 'document.dart';
import 'shapes.dart';

/// A place on the floor.
typedef Spot = (double x, double z);

/// What stands in the way of a body, seen from above: a rectangle turned as the thing is.
class Block {
  const Block({required this.at, required this.along, required this.half, required this.tall, required this.wall});
  final Spot at, along, half;

  /// Up to the eyes.
  final bool tall;
  final bool wall;

  /// A point in its own frame: along it, and across.
  Spot _own(Spot p) {
    final x = p.$1 - at.$1, z = p.$2 - at.$2;
    return (x * along.$1 + z * along.$2, z * along.$1 - x * along.$2);
  }

  bool _clearOf(Spot p) {
    final (u, v) = _own(p);
    return _long(math.max(0, u.abs() - half.$1), math.max(0, v.abs() - half.$2)) >= _bodyM;
  }

  bool _crossedBy(Spot from, Spot to) {
    final p = _own(from), q = _own(to);
    var lo = 0.0, hi = 1.0;
    for (final (a, b, h) in [(p.$1, q.$1, half.$1), (p.$2, q.$2, half.$2)]) {
      final d = b - a;
      if (d.abs() < 1e-9) {
        if (a.abs() > h) return false;
        continue;
      }
      final s = (-h - a) / d, t = (h - a) / d;
      lo = math.max(lo, math.min(s, t));
      hi = math.min(hi, math.max(s, t));
    }
    return lo <= hi;
  }
}

double _long(double x, double z) => math.sqrt(x * x + z * z);

const _bodyM = 0.35; // half the room a person takes
const _fromM = 0.3, _toM = 1.9; // what is lower is stepped over, what is higher hangs above
const _eyesM = 1.45;
const _wholeM2 = 12; // a larger thing (a hall's crane, a shield) stands where its parts do, not in all between them
const _aheadM = 1.2; // with less than this before the eyes, all one sees is a panel
const _reachM = 8.0;

Matrix4 _box(Vector3 middle, Vector3 size, [double yaw = 0]) => Matrix4.translation(middle)
  ..rotateY(yaw)
  ..scaleByVector3(size);

/// The box a part fills, from a cube one across to its entity's frame.
Matrix4? _boxOf(ScenePart p) {
  switch (p.prim) {
    case 'box' || 'cylinder':
      return _box(p.at, p.size, p.yaw);
    case 'gltf':
      return _box(p.at, p.size); // its size is as it stands, already turned
    case 'tube':
      final d = p.to - p.from, middle = (p.from + p.to) * 0.5, r = 2 * p.radius;
      if (d.y.abs() > 0.01) return _box(middle, Vector3(d.x.abs() + r, d.y.abs(), d.z.abs() + r));
      return _box(middle, Vector3(r, r, d.length), math.atan2(d.x, d.z));
    case 'extrusion':
      final b = ShapeBox();
      for (final q in p.points) {
        if (q.length < 2) continue;
        b.add(Vector3(q[0], p.base, q[1]));
        b.add(Vector3(q[0], p.base + p.height, q[1]));
      }
      return p.points.length < 3 ? null : _box(b.centre, b.size);
    default:
      return null;
  }
}

Matrix4 _boundsOf(List<Matrix4> boxes) {
  final b = ShapeBox();
  for (final m in boxes) {
    for (var c = 0; c < 8; c++) {
      b.add(m.transformed3(Vector3(c & 1 == 0 ? -0.5 : 0.5, c & 2 == 0 ? -0.5 : 0.5, c & 4 == 0 ? -0.5 : 0.5)));
    }
  }
  return _box(b.centre, b.size);
}

List<Block> blocksOf(SceneDocument doc, {String representation = 'schematic'}) {
  final byId = {for (final e in doc.entities) e.id: e}, poses = <String, Matrix4>{};
  Matrix4 poseOf(SceneEntity e) => poses.putIfAbsent(e.id, () {
        final q = e.q;
        final own = q != null && q.length == 4
            ? Matrix4.compose(e.t, Quaternion(q[0], q[1], q[2], q[3]), Vector3.all(1))
            : (Matrix4.translation(e.t)..rotateY(e.yaw));
        final parent = byId[e.parent];
        return parent == null || identical(parent, e) ? own : poseOf(parent).multiplied(own);
      });
  final out = <Block>[];
  for (final e in doc.entities) {
    if (e.area || byId[e.parent]?.record != null) continue; // a room; a unit, which is where its rack is
    final parts = doc.geometries[e.geometry[representation] ?? e.geometry.values.firstOrNull]?.parts ?? const <ScenePart>[];
    var boxes = [for (final p in parts) ?_boxOf(p)];
    if (e.record != null && boxes.isNotEmpty) {
      final whole = _boundsOf(boxes);
      if (whole.getColumn(0).xyz.length * whole.getColumn(2).xyz.length <= _wholeM2) boxes = [whole]; // an open frame is not stood in either
    }
    for (final box in boxes) {
      final m = poseOf(e).multiplied(box), at = m.getTranslation();
      final [a, b, c] = [for (var k = 0; k < 3; k++) m.getColumn(k).xyz * 0.5];
      final up = a.y.abs() + b.y.abs() + c.y.abs(), low = at.y - up - doc.floorY, high = at.y + up - doc.floorY;
      if (high < _fromM || low > _toM) continue;
      final upright = a.y.abs() + c.y.abs() + _long(b.x, b.z) < 0.01, wide = _long(a.x, a.z);
      out.add(Block(
          at: (at.x, at.z),
          tall: high >= _eyesM && low <= _eyesM,
          wall: e.kind == 'wall',
          along: upright && wide > 1e-9 ? (a.x / wide, a.z / wide) : (1, 0),
          half: upright ? (wide, _long(c.x, c.z)) : (a.x.abs() + b.x.abs() + c.x.abs(), a.z.abs() + b.z.abs() + c.z.abs())));
    }
  }
  return out;
}

bool isFree(Iterable<Block> blocks, Spot p) => blocks.every((b) => b._clearOf(p));

/// The place nearest to [wanted] where one can stand and see something of [at]: not in a thing, not right against one,
/// and with no wall in between if it can be helped. [wanted] itself when it is so, or when nowhere is.
Spot placeToStand(List<Block> blocks, Spot wanted, Spot at, {({double w, double d})? extent}) {
  const far = _reachM + 6;
  final near = [
    for (final b in blocks)
      if (_long(b.at.$1 - wanted.$1, b.at.$2 - wanted.$2) < far + _long(b.half.$1, b.half.$2)) b
  ];
  final tall = [for (final b in near) if (b.tall) b], walls = [for (final b in tall) if (b.wall) b];
  bool outside(Spot p) => extent != null && (p.$1 < 0 || p.$2 < 0 || p.$1 > extent.w || p.$2 > extent.d);
  double cost(Spot p, double gone) {
    final x = at.$1 - p.$1, z = at.$2 - p.$2, long = _long(x, z);
    Spot to(double m) => long < 1e-6 || m <= 0 ? p : (p.$1 + x / long * m, p.$2 + z / long * m);
    final ahead = to(math.min(_aheadM, long)), there = to(long - 0.6);
    return gone +
        (outside(p) && !outside(at) ? 4 : 0) +
        (tall.any((b) => b._crossedBy(p, ahead)) ? 2 : 0) +
        (walls.any((b) => b._crossedBy(p, there)) ? 4 : 0);
  }

  Spot? best = isFree(near, wanted) ? wanted : null;
  var least = best == null ? double.infinity : cost(wanted, 0);
  final back = math.atan2(wanted.$2 - at.$2, wanted.$1 - at.$1); // farther back first
  for (var r = 0.25; r <= _reachM && r < least; r += 0.25) {
    for (var k = 0; k < 24; k++) {
      final turn = back + (k + 1) ~/ 2 * (k.isOdd ? 1 : -1) * (math.pi / 12);
      final p = (wanted.$1 + math.cos(turn) * r, wanted.$2 + math.sin(turn) * r);
      if (!isFree(near, p)) continue;
      final c = cost(p, r);
      if (c < least - 1e-3) (best, least) = (p, c);
    }
  }
  return best ?? wanted;
}
