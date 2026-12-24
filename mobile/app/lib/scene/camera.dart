/// The camera of the app's 3D view: it turns around a point, as the web's does (docs/3d-architecture.md §5.6).
library;

import 'dart:math' as math;
import 'dart:ui' show Offset, Size;

import 'package:vector_math/vector_math.dart';

import 'shapes.dart' show ShapeBox;

/// Its vertical field of view, the web's own.
const fovY = 45 * math.pi / 180;

/// How high the eyes of a person on foot are above the floor; the web's own.
const eyeM = 1.65;

/// Where the view turns around ([target]), and from where it is seen: [turn] about the vertical (0: from the south, the
/// bottom of the drawing), [tilt] above the floor, [distance] away. Metres and radians, y up.
class OrbitCamera {
  const OrbitCamera({required this.target, this.turn = 0, this.tilt = _opening, required this.distance});

  final Vector3 target;
  final double turn, tilt, distance;

  /// The web's opening view: about 55° above the floor.
  static const _opening = 0.963;
  static const _lowest = 0.05, _steepest = math.pi / 2 - 0.02;

  /// The whole floor in view, whatever the shape of the window.
  factory OrbitCamera.fit({required double width, required double depth, required double floorY, required double aspect}) {
    final half = math.tan(fovY / 2);
    return OrbitCamera(
        target: Vector3(width / 2, floorY, depth / 2),
        distance: math.max(3, 1.18 * math.max(width / 2 / (half * math.max(aspect, 0.1)), depth / 2 / half * 0.75)));
  }

  /// Looking from [eye] at [target].
  factory OrbitCamera.from(Vector3 eye, Vector3 target) {
    final back = eye - target, d = back.length;
    if (d < 1e-6) return OrbitCamera(target: target.clone(), tilt: 0, distance: 0.1);
    // Straight down has no side of its own: north is up, as on the drawing.
    final flat = math.sqrt(back.x * back.x + back.z * back.z);
    return OrbitCamera(target: target.clone(), turn: flat < 1e-6 ? 0 : math.atan2(back.x, back.z),
        tilt: math.asin((back.y / d).clamp(-1.0, 1.0)).clamp(-_steepest, _steepest), distance: d);
  }

  /// The same view, turning about a point just ahead: how one looks around on foot or in flight.
  OrbitCamera get near4 => copyWith(target: eye + forward * 4, distance: 4);

  /// On foot in front of what is looked at from above, a few steps back on the side it is seen from.
  OrbitCamera comingDown(double floorY) {
    final at = Vector3(target.x, floorY + 1.2, target.z), far = math.min(5.0, distance);
    return OrbitCamera.from(Vector3(at.x + math.sin(turn) * far, floorY + eyeM, at.z + math.cos(turn) * far), at).near4;
  }

  /// On foot, gone up to a thing, from the side it is seen from: as far as it takes to see all of it.
  OrbitCamera standingBefore(ShapeBox box, double floorY, double aspect) {
    final centre = box.centre, size = box.size, side = Vector3(eye.x - centre.x, 0, eye.z - centre.z);
    if (side.length2 < 0.01) side.setValues(0, 0, 1);
    final half = math.tan(fovY / 2) * 0.9, tall = size.y / 2 / half;
    final wide = math.sqrt(size.x * size.x + size.z * size.z) / 2 / (half * math.max(aspect, 0.1));
    final from = centre + side.normalized() * ([1.6, tall, wide].reduce(math.max) + math.max(size.x, size.z) / 2);
    return OrbitCamera.from(from..y = floorY + eyeM, centre).near4;
  }

  /// A view chosen on a wide screen, seen from farther on a narrow one: as much of its width is in it.
  OrbitCamera wideOn(double aspect) => copyWith(distance: distance * math.max(1, 1.8 / math.max(aspect, 0.3)));

  /// Looks another way from the same place, the scene pulled along by the finger.
  OrbitCamera lookedAround(Offset by) {
    const k = 0.0045;
    final from = eye, c = copyWith(turn: turn + by.dx * k, tilt: (tilt - by.dy * k).clamp(-1.4, 1.4));
    return c.copyWith(target: from + c.forward * distance);
  }

  /// Gone [right], [up] and [ahead] metres over the floor, looking the same way.
  OrbitCamera gone({double right = 0, double up = 0, double ahead = 0}) => copyWith(
      target: target + this.right * right + Vector3(-math.sin(turn), 0, -math.cos(turn)) * ahead + Vector3(0, up, 0));

