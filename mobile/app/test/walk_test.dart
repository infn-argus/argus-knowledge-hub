import 'dart:ui' show Size;

import 'package:argus_field/scene/camera.dart';
import 'package:argus_field/scene/route.dart';
import 'package:argus_field/scene/shapes.dart';
import 'package:argus_field/scene/tour.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vector_math/vector_math.dart';

Matcher near(double x, double y, double z) => predicate<Vector3>((v) => (v - Vector3(x, y, z)).length < 1e-5, 'near ($x, $y, $z)');

void main() {
  test('a camera made from where it is and what it looks at is there, and looks at it', () {
    for (final (e, t) in [(Vector3(6.1, 1.65, 9.2), Vector3(5.2, 1.2, 8)), (Vector3(1, 1, 1), Vector3(4, 3, 1)), (Vector3(0, 9, 0), Vector3(1, 0, -3))]) {
      final c = OrbitCamera.from(e, t);
      expect(c.eye, near(e.x, e.y, e.z));
      expect(c.forward, near(((t - e).normalized()).x, ((t - e).normalized()).y, ((t - e).normalized()).z));
      expect(c.near4.eye, near(e.x, e.y, e.z));
      expect(c.near4.forward.dot(c.forward), closeTo(1, 1e-5));
    }
    // From right above, the drawing is seen the way it is drawn.
    final above = OrbitCamera.from(Vector3(5, 20, 5), Vector3(5, 0, 5));
    expect(above.right, near(1, 0, 0));
    expect(OrbitCamera.from(Vector3.zero(), Vector3.zero()).eye.length.isFinite, isTrue);
  });

  test('looking around stays in place, the scene following the finger', () {
    final c = OrbitCamera.from(Vector3(3, eyeM, 3), Vector3(3, eyeM, 0)).near4;
    final left = c.lookedAround(const Offset(100, 0));
    expect(left.eye, near(3, eyeM, 3));
    expect(left.forward.x, lessThan(-0.1), reason: 'pulled to the right, one looks to the left');
    expect(c.lookedAround(const Offset(0, 100)).forward.y, greaterThan(0.1), reason: 'pulled down, one looks up');
    expect(c.lookedAround(const Offset(0, 1e5)).forward.y, lessThan(1));
  });

  test('going ahead goes where one looks, over the floor', () {
    final c = OrbitCamera.from(Vector3(3, eyeM, 3), Vector3(6, 0, 3)).near4;      // to the east, and down
    expect(c.gone(ahead: 2).eye, near(5, eyeM, 3));
    expect(c.gone(right: 2).eye, near(3, eyeM, 5), reason: 'south is on the right');
    expect(c.gone(up: 1).eye, near(3, eyeM + 1, 3));
  });

  test('coming down one stands before what was looked at, on the side it was seen from', () {
    final c = OrbitCamera(target: Vector3(10, 0, 10), distance: 40).comingDown(0);
    expect(c.eye, near(10, eyeM, 15));
    expect(c.forward.z, lessThan(-0.9));
    final box = ShapeBox()..add(Vector3(9, 0, 9))..add(Vector3(11, 2, 11));
    final at = c.standingBefore(box, 0, 0.6);
    expect(at.eye.y, closeTo(eyeM, 1e-5));
    expect(at.eye.x, closeTo(10, 1e-5));
    expect(at.eye.z, greaterThan(12.5));
    expect((box.centre - at.eye).normalized().dot(at.forward), closeTo(1, 1e-5));
  });

  test('from one place to another the eye goes straight, not around', () {
    final a = OrbitCamera.from(Vector3(0, 1, 0), Vector3(0, 1, -4)), b = OrbitCamera.from(Vector3(10, 1, 0), Vector3(14, 1, 0));
    expect(OrbitCamera.betweenEyes(a, b, 0.5).eye, near(5, 1, 0));
    expect(OrbitCamera.betweenEyes(a, b, 1).eye, near(10, 1, 0));
    expect(OrbitCamera.betweenEyes(a, b, 1).forward, near(1, 0, 0));
  });

  test('a view made on a wide screen shows as much of its width on a phone held up', () {
    final c = OrbitCamera.from(Vector3(5, 10, 20), Vector3(5, 0, 5)), edge = Vector3(12, 0, 5);
    bool seen(OrbitCamera c, Size size) => (c.project(edge, size)?.dx ?? 1e9) <= size.width;
    expect(seen(c, const Size(900, 600)), isTrue);
    expect(seen(c, const Size(400, 600)), isFalse);
    expect(seen(c.wideOn(400 / 600), const Size(400, 600)), isTrue);
    expect(c.wideOn(2).distance, c.distance);
  });

  test('along a way, to its end', () {
    const way = [(0.0, 0.0), (4.0, 0.0), (4.0, 0.0), (4.0, 3.0)];
    expect(along(way, 2), (at: (2.0, 0.0), done: false));
    expect(along(way, 5), (at: (4.0, 1.0), done: false));
    expect(along(way, 7.5), (at: (4.0, 3.0), done: true));
    expect(lengthOf(way), 7);
    expect(tourWay((9, 9), way, (8, 8)), [(9.0, 9.0), (4.0, 0.0), (4.0, 0.0), (8.0, 8.0)]);
    expect(tourWay((9, 9), const [(1, 1), (2, 2)], (8, 8)), [(9.0, 9.0), (8.0, 8.0)]);
  });

  test('a tour is read as the server gives it; what is missing does not stop it', () {
    final t = Tour({'uid': 't', 'name': 'T', 'published': true, 'left_out': 2, 'stops': [
      {'id': 's', 'title': 'Gun', 'text': 'x', 'plan_uid': 'p', 'record_uid': 'r', 'record': {'uid': 'r', 'key': 'K-1', 'name': ''}, 'mode': 'walk',
       'camera': {'t': [6.1, 1.65, 9.2], 'target': [5.2, 1.2, 8]}, 'dwell_s': 5, 'also': ['q'], 'origin': 'ask'},
      {'id': 'u', 'mode': 'swim', 'dwell_s': 0},
    ]});
    final s = t.stops.first;
    expect((s.mode, s.recordName, s.dwell, s.also.single, s.unread, t.leftOut), (ViewMode.walk, 'K-1', const Duration(seconds: 5), 'q', true, 2));
    expect(s.camera.eye, near(6.1, 1.65, 9.2));
    expect((t.stops.last.mode, t.stops.last.dwell), (ViewMode.orbit, const Duration(seconds: 2)));
    expect(t.stops.last.camera.eye.length.isFinite, isTrue);
  });

  test('the voice reads a text in its own language', () {
    expect(languageOf('Qui nasce il fascio di elettroni, nel cannone.'), 'it-IT');
    expect(languageOf('Here the beam is born, in the gun.'), 'en-GB');
    expect(languageOf(''), 'en-GB');
  });
}
