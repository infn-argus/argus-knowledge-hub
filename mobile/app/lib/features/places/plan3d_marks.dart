import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:vector_math/vector_math.dart' show Vector3;
import 'package:vector_math/vector_math.dart' as vm show Matrix4;

import '../../scene/camera.dart';
import '../../scene/document.dart';
import '../../scene/shapes.dart';

/// With more relations than these their words would cover the picture; the web's own limit.
const labelled = 12;

/// A relation as an arc over the floor, higher the farther apart its ends are; as the web's `arc`.
List<Vector3> relationArc(Vector3 a, Vector3 b, [int n = 24]) {
  final dx = b.x - a.x, dz = b.z - a.z, lift = (math.sqrt(dx * dx + dz * dz) * 0.35).clamp(0.4, 6.0);
  final mid = Vector3((a.x + b.x) / 2, math.max(a.y, b.y) + lift, (a.z + b.z) / 2);
  return [
    for (var k = 0; k <= n; k++)
      a * math.pow(1 - k / n, 2).toDouble() + mid * (2 * (1 - k / n) * k / n) + b * math.pow(k / n, 2).toDouble(),
  ];
}

/// What is drawn over the picture, always in sight: the way to walk, relations, the numbers of open tickets, and the
/// name of what is selected.
class Plan3DMarks extends CustomPainter {
  Plan3DMarks({required this.shapes, required this.camera, required this.picked, required this.layers, required this.relations,
      required this.way, this.also = const [], this.carried, required this.style});

  final SceneShapes shapes;
  final OrbitCamera camera;
  final String? picked;
  final Set<String> layers;
  final List<SceneRelation> relations;

  /// Metres on this plan, across and down.
  final List<(double, double)> way;
  /// Other records a stop of a tour points out.
  final List<String> also;

  /// What is being moved: the records that go, and what takes them from where the scene has them.
  final ({Set<String> uids, vm.Matrix4 by})? carried;
  final TextStyle style;

