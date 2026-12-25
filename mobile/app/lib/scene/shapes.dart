/// An `argus.scene/1.0` document as shapes to draw: every part in the plan's frame (metres, y up), with the record a
/// touch on it selects. Nothing here knows a 3D engine; sizes, colours and places are the server's. The web draws the
/// same document in webapp/src/scene/renderers/three/adapter.ts, and both are held to the same files in tests.
library;

import 'dart:math' as math;
import 'dart:typed_data';

import 'package:vector_math/vector_math.dart';

import 'document.dart';

/// Triangles with a normal at each corner, counted anticlockwise from the side they face.
class ShapeMesh {
  ShapeMesh(this.positions, this.normals, this.indices);
  final Float32List positions, normals;
  final Uint32List indices;
}

/// One part, placed.
class ShapePlace {
  const ShapePlace(this.at, {required this.rgb, required this.opacity, required this.layer, this.uid, this.area = false, this.part, this.entity});

  /// From the mesh's own frame (a unit box, a cylinder one across and one long…) to the plan's.
  final Matrix4 at;
  final int rgb;
  final double opacity;
  final String layer;

  /// The record a touch on it selects; none for floors, pipes and walls.
  final String? uid;
  final bool area;
  final String? part, entity;
}

/// One mesh at all its places in one layer, drawn in one call.
class ShapeBatch {
  ShapeBatch(this.mesh, {required this.layer, required this.lit, required this.doubleSided, required this.seeThrough, required this.area, required this.picks});
  final ShapeMesh mesh;
  final String layer;
  final bool lit, doubleSided, seeThrough, area;

  /// Whether its parts stand for records; a touch goes through floors, pipes and walls.
  final bool picks;
  final List<ShapePlace> places = [];
}

/// Line segments of one colour in one layer: pairs of points.
class ShapeLines {
  ShapeLines(this.rgb, this.layer, [this.entity]);
  final int rgb;
  final String layer;

  /// The entity they are of, when it can be moved; otherwise they are of many.
  final String? entity;
  final List<double> points = [];
}

/// An uploaded model's file, and where it stands. Until it is here, a box of its size is drawn.
class ShapeModel {
  ShapeModel(this.sha256, this.box);
  final String sha256;

  /// From a unit box to the box the model fills, in the model's own frame.
  final Matrix4 box;
  final List<ShapePlace> places = [];
}

/// The box a record fills, in the plan's frame.
class ShapeBox {
  ShapeBox() : min = Vector3.all(double.infinity), max = Vector3.all(-double.infinity);
  final Vector3 min, max;
  bool get isEmpty => min.x > max.x;
  Vector3 get centre => (min + max) * 0.5;
  Vector3 get size => max - min;
  void add(Vector3 p) {
    Vector3.min(min, p, min);
    Vector3.max(max, p, max);
  }
}

/// The edges the web draws, by part; their colour is not in the contract yet.
const _edges = {'cabinet': 0x0f172a, 'walls': 0x0f766e, 'area': 0xa16207, 'slab': 0x475569, 'floor_slab': 0x475569};
const _known = {'box', 'cylinder', 'plane', 'extrusion', 'tube', 'polyline', 'gltf', 'label'};

class SceneShapes {
  SceneShapes._(this.document);
  final SceneDocument document;
  final List<ShapeBatch> batches = [];
  final List<ShapeLines> lines = [];
  final List<ShapeModel> models = [];
  final Map<String, ShapeBox> _boxes = {};

  /// The box a record fills, with all it holds; null when nothing of it is drawn.
  ShapeBox? boxOf(String uid) => _boxes[uid];

