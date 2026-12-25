import 'dart:convert';
import 'dart:io';

import 'package:argus_field/scene/document.dart';
import 'package:argus_field/scene/footing.dart';
import 'package:flutter_test/flutter_test.dart';

/// Where one stands on foot. The cases are shared with the web's footing.test.ts.
void main() {
  final kept = (jsonDecode(File('../../docs/scene/fixtures/footing.kept.json').readAsStringSync()) as Map).cast<String, Object?>();
  final doc = SceneDocument((kept['scene']! as Map).cast<String, Object?>());
  final blocks = blocksOf(doc, representation: 'detailed');
  Spot spot(Object? o) {
    final [x as num, z as num] = o! as List;
    return (x.toDouble(), z.toDouble());
  }

  for (final c in (kept['cases']! as List).cast<Map<String, Object?>>()) {
    test('${c['name']}', () {
      final got = placeToStand(blocks, spot(c['wanted']), spot(c['at']), extent: (w: doc.width, d: doc.depth)), want = spot(c['stands']);
      expect(isFree(blocks, got), isTrue);
      expect(got.$1, closeTo(want.$1, 0.005));
      expect(got.$2, closeTo(want.$2, 0.005));
    });
  }

  test('stays where it was asked when there is nowhere to stand', () {
    const all = [Block(at: (0, 0), along: (1, 0), half: (50, 50), tall: true, wall: false)];
    expect(placeToStand(all, (1, 2), (3, 4)), (1.0, 2.0));
  });
}