  /// A point of a record, where it is drawn now.
  Vector3 _now(String? uid, Vector3 p) => carried != null && carried!.uids.contains(uid) ? carried!.by.transformed3(p) : p;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.clipRect(Offset.zero & size);
    _way(canvas, size);
    _relations(canvas, size);
    _tickets(canvas, size);
    _also(canvas, size);
    _selected(canvas, size);
  }

  void _line(Canvas canvas, Size size, List<Vector3> points, Paint paint, {double? metres}) {
    for (var k = 0; k + 1 < points.length; k++) {
      final seen = camera.projectLine(points[k], points[k + 1], size);
      if (seen == null) continue;
      if (metres != null) {
        final away = math.max(camera.near, ((points[k] + points[k + 1]) * 0.5 - camera.eye).dot(camera.forward));
        paint.strokeWidth = (metres * size.height / 2 / math.tan(fovY / 2) / away).clamp(4.0, 40.0);
      }
      canvas.drawLine(seen.$1, seen.$2, paint);
    }
  }

  void _way(Canvas canvas, Size size) {
    if (way.isEmpty) return;
    final y = shapes.document.floorY + 0.04, points = [for (final (x, z) in way) Vector3(x, y, z)];
    for (final (colour, metres) in [(const Color(0xffffffff), 0.36), (const Color(0xff2563eb), 0.24)]) {
      _line(canvas, size, points, Paint()..color = colour..strokeCap = StrokeCap.round, metres: metres);
    }
    for (final (p, colour) in [(points.first, const Color(0xff16a34a)), (points.last, const Color(0xff2563eb))]) {
      final at = camera.project(p, size);
      if (at == null) continue;
      canvas
        ..drawCircle(at, 9, Paint()..color = Colors.white)
        ..drawCircle(at, 6.5, Paint()..color = colour);
    }
  }

  void _relations(Canvas canvas, Size size) {
    final anchors = shapes.document.anchors;
    for (final r in relations) {
      final a = anchors[r.from], b = anchors[r.to];
      if (a == null || b == null) continue;
      final curve = relationArc(_now(r.from, a), _now(r.to, b)), colour = Color(0xff000000 | rgbOf(r.colour));
      _line(canvas, size, curve, Paint()..color = colour..strokeWidth = 2.5..strokeCap = StrokeCap.round);
      final at = relations.length > labelled ? null : camera.project(curve[curve.length ~/ 2], size);
      if (at == null) continue;
      final text = _text(r.type, style.copyWith(color: const Color(0xff0f172a), fontSize: 12));
      final plate = RRect.fromRectAndRadius(Rect.fromCenter(center: at, width: text.width + 12, height: text.height + 4), const Radius.circular(5));
      canvas
        ..drawRRect(plate, Paint()..color = Colors.white)
        ..drawRRect(plate, Paint()..color = colour..style = PaintingStyle.stroke..strokeWidth = 1.5);
      text.paint(canvas, at - Offset(text.width / 2, text.height / 2));
    }
  }

  void _tickets(Canvas canvas, Size size) {
    final doc = shapes.document;
    // Marks that would cover each other are one, with their number together; what is selected says its own below.
    final marks = <(Offset, int)>[];
    for (final t in doc.tickets) {
      final uid = uidOf(t.at), box = uid == null || uid == picked ? null : shapes.boxOf(uid);
      if (box == null || !layers.contains(doc.byRecord[uid]?.layer ?? 'devices')) continue;
      final at = camera.project(_now(uid, box.centre..y = box.max.y + 0.3), size);
      if (at == null) continue;
      final k = marks.indexWhere((m) => (m.$1 - at).distance < 20);
      k < 0 ? marks.add((at, 1)) : marks[k] = (marks[k].$1, marks[k].$2 + 1);
    }
    for (final (at, n) in marks) {
      canvas.drawCircle(at, 10, Paint()..color = const Color(0xffdc2626));
      final text = _text('$n', style.copyWith(color: Colors.white, fontSize: 12));
      text.paint(canvas, at - Offset(text.width / 2, text.height / 2));
    }
  }

  void _also(Canvas canvas, Size size) {
    for (final uid in also) {
      final box = uid == picked ? null : shapes.boxOf(uid), at = box == null ? null : camera.project(_now(uid, box.centre..y = box.max.y), size);
      if (at == null) continue;
      canvas
        ..drawCircle(at, 7, Paint()..color = Colors.white)
        ..drawCircle(at, 5, Paint()..color = const Color(0xffea580c));
      final name = shapes.document.record(uid)?.title;
      if (also.length > 6 || name == null) continue;
      final text = _text(name, style.copyWith(color: const Color(0xff0f172a), fontSize: 12), size.width * 0.4);
      final plate = Rect.fromLTWH(at.dx + 10, at.dy - text.height / 2 - 2, text.width + 8, text.height + 4);
      canvas.drawRRect(RRect.fromRectAndRadius(plate, const Radius.circular(4)), Paint()..color = Colors.white.withValues(alpha: 0.9));
      text.paint(canvas, plate.topLeft + const Offset(4, 2));
    }
  }

  void _selected(Canvas canvas, Size size) {
    final box = picked == null ? null : shapes.boxOf(picked!), record = picked == null ? null : shapes.document.record(picked!);
    if (box == null || record == null) return;
    final at = camera.project(_now(picked, box.centre..y = box.max.y), size);
    if (at == null) return;
    final text = _text(record.title, style.copyWith(color: Colors.white), size.width * 0.7);
    final where = Rect.fromCenter(center: at - Offset(0, text.height / 2 + 16), width: text.width + 16, height: text.height + 8);
    final fill = Paint()..color = const Color(0xffea580c);
    canvas
      ..drawPath(Path()..addPolygon([at, where.bottomCenter + const Offset(-7, -1), where.bottomCenter + const Offset(7, -1)], true), fill)
      ..drawRRect(RRect.fromRectAndRadius(where, const Radius.circular(6)), fill);
    text.paint(canvas, where.topLeft + const Offset(8, 4));
  }

  TextPainter _text(String s, TextStyle style, [double most = double.infinity]) =>
      TextPainter(text: TextSpan(text: s, style: style), textDirection: TextDirection.ltr, maxLines: 1, ellipsis: '…')..layout(maxWidth: most);

  @override
  bool shouldRepaint(Plan3DMarks old) =>
      old.camera != camera || old.picked != picked || old.shapes != shapes || old.layers != layers || old.style != style ||
      old.relations != relations || old.way != way || old.also != also || old.carried != carried;
}