  /// The document's shapes in one representation, else in the one an entity has.
  factory SceneShapes.of(SceneDocument doc, {String representation = 'schematic'}) {
    final out = SceneShapes._(doc);
    final byId = {for (final e in doc.entities) e.id: e};
    final layers = {for (final l in doc.layers) l.id};
    final placed = <String, Matrix4>{};
    Matrix4 placeOf(SceneEntity e) => placed.putIfAbsent(e.id, () {
          final q = e.q;
          final own = q != null && q.length == 4
              ? Matrix4.compose(e.t, Quaternion(q[0], q[1], q[2], q[3]), Vector3.all(1))
              : (Matrix4.translation(e.t)..rotateY(e.yaw));
          final parent = byId[e.parent];
          return parent == null || identical(parent, e) ? own : placeOf(parent).multiplied(own);
        });

    // What holds an entity is measured with it: a rack with its units.
    List<String> holders(SceneEntity e) {
      final uids = <String>[];
      for (SceneEntity? x = e; x != null && uids.length < 8; x = byId[x.parent]) {
        if (x.record != null) uids.add(x.record!.uid);
        if (x.parent == x.id) break;
      }
      return uids;
    }

    String layerOf(SceneEntity e) {
      var top = e;
      for (var n = 0; n < 8 && byId[top.parent] != null; n++) {
        top = byId[top.parent]!;
      }
      return top.layer != null && layers.contains(top.layer) ? top.layer! : 'devices';
    }

    // On its own, or in something that can be moved.
    bool movable(SceneEntity e) {
      SceneEntity? x = e;
      for (var n = 0; n < 8 && x != null && x.parent != x.id; n++) {
        if (x.movable) return true;
        x = byId[x.parent];
      }
      return false;
    }

    final batches = <(Object, String, bool, bool, bool, bool, bool), ShapeBatch>{};
    final lines = <(int, String, String?), ShapeLines>{};
    final models = <String, ShapeModel>{};
    for (final e in doc.entities) {
      final geometry = doc.geometries[e.geometry[representation] ?? e.geometry.values.firstOrNull];
      if (geometry == null) continue;
      final m = placeOf(e), layer = layerOf(e), own = e.selectable ? e.record?.uid : null, held = holders(e);
      var unknown = false;

      void put(Object key, ShapeMesh Function() mesh, Matrix4 local, ScenePart p,
          {bool lit = true, bool both = false, int? rgb, double? opacity}) {
        final a = opacity ?? p.opacity, at = m.multiplied(local);
        final rec = p.record != null && doc.records.containsKey(p.record) ? p.record : null;
        final uid = rec ?? own, area = e.area && rec == null;
        final b = batches.putIfAbsent((key, layer, lit, both, a < 1, area, uid != null),
            () => ShapeBatch(mesh(), layer: layer, lit: lit, doubleSided: both, seeThrough: a < 1, area: area, picks: uid != null));
        b.places.add(ShapePlace(at, rgb: rgb ?? rgbOf(p.colour), opacity: a, layer: layer, uid: uid, area: area, part: p.part, entity: e.id));
        out._measure(b.mesh, at, {...held, ?rec});
      }

      void line(ScenePart p, List<Vector3> pts, int rgb, {bool closed = false}) {
        final whose = movable(e) ? e.id : null;
        final l = lines.putIfAbsent((rgb, layer, whose), () => ShapeLines(rgb, layer, whose));
        for (var k = 0; k + 1 < pts.length + (closed ? 1 : 0); k++) {
          final a = m.transformed3(pts[k]), b = m.transformed3(pts[(k + 1) % pts.length]);
          l.points.addAll([a.x, a.y, a.z, b.x, b.y, b.z]);
        }
      }

      Matrix4 at(ScenePart p) => Matrix4.translation(p.at)..rotateY(p.yaw);
      for (final (k, p) in geometry.parts.indexed) {
        switch (p.prim) {
          case 'box':
            put('box', () => unitBox, at(p)..scaleByVector3(p.size), p);
          case 'cylinder':
            put('cylinder 24', () => _cylinder(24), at(p)..scaleByVector3(p.size), p);
          case 'plane':
            put('plane', () => _plane, at(p)..scaleByVector3(Vector3(p.size.x, p.size.y, 1)), p, lit: false);
          case 'tube':
            final along = p.to - p.from, length = along.length;
            if (length == 0) continue;
            final sides = p.radius < 0.02 ? 8 : p.radius < 0.06 ? 14 : 28;
            put('cylinder $sides', () => _cylinder(sides),
                Matrix4.compose((p.from + p.to) * 0.5, _turnTo(along / length), Vector3(2 * p.radius, 2 * p.radius, length)), p);
          case 'extrusion':
            final pts = _open([for (final q in p.points) if (q.length >= 2) q]);
            if (pts.length < 3) continue;
            put((e.geometry[representation] ?? e.geometry.values.first, k), () => extrusion(pts, p.base, p.height), Matrix4.identity(), p, both: true);
            if (p.edges) {
              final rgb = _edges[p.part] ?? 0x334155;
              for (final y in {p.base, p.base + p.height}) {
                line(p, [for (final q in pts) Vector3(q[0], y, q[1])], rgb, closed: true);
              }
            }
          case 'polyline':
            line(p, [for (final q in p.points) if (q.length >= 3) Vector3(q[0], q[1], q[2])], rgbOf(p.colour ?? '#0891b2'));
            for (final q in p.points) {
              if (q.length >= 3) out._reach(m.transformed3(Vector3(q[0], q[1], q[2])), held);
            }
          case 'gltf':
            final b = p.bounds, sha = p.asset;
            if (b == null || sha == null || !sha.startsWith('sha256:')) {
              put('box', () => unitBox, Matrix4.translation(p.at)..scaleByVector3(p.size), p, rgb: rgbOf(p.colour ?? '#94a3b8'), opacity: 1);
              continue;
            }
            final place = m.multiplied(modelPlace(p));
            final box = Matrix4.translation((b.min + b.max) * 0.5)..scaleByVector3(b.max - b.min);
            models.putIfAbsent(sha.substring(7), () => ShapeModel(sha.substring(7), box)).places.add(ShapePlace(place,
                rgb: rgbOf(p.colour ?? '#94a3b8'), opacity: 1, layer: layer, uid: own, area: e.area, part: p.part, entity: e.id));
            out._measure(unitBox, place.multiplied(box), held.toSet());
          default:
            unknown = unknown || !_known.contains(p.prim);
        }
      }
      // A primitive this version does not know: the bounds of what it is part of (§5.7).
      if (unknown && geometry.bounds != null) {
        final b = geometry.bounds!, p = ScenePart(const {'prim': 'box', 'part': 'bounds'});
        put('box', () => unitBox, Matrix4.translation((b.min + b.max) * 0.5)..scaleByVector3(b.max - b.min), p, rgb: 0x94a3b8, opacity: 0.5);
      }
    }
    out.batches.addAll(batches.values);
    out.lines.addAll(lines.values);
    out.models.addAll(models.values);
    return out;
  }

