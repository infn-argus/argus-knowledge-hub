import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:argus_field/scene/camera.dart';
import 'package:argus_field/features/places/plan3d_marks.dart';
import 'package:argus_field/scene/document.dart';
import 'package:argus_field/scene/find.dart';
import 'package:argus_field/scene/shapes.dart';
import 'package:flutter/widgets.dart' show Offset, Size;
import 'package:flutter_test/flutter_test.dart';
import 'package:vector_math/vector_math.dart';

// The files the server's compiler and the web's drawing are held to (docs/3d-architecture.md §13).
final _dir = Directory('../../docs/scene/fixtures');
Map<String, Object?> _json(String name) => (jsonDecode(File('${_dir.path}/$name').readAsStringSync()) as Map).cast();
SceneDocument _doc(String name) => SceneDocument(_json('$name.scene.json'));
List<double> _nums(Object? o) => [for (final v in o! as List) (v as num).toDouble()];

const _mm = 0.001;
bool _close(List<double> a, List<double> b) => a.length == b.length && [for (var k = 0; k < a.length; k++) (a[k] - b[k]).abs()].every((d) => d <= _mm);
double _angle(double a, double b) {
  final d = (a - b) % (2 * math.pi);
  return math.min(d, 2 * math.pi - d);
}

typedef _Body = ({String? owner, String part, String prim, List<double> centre, List<double> size, double yaw, String colour, double opacity});

/// What a mesh spans at its place, along its own axes.
List<double> _spans(ShapeMesh m, Matrix4 at) {
  final lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (var k = 0; k < m.positions.length; k++) {
    lo[k % 3] = math.min(lo[k % 3], m.positions[k]);
    hi[k % 3] = math.max(hi[k % 3], m.positions[k]);
  }
  return [for (var a = 0; a < 3; a++) (hi[a] - lo[a]) * at.getColumn(a).xyz.length];
}

