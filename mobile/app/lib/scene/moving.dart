/// Moving a record on its plan in 3D: where it stands, turned and carried over the floor (docs/3d-architecture.md §7.3).
library;

import 'dart:math' as math;

import 'package:vector_math/vector_math.dart';

import 'document.dart';

/// Where a record stands: a point of the plan, in the plan's own units, and the way it faces, in degrees clockwise
/// from the plan's up; null when nobody has said, which moving it does not change.
class Standing {
  const Standing(this.x, this.y, this.rotation);

  final double x, y;
  final double? rotation;

  /// As the plan says, else as it is drawn.
  static Standing? of(SceneDocument doc, String uid) {
    final e = doc.byRecord[uid], k = doc.metresPerUnit;
    if (e == null || k <= 0) return null;
    return Standing(e.placement?.x ?? e.t.x / k, e.placement?.y ?? e.t.z / k, e.placement?.rotation);
  }

  /// At a point of the floor, kept on the plan.
  Standing at(SceneDocument doc, double x, double z) {
    final k = doc.metresPerUnit;
    return Standing((x / k).clamp(0, doc.width / k), (z / k).clamp(0, doc.depth / k), rotation);
  }

  /// Turned clockwise [by] degrees, from the way it is drawn when nobody has said.
  Standing turned(SceneEntity e, double by) => Standing(x, y, (facing(e) + by) % 360);

  double facing(SceneEntity e) => rotation ?? (-e.yaw * 180 / math.pi).roundToDouble() % 360;

  double yaw(SceneEntity e) => rotation == null ? e.yaw : -rotation! * math.pi / 180;

  Vector3 on(SceneDocument doc, SceneEntity e) => Vector3(x * doc.metresPerUnit, e.t.y, y * doc.metresPerUnit);

  /// As it is saved: the plan's units to a tenth, as the web does.
  double get savedX => (x * 10).round() / 10;
  double get savedY => (y * 10).round() / 10;

  /// How far apart, in metres.
  double metresFrom(Standing o, SceneDocument doc) =>
      math.sqrt((x - o.x) * (x - o.x) + (y - o.y) * (y - o.y)) * doc.metresPerUnit;

  @override
  bool operator ==(Object other) => other is Standing && other.x == x && other.y == y && other.rotation == rotation;
  @override
  int get hashCode => Object.hash(x, y, rotation);
}

/// What takes a thing from where [e] is drawn to [t], facing [yaw].
Matrix4 carrying(SceneEntity e, Vector3 t, double yaw) =>
    Matrix4.translation(t)..rotateY(yaw - e.yaw)..translateByVector3(-e.t);

/// Where a record was saved, and as what: the document read before does not say it.
typedef Stood = ({Vector3 t, double yaw, ScenePlacement? placement});

extension MovedDocument on SceneDocument {
  SceneDocument standing(String uid, Stood s) {
    final e = byRecord[uid];
    return e == null ? this : moved(e, SceneEntity.moved(e, s.t, s.yaw, s.placement), carrying(e, s.t, s.yaw));
  }
}