  void _measure(ShapeMesh mesh, Matrix4 at, Set<String> uids) {
    if (uids.isEmpty) return;
    final box = _own[mesh] ??= () {
      final b = ShapeBox();
      for (var k = 0; k < mesh.positions.length; k += 3) {
        b.add(Vector3(mesh.positions[k], mesh.positions[k + 1], mesh.positions[k + 2]));
      }
      return b;
    }();
    for (var c = 0; c < 8; c++) {
      _reach(at.transformed3(Vector3(c & 1 == 0 ? box.min.x : box.max.x, c & 2 == 0 ? box.min.y : box.max.y, c & 4 == 0 ? box.min.z : box.max.z)), uids);
    }
  }

  void _reach(Vector3 p, Iterable<String> uids) {
    for (final uid in uids) {
      _boxes.putIfAbsent(uid, ShapeBox.new).add(p);
    }
  }

  static final _own = Expando<ShapeBox>();
}

/// The model as its part says: turned about its middle, stretched to the part's size, at its place.
Matrix4 modelPlace(ScenePart p) {
  final b = p.bounds!, own = b.max - b.min, c = math.cos(p.yaw).abs(), s = math.sin(p.yaw).abs();
  final across = Vector3(own.x * c + own.z * s, own.y, own.x * s + own.z * c);
  double by(double size, double was) => was > 1e-9 && size > 0 ? size / was : 1;
  return Matrix4.translation(p.at)
    ..scaleByVector3(Vector3(by(p.size.x, across.x), by(p.size.y, across.y), by(p.size.z, across.z)))
    ..rotateY(p.yaw)
    ..translateByVector3((b.min + b.max) * -0.5);
}

/// `#rrggbb` as a number; slate for anything else.
int rgbOf(String? colour) =>
    (colour != null && colour.length == 7 && colour.startsWith('#') ? int.tryParse(colour.substring(1), radix: 16) : null) ?? 0x64748b;

/// A turn that takes +z to [d]; half a turn when it is the other way, which has no shortest one.
Quaternion _turnTo(Vector3 d) =>
    d.z < -0.999999 ? Quaternion.axisAngle(Vector3(1, 0, 0), math.pi) : Quaternion.fromTwoVectors(Vector3(0, 0, 1), d);

/// A footprint without its first point repeated at the end.
List<List<double>> _open(List<List<double>> pts) {
  if (pts.length > 1 && (pts.first[0] - pts.last[0]).abs() < 1e-3 && (pts.first[1] - pts.last[1]).abs() < 1e-3) {
    return pts.sublist(0, pts.length - 1);
  }
  return pts;
}

ShapeMesh _made(List<double> p, List<double> n, List<int> i) =>
    ShapeMesh(Float32List.fromList(p), Float32List.fromList(n), Uint32List.fromList(i));

/// One across each way.
final ShapeMesh unitBox = () {
  final p = <double>[], n = <double>[], i = <int>[];
  for (var a = 0; a < 3; a++) {
    for (final s in [1.0, -1.0]) {
      final u = (a + 1) % 3, v = (a + 2) % 3, k = p.length ~/ 3;
      for (final (x, y) in [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)]) {
        final q = [0.0, 0.0, 0.0], m = [0.0, 0.0, 0.0];
        q[a] = 0.5 * s;
        q[u] = x * s;
        q[v] = y;
        m[a] = s;
        p.addAll(q);
        n.addAll(m);
      }
      i.addAll([k, k + 1, k + 2, k, k + 2, k + 3]);
    }
  }
  return _made(p, n, i);
}();