void main() {
  final names = [for (final f in _dir.listSync()) if (f.path.endsWith('.scene.json')) f.uri.pathSegments.last.replaceAll('.scene.json', '')]..sort();

  group('the app places what the web does', () {
    test('there are fixtures', () => expect(names.length, greaterThanOrEqualTo(4)));
    for (final name in names) {
      test(name, () {
        final doc = _doc(name), want = _json('$name.legacy.json'), shapes = SceneShapes.of(doc);
        final entities = {for (final e in doc.entities) e.id: e};
        // The primitive a drawn part comes from, as the document says.
        String primOf(ShapePlace p) => doc.geometries[entities[p.entity]!.geometry['schematic']]!.parts.firstWhere((x) => x.part == p.part).prim;

        final bodies = <_Body>[], tubes = <(List<double>, List<double>, double)>[], extruded = <(ShapeBatch, ShapePlace)>[];
        for (final b in shapes.batches) {
          for (final p in b.places) {
            final prim = primOf(p), centre = p.at.getTranslation(), z = p.at.getColumn(2).xyz;
            if (prim == 'extrusion') {
              extruded.add((b, p));
            } else if (prim == 'tube') {
              tubes.add(((centre - z * 0.5).storage.toList(), (centre + z * 0.5).storage.toList(), p.at.getColumn(0).xyz.length / 2));
            } else {
              bodies.add((owner: p.uid, part: p.part!, prim: prim, centre: centre.storage.toList(), size: _spans(b.mesh, p.at),
                  yaw: math.atan2(z.x, z.z), colour: '#${p.rgb.toRadixString(16).padLeft(6, '0')}', opacity: p.opacity));
            }
          }
        }

        final left = [...bodies];
        final wanted = (want['bodies']! as List).cast<Map<String, Object?>>();
        expect(bodies.length, wanted.length);
        for (final w in wanted) {
          final k = left.indexWhere((g) =>
              g.owner == w['owner'] && g.part == w['part'] && g.prim == w['prim'] && g.colour == w['colour'] &&
              (g.opacity - (w['opacity']! as num)).abs() < 1e-9 && _close(g.centre, _nums(w['centre'])) && _close(g.size, _nums(w['size'])) &&
              _angle(g.yaw, (w['yaw']! as num).toDouble()) < 1e-3);
          expect(k, isNot(-1), reason: 'not drawn so: $w');
          left.removeAt(k);
        }

        final wantedTubes = (want['tubes']! as List).cast<Map<String, Object?>>();
        expect(tubes.length, wantedTubes.length);
        for (final w in wantedTubes) {
          final a = _nums(w['from']), b = _nums(w['to']);
          expect(tubes.any((t) => _close(t.$1, a) && _close(t.$2, b) && (t.$3 - (w['radius']! as num)).abs() < 1e-6), isTrue, reason: '$w');
        }

        // Rooms, zones and slabs: the ground they cover, from their floor to their top.
        final wantedAreas = (want['extrusions']! as List).cast<Map<String, Object?>>();
        expect(extruded.length, wantedAreas.length);
        for (final w in wantedAreas) {
          final base = (w['base_y']! as num).toDouble(), top = base + (w['height']! as num);
          final corners = [for (final q in w['points']! as List) _nums(q)];
          final hit = extruded.any((x) {
            final (b, p) = x;
            if (p.uid != w['owner']) return false;
            final at = [
              for (var k = 0; k < b.mesh.positions.length; k += 3)
                p.at.transformed3(Vector3(b.mesh.positions[k], b.mesh.positions[k + 1], b.mesh.positions[k + 2])),
            ];
            final ys = at.map((v) => v.y);
            return (ys.reduce(math.min) - base).abs() <= _mm && (ys.reduce(math.max) - top).abs() <= _mm &&
                corners.every((c) => at.any((v) => _close([v.x, v.z], c))) &&
                at.every((v) => corners.any((c) => _close([v.x, v.z], c)));
          });
          expect(hit, isTrue, reason: '${w['kind']} of ${w['owner']}');
        }

        // Where the lines of relations end.
        final ends = (want['anchors']! as Map).cast<String, Object?>();
        expect(doc.anchors.length, ends.length);
        ends.forEach((uid, at) => expect(_close(doc.anchors[uid]!.storage, _nums(at)), isTrue, reason: 'the end at $uid'));

        final wantedLines = (want['polylines']! as List).cast<Map<String, Object?>>();
        final points = [for (final l in shapes.lines) for (var k = 0; k < l.points.length; k += 3) l.points.sublist(k, k + 3)];
        for (final w in wantedLines) {
          for (final q in w['points']! as List) {
            expect(points.any((p) => _close(p, _nums(q))), isTrue, reason: 'a route goes through $q');
          }
        }
      });
    }
  });

  group('shapes', () {
    void sound(ShapeMesh m, String what) {
      Vector3 at(List<double> from, int k) => Vector3(from[3 * k], from[3 * k + 1], from[3 * k + 2]);
      for (var t = 0; t < m.indices.length; t += 3) {
        final [a, b, c] = m.indices.sublist(t, t + 3);
        final n = (at(m.positions, b) - at(m.positions, a)).cross(at(m.positions, c) - at(m.positions, a));
        expect(n.length, greaterThan(1e-9), reason: '$what: triangle ${t ~/ 3} has no area');
        expect(n.dot(at(m.normals, a)), greaterThan(0), reason: '$what: triangle ${t ~/ 3} faces the wrong way');
      }
    }

    test('every triangle faces the way it says', () {
      for (final name in names) {
        for (final how in ['schematic', 'detailed']) {
          for (final b in SceneShapes.of(_doc(name), representation: how).batches) {
            sound(b.mesh, '$name $how ${b.places.first.part}');
          }
        }
      }
    });

    test('a floor of any simple outline is covered once, whichever way it is drawn', () {
      final outlines = {
        'an L': [[0.0, 0.0], [4.0, 0.0], [4.0, 2.0], [2.0, 2.0], [2.0, 5.0], [0.0, 5.0]],
        'points along a wall': [[0.0, 0.0], [1.0, 0.0], [2.0, 0.0], [4.0, 0.0], [4.0, 3.0], [2.0, 3.0], [0.0, 3.0]],
        'a U': [[0.0, 0.0], [5.0, 0.0], [5.0, 4.0], [4.0, 4.0], [4.0, 1.0], [1.0, 1.0], [1.0, 4.0], [0.0, 4.0]],
      };
      outlines.forEach((what, pts) {
        for (final way in [pts, pts.reversed.toList()]) {
          final m = extrusion(way, 0, 3);
          sound(m, what);
          var area = 0.0, want = 0.0;
          for (var t = 0; t < m.indices.length; t += 3) {
            final [a, b, c] = m.indices.sublist(t, t + 3);
            if (m.normals[3 * a + 1] <= 0) continue;
            double x(int k) => m.positions[3 * k];
            double z(int k) => m.positions[3 * k + 2];
            area += ((x(b) - x(a)) * (z(c) - z(a)) - (z(b) - z(a)) * (x(c) - x(a))).abs() / 2;
          }
          for (var k = 0; k < way.length; k++) {
            final q = way[(k + 1) % way.length];
            want += (way[k][0] * q[1] - q[0] * way[k][1]) / 2;
          }
          expect(area, closeTo(want.abs(), 1e-6), reason: what);
        }
      });
    });

    test('a screen on a desk is the monitor it stands for; a rack is measured with its units', () {
      final desks = _doc('annex-desks'), shapes = SceneShapes.of(desks);
      final screens = [for (final b in shapes.batches) for (final p in b.places) if (p.part == 'screen') p];
      expect(screens, isNotEmpty);
      // A desk whose screen is no record of its own is itself what a touch on it selects.
      expect(screens.where((s) => desks.records.containsKey(s.uid)).length, 10);
      expect(screens.where((s) => desks.byRecord[s.uid]?.kind == 'workstation').length, 1);
      for (final s in screens) {
        expect(shapes.boxOf(s.uid!), isNotNull);
      }
      final racks = _doc('rack-room'), unit = racks.entities.firstWhere((e) => e.kind == 'rack_unit');
      final rack = racks.rackOf(unit.record!.uid)!, both = SceneShapes.of(racks);
      expect(racks.byRecord[rack]!.kind, 'rack');
      expect(both.boxOf(rack)!.max.y, greaterThanOrEqualTo(both.boxOf(unit.record!.uid)!.max.y));
      expect(both.batches.where((b) => b.area).expand((b) => b.places).map((p) => racks.byRecord[p.uid]!.kind).toSet(), {'room', 'zone'});
    });

    test('a primitive this version does not know is drawn as the bounds of its geometry', () {
      final shapes = SceneShapes.of(SceneDocument({
        'contract': 'argus.scene/1.3',
        'geometries': {'g': {'parts': [{'prim': 'torus'}], 'bounds': {'min': [0, 0, 0], 'max': [2, 1, 4]}}},
        'entities': [{'id': 'asset:a', 'kind': 'x', 'record': {'uid': 'a', 'name': 'A'}, 'pose': {'t': [10, 0, 0]}, 'geometry': {'schematic': 'g'}}],
      }));
      expect(shapes.boxOf('a')!.min.x, closeTo(10, 1e-6));
      expect(shapes.boxOf('a')!.size.z, closeTo(4, 1e-6));
    });

    test('a scene of another major version is refused in plain words', () {
      expect(() => SceneDocument({'contract': 'argus.scene/2.0'}), throwsA(isA<FormatException>()));
    });
  });

  group('finding', () {
    const records = [
      SceneRecord(uid: '1', key: 'LNF-AC-0043', name: 'Fan coil', type: 'Air Conditioner'),
      SceneRecord(uid: '2', key: 'TCV-2', name: 'Cooling valve', type: 'Valve'),
      SceneRecord(uid: '3', key: 'M-1', name: 'Motor (valve TCV-2)', type: 'Motor'),
      SceneRecord(uid: '4', key: 'Q10', name: 'Quadrupole', type: 'Magnet'),
      SceneRecord(uid: '5', key: 'Q2', name: 'Quadrupole', type: 'Magnet'),
      SceneRecord(uid: '6', name: 'Sala perché', type: 'Room'),
    ];
    List<String> found(String text) => [for (final r in findIn(records, text)) r.uid];

    test('whatever the separators, accents and order of words', () {
      expect(found('ac 43'), ['1']);
      expect(found('PERCHE'), ['6']);
      expect(found('valve cooling'), ['2']);
      expect(found('q'), isEmpty, reason: 'one letter finds nothing');
    });

    test('what is called so first, what mentions it after, numbers as numbers', () {
      expect(found('tcv2'), ['2', '3']);
      expect(found('magnet'), ['5', '4']);
    });

    test('everything that can be selected can be found, once', () {
      final desks = _doc('annex-desks'), uids = [for (final r in desks.selectable) r.uid];
      expect(uids.toSet().length, uids.length);
      expect(uids, containsAll(desks.records.keys));
      for (final uid in desks.byRecord.keys) {
        expect(desks.layers.map((l) => l.id), contains(desks.layerOf(uid)));
      }
    });
  });

  test('a relation is an arc from one end to the other, over both', () {
    final a = Vector3(1, 1, 2), b = Vector3(9, 2, 8), arc = relationArc(a, b);
    expect((arc.first - a).length, lessThan(1e-6));
    expect((arc.last - b).length, lessThan(1e-6));
    expect(arc[12].y, greaterThan(2));
  });

  group('the camera', () {
    const view = Size(400, 700);
    final c = OrbitCamera.fit(width: 40, depth: 15, floorY: 0, aspect: view.width / view.height);

    test('opens on the whole floor, the right way round', () {
      final corners = [for (final (x, z) in [(0.0, 0.0), (40.0, 0.0), (40.0, 15.0), (0.0, 15.0)]) c.project(Vector3(x, 0, z), view)!];
      for (final p in corners) {
        expect((Offset.zero & view).contains(p), isTrue, reason: '$p');
      }
      expect(corners[0].dx, lessThan(corners[1].dx), reason: 'left of the drawing on the left');
      expect(corners[0].dy, lessThan(corners[3].dy), reason: 'top of the drawing further away');
    });

    test('what is seen at a point is on the way through it', () {
      final turned = c.turned(const Offset(130, -60), view);
      for (final p in [Vector3(3, 1, 4), Vector3(20, 0, 7), Vector3(35, 2.5, 12)]) {
        final at = turned.project(p, view)!, to = (p - turned.eye).normalized();
        expect((turned.ray(at, view) - to).length, lessThan(1e-5));
      }
    });

    test('never goes below the floor, however far a finger is moved', () {
      expect(c.turned(const Offset(0, -5000), view).eye.y, greaterThan(0));
      expect(c.turned(const Offset(0, 5000), view).tilt, lessThan(math.pi / 2));
    });

    test('two fingers take the floor with them, and zoom to what is between them', () {
      final before = c.project(Vector3(20, 0, 7.5), view)!, after = c.moved(const Offset(50, 30), view).project(Vector3(20, 0, 7.5), view)!;
      expect(after.dx - before.dx, closeTo(50, 8));
      expect(after.dy - before.dy, closeTo(30, 12));
      const at = Offset(300, 350);
      final p = c.onFloor(at, view, 0)!, near = c.zoomed(3, at, view);
      expect(near.distance, closeTo(c.distance / 3, 1e-6));
      expect((near.project(p, view)! - at).distance, lessThan(1));
    });

    test('a line is drawn from where it comes into sight', () {
      final near = OrbitCamera(target: Vector3(0, 1, 0), tilt: 0.1, distance: 5);
      final behind = near.eye - near.forward * 10, ahead = Vector3(0, 0, 0);
      expect(near.project(behind, view), isNull);
      final (from, to) = near.projectLine(behind, ahead, view)!;
      expect((to - near.project(ahead, view)!).distance, lessThan(0.01));
      expect(from.dx.isFinite && from.dy.isFinite, isTrue);
      expect(near.projectLine(behind, behind - near.forward, view), isNull);
    });

    test('goes to a thing by the shorter way round', () {
      final from = c.copyWith(turn: 3), to = c.copyWith(turn: -3);
      expect(OrbitCamera.between(from, to, 0.5).turn.abs(), closeTo(math.pi, 1e-6));
    });
  });
}