  Vector3 get _away => Vector3(math.sin(turn) * math.cos(tilt), math.sin(tilt), math.cos(turn) * math.cos(tilt));
  Vector3 get eye => target + _away * distance;
  Vector3 get forward => -_away;
  Vector3 get right => Vector3(math.cos(turn), 0, -math.sin(turn));
  Vector3 get up => right.cross(forward);

  OrbitCamera copyWith({Vector3? target, double? turn, double? tilt, double? distance}) => OrbitCamera(
      target: target ?? this.target, turn: turn ?? this.turn, tilt: tilt ?? this.tilt, distance: distance ?? this.distance);

  /// Turned by a finger moved [by] pixels on a view [view] high: never below the floor, where the plan would be mirrored.
  OrbitCamera turned(Offset by, Size view) => copyWith(
      turn: turn - by.dx * math.pi / view.height, tilt: (tilt + by.dy * math.pi / view.height).clamp(_lowest, _steepest));

  /// Moved so the floor follows two fingers.
  OrbitCamera moved(Offset by, Size view) {
    final k = 2 * distance * math.tan(fovY / 2) / view.height;
    // Up the screen is away over the floor; seen from low down a small move would go very far.
    final away = Vector3(-math.sin(turn), 0, -math.cos(turn)) * (by.dy * k / math.max(0.35, math.sin(tilt)));
    return copyWith(target: target - right * (by.dx * k) + away);
  }

  /// Closer ([by] > 1) or further, towards what is at [at] on the floor.
  OrbitCamera zoomed(double by, Offset at, Size view, {double farthest = 3000}) {
    final to = (distance / by).clamp(0.8, farthest), k = 1 - to / distance;
    final p = onFloor(at, view, target.y);
    // Towards the fingers, but never off to the horizon.
    final step = p == null || (p - target).length > distance * 3 ? Vector3.zero() : (p - target) * k;
    return copyWith(target: target + step, distance: to);
  }

  /// Gone to a thing: it is the centre, seen from the same side and close enough to fill the view.
  OrbitCamera goingTo(ShapeBox box, double aspect) => copyWith(
      target: box.centre, distance: math.max(3, box.size.length * 0.8 / math.tan(fovY / 2) / math.min(1, aspect)));

  static OrbitCamera between(OrbitCamera a, OrbitCamera b, double t) {
    final turn = (b.turn - a.turn + math.pi) % (2 * math.pi) - math.pi;
    double mid(double x, double y) => x + (y - x) * t;
    return OrbitCamera(target: a.target + (b.target - a.target) * t, turn: a.turn + turn * t, tilt: mid(a.tilt, b.tilt), distance: mid(a.distance, b.distance));
  }

  /// The same from one place to look from to another: the eye goes straight there, turning on the way.
  static OrbitCamera betweenEyes(OrbitCamera a, OrbitCamera b, double t) {
    final c = between(a, b, t);
    return c.copyWith(target: a.eye + (b.eye - a.eye) * t + c.forward * c.distance);
  }

  /// The way from the eye through a point of the view.
  Vector3 ray(Offset at, Size view) {
    final h = math.tan(fovY / 2), x = (2 * at.dx / view.width - 1) * h * view.width / view.height, y = (1 - 2 * at.dy / view.height) * h;
    return (forward + right * x + up * y).normalized();
  }

  /// Where that way meets the floor at height [y]; null when it does not.
  Vector3? onFloor(Offset at, Size view, double y) {
    final d = ray(at, view), from = eye;
    final t = d.y.abs() < 1e-6 ? -1.0 : (y - from.y) / d.y;
    return t > 0 ? from + d * t : null;
  }

  /// Where a point is in the view; null behind the eye.
  Offset? project(Vector3 p, Size view) {
    final d = p - eye, z = d.dot(forward);
    if (z < near) return null;
    final k = view.height / 2 / math.tan(fovY / 2) / z;
    return Offset(view.width / 2 + d.dot(right) * k, view.height / 2 - d.dot(up) * k);
  }

  /// The part of a line that is in front of the eye; null when none is.
  (Offset, Offset)? projectLine(Vector3 a, Vector3 b, Size view) {
    final za = (a - eye).dot(forward), zb = (b - eye).dot(forward), z = near * 1.001;
    if (za < z && zb < z) return null;
    final p = za < z ? a + (b - a) * ((z - za) / (zb - za)) : a, q = zb < z ? b + (a - b) * ((z - zb) / (za - zb)) : b;
    final from = project(p, view), to = project(q, view);
    return from == null || to == null ? null : (from, to);
  }

  /// Near and far follow the distance, so that things far apart in a large plan are still told apart.
  double get near => (distance / 100).clamp(0.05, 2);
  double get far => math.max(600, distance * 12);
}