/// One across in x and y, facing +z.
final _plane = _made([-.5, -.5, 0, .5, -.5, 0, .5, .5, 0, -.5, .5, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 1, 2, 0, 2, 3]);

final _cylinders = <int, ShapeMesh>{};

/// One in diameter, one long, along z.
ShapeMesh _cylinder(int sides) => _cylinders.putIfAbsent(sides, () {
      final p = <double>[], n = <double>[], i = <int>[];
      for (var k = 0; k <= sides; k++) {
        final a = 2 * math.pi * k / sides, x = math.cos(a), y = math.sin(a);
        p.addAll([x / 2, y / 2, -0.5, x / 2, y / 2, 0.5]);
        n.addAll([x, y, 0, x, y, 0]);
        if (k < sides) i.addAll([2 * k, 2 * k + 2, 2 * k + 1, 2 * k + 1, 2 * k + 2, 2 * k + 3]);
      }
      for (final s in [1.0, -1.0]) {
        final c = p.length ~/ 3;
        p.addAll([0, 0, s / 2]);
        n.addAll([0, 0, s]);
        for (var k = 0; k <= sides; k++) {
          final a = 2 * math.pi * k / sides;
          p.addAll([math.cos(a) / 2, math.sin(a) / 2, s / 2]);
          n.addAll([0, 0, s]);
          if (k < sides) i.addAll(s > 0 ? [c, c + 1 + k, c + 2 + k] : [c, c + 2 + k, c + 1 + k]);
        }
      }
      return _made(p, n, i);
    });

double _area(List<List<double>> pts) {
  var a = 0.0;
  for (var k = 0; k < pts.length; k++) {
    final q = pts[(k + 1) % pts.length];
    a += pts[k][0] * q[1] - q[0] * pts[k][1];
  }
  return a / 2;
}

/// A footprint [x, z] raised from [base] by [height].
ShapeMesh extrusion(List<List<double>> pts, double base, double height) {
  final p = <double>[], n = <double>[], i = <int>[], ears = _earcut(pts);
  for (final (y, up) in [(base + height, 1.0), (base, -1.0)]) {
    final k = p.length ~/ 3;
    for (final q in pts) {
      p.addAll([q[0], y, q[1]]);
      n.addAll([0, up, 0]);
    }
    // Anticlockwise in (x, z) faces down where y is up.
    for (var t = 0; t < ears.length; t += 3) {
      i.addAll(up > 0 ? [k + ears[t], k + ears[t + 2], k + ears[t + 1]] : [k + ears[t], k + ears[t + 1], k + ears[t + 2]]);
    }
  }
  final turned = _area(pts) < 0;
  for (var k = 0; k < pts.length; k++) {
    var a = pts[k], b = pts[(k + 1) % pts.length];
    if (turned) (a, b) = (b, a);
    final dx = b[0] - a[0], dz = b[1] - a[1], l = math.sqrt(dx * dx + dz * dz);
    if (l < 1e-9) continue;
    final v = p.length ~/ 3;
    p.addAll([a[0], base, a[1], b[0], base, b[1], b[0], base + height, b[1], a[0], base + height, a[1]]);
    for (var q = 0; q < 4; q++) {
      n.addAll([dz / l, 0, -dx / l]);
    }
    i.addAll([v, v + 2, v + 1, v, v + 3, v + 2]);
  }
  return _made(p, n, i);
}

/// The triangles of a simple polygon in (x, z), anticlockwise there.
List<int> _earcut(List<List<double>> pts) {
  final idx = List.generate(pts.length, (k) => k), out = <int>[];
  double cross(int a, int b, int c) =>
      (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
  final sign = _area(pts) >= 0 ? 1.0 : -1.0;
  while (idx.length > 3) {
    var cut = false;
    for (var k = 0; k < idx.length; k++) {
      final a = idx[(k + idx.length - 1) % idx.length], b = idx[k], c = idx[(k + 1) % idx.length], turn = cross(a, b, c) * sign;
      if (turn < -1e-12) continue;
      // A point on the line between its neighbours takes no triangle, and goes.
      if (turn > 1e-12) {
        if (idx.any((d) => d != a && d != b && d != c && cross(a, b, d) * sign > 1e-12 && cross(b, c, d) * sign > 1e-12 && cross(c, a, d) * sign > 1e-12)) continue;
        out.addAll(sign > 0 ? [a, b, c] : [a, c, b]);
      }
      idx.removeAt(k);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (idx.length == 3 && cross(idx[0], idx[1], idx[2]).abs() > 1e-12) out.addAll(sign > 0 ? idx : [idx[0], idx[2], idx[1]]);
  return out;
}
