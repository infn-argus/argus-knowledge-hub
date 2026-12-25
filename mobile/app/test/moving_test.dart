import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:argus_field/scene/document.dart';
import 'package:argus_field/scene/moving.dart';
import 'package:argus_field/scene/shapes.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vector_math/vector_math.dart';

const _rack = 'ee2e8ade-2fd2-5e2d-9b20-0a3f83c6da2c', _unit = 'f93a5419-8ede-57f2-b16d-becf0c63b6a3';

void main() {
  final raw = (jsonDecode(File('../../docs/scene/fixtures/rack-room.scene.json').readAsStringSync()) as Map).cast<String, Object?>();
  final doc = SceneDocument(raw);

  test('a record moves with all it holds, and nothing else', () {
    final held = doc.heldBy(_rack);
    expect(held.uids, containsAll([_rack, _unit]));
    expect(held.ids.length, 6, reason: 'the rack and its five units');
    final e = doc.byRecord[_rack]!, by = carrying(e, Vector3(30, 0, 25), -math.pi / 2);
    final there = doc.standing(_rack, (t: Vector3(30, 0, 25), yaw: -math.pi / 2, placement: null));
    expect(there.byRecord[_rack]!.t, Vector3(30, 0, 25));
    expect((there.anchors[_unit]! - by.transformed3(doc.anchors[_unit]!)).length, lessThan(1e-6));
    expect(there.anchors['3f207c44-155d-58a4-92d5-8ed0a872fcaf'], doc.anchors['3f207c44-155d-58a4-92d5-8ed0a872fcaf']);

    // Drawn anew it is what carrying it draws: every part of it, and no other moved.
    final was = SceneShapes.of(doc, representation: 'detailed'), now = SceneShapes.of(there, representation: 'detailed');
    final a = [for (final b in was.batches) ...b.places], b = [for (final x in now.batches) ...x.places];
    expect(b.length, a.length);
    var moved = 0;
    for (final (k, p) in a.indexed) {
      final its = held.ids.contains(p.entity), at = its ? by.multiplied(p.at) : p.at;
      if (its) moved++;
      for (var c = 0; c < 16; c++) {
        expect(b[k].at.storage[c], closeTo(at.storage[c], 1e-4));
      }
    }
    expect(moved, greaterThan(5));
  });

  test('one facing the way nobody said keeps that when moved, and is turned from the way it is drawn', () {
    const turned = '3f207c44-155d-58a4-92d5-8ed0a872fcaf';
    final e = doc.byRecord[turned]!, from = Standing.of(doc, turned)!, to = from.at(doc, 33, 16);
    expect((from.x, from.y, from.rotation), (320, 150, null));
    expect((to.x, to.y, to.rotation), (330, 160, null));
    expect(to.yaw(e), e.yaw);
    expect(from.facing(e), 180);
    expect(from.turned(e, 15).rotation, 195);
    expect(from.turned(e, -195).rotation, 345);
    expect(to.metresFrom(from, doc), closeTo(math.sqrt2, 1e-9));
  });

  test('a point is kept on the plan and saved to a tenth of its unit', () {
    final from = Standing.of(doc, _rack)!;
    expect((from.at(doc, -5, 90).x, from.at(doc, -5, 90).y), (0, 600));
    expect(from.at(doc, 12.34567, 1).savedX, 123.5);
  });

  test('one that is tilted stays so when it is turned about', () {
    final m = (jsonDecode(jsonEncode(raw)) as Map).cast<String, Object?>();
    final x = (m['entities']! as List).cast<Map>().firstWhere((e) => e['id'] == 'asset:$_rack'), tilt = Quaternion.axisAngle(Vector3(1, 0, 0), 0.2);
    x['pose'] = {'t': [20.0, 0.0, 15.0], 'yaw': 0.0, 'q': [tilt.x, tilt.y, tilt.z, tilt.w]};
    final d = SceneDocument(m), e = d.byRecord[_rack]!, by = carrying(e, Vector3(1, 0, 2), 0.5);
    final q = SceneEntity.moved(e, Vector3(1, 0, 2), 0.5).q!;
    final own = Matrix4.compose(Vector3(1, 0, 2), Quaternion(q[0], q[1], q[2], q[3]), Vector3.all(1));
    final same = by.multiplied(Matrix4.compose(e.t, tilt, Vector3.all(1)));
    for (var c = 0; c < 16; c++) {
      expect(own.storage[c], closeTo(same.storage[c], 1e-5));
    }
  });
}
