import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart' show Ticker;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:go_router/go_router.dart';
import 'package:vector_math/vector_math.dart' show Vector3;
import 'package:vector_math/vector_math.dart' as vm show Matrix4;

import '../../app/providers.dart';
import '../../app/tour_keeping.dart';
import '../../core/problem.dart';
import '../../i18n/i18n.dart';
import '../../scene/camera.dart';
import '../../scene/document.dart';
import '../../scene/footing.dart';
import '../../scene/moving.dart';
import '../../scene/renderer/scene_renderer.dart';
import '../../scene/route.dart';
import '../../scene/shapes.dart';
import '../../scene/tour.dart';
import '../../scene/ways.dart';
import '../../widgets/common.dart';
import 'plan3d_marks.dart';
import 'plan3d_move.dart';
import 'plan3d_sheets.dart';
import 'plan3d_tour.dart';

/// A plan in 3D drawn by the app itself (docs/3d-architecture.md, P4; Settings → New 3D view). One finger turns the
/// view, two move and zoom it, a tap says what a thing is and opens it, or takes it up to be put elsewhere; on foot or
/// in flight a finger looks around and a thumb stick goes. A [tour] is followed from stop to stop, also over other
/// plans. [focus] is selected and gone to when it opens ([inUid], the room or rack it is in, when it has no point of its own). [cannot] is told when this device cannot
/// draw it: the web's page is shown instead.
class NativePlan3D extends ConsumerStatefulWidget {
  const NativePlan3D({super.key, required this.planUid, this.focus, this.inUid, this.from, this.to, this.stepFree = false,
      this.tour, this.stop = 1, this.playing = false, this.aloud = false, required this.cannot});

  final String planUid;
  final String? focus, inUid;

  /// The way to walk, between two records, when one is asked for.
  final String? from, to;
  final bool stepFree;

  /// The tour followed, and its stop (the first is 1); whether it goes on by itself, and is read aloud.
  final String? tour;
  final int stop;
  final bool playing, aloud;
  final VoidCallback cannot;

  @override
  ConsumerState<NativePlan3D> createState() => _NativePlan3DState();
}

/// The longest side of the floor's picture, in pixels.
const _finest = 3072;

/// The plan's drawing as a picture for the floor; one made of lines is drawn finer than its own size.
@visibleForTesting
Future<ui.Image> floorPicture(Uint8List bytes) async {
  final head = String.fromCharCodes(bytes.take(300)).toLowerCase();
  if (head.contains('<svg') || head.contains('<?xml')) {
    final info = await vg.loadPicture(SvgBytesLoader(bytes), null);
    try {
      final k = _finest / math.max(info.size.longestSide, 1);
      final recorder = ui.PictureRecorder();
      final w = math.max(1, (info.size.width * k).round()), h = math.max(1, (info.size.height * k).round());
      Canvas(recorder)
        ..drawColor(Colors.white, BlendMode.src)
        ..scale(k)
        ..drawPicture(info.picture);
      final picture = recorder.endRecording();
      try {
        return await picture.toImage(w, h);
      } finally {
        picture.dispose();
      }
    } finally {
      info.picture.dispose();
    }
  }
  final buffer = await ui.ImmutableBuffer.fromUint8List(bytes);
  final codec = await ui.instantiateImageCodecWithSize(buffer, getTargetSize: (w, h) {
    final k = math.min(1.0, _finest / math.max(w, h));
    return ui.TargetImageSize(width: math.max(1, (w * k).round()), height: math.max(1, (h * k).round()));
  });
  try {
    return (await codec.getNextFrame()).image;
  } finally {
    codec.dispose();
  }
}

/// Off when the view opens, as on the web.
const _offAtFirst = {'zones', 'paths'};

/// Metres a second at a full push, and along a way: the web's own.
const _speed = {ViewMode.walk: 1.8, ViewMode.fly: 4.0};
const _pace = 2.2;

class _NativePlan3DState extends ConsumerState<NativePlan3D> with TickerProviderStateMixin {
  late final SceneRenderer _renderer;
  late final AnimationController _glide;
  (OrbitCamera, OrbitCamera)? _way;
  SceneShapes? _shapes;
  SceneDocument? _loading;
  OrbitCamera? _camera;
  Size _size = Size.zero;
  Set<String>? _layers;
  String? _picked;

  /// A record being moved, and what goes with it.
  Moving? _moving;
  ({Set<String> uids, vm.Matrix4 by})? _carried;

  /// From the finger on the floor to what it drags.
  Vector3? _grip;

  /// Where records were saved since [_stoodSince] was read: it is drawn so when it is drawn again.
  final _stood = <String, Stood>{};
  SceneDocument? _stoodSince;

  /// The document the engine has: what is moved is drawn from where that has it.
  SceneDocument? _engineHas;

  /// Relations as lines: of what is selected, or all when nothing is.
  bool _lines = false;
  late String? _from = widget.from, _to = widget.to;
  late bool _stepFree = widget.stepFree;
  AsyncValue<RouteAnswer>? _route;
  bool _gone = false;

  ViewMode _mode = ViewMode.orbit;

  /// Runs while one goes: pushed by the stick, or along a way.
  late final Ticker _going = createTicker(_step);
  Duration _since = Duration.zero;
  double _right = 0, _ahead = 0, _up = 0;
  ({List<(double, double)> way, double speed, VoidCallback? then})? _along;
  double _metres = 0;

  /// The tour, the stop one is at (0 the first), and the one the view has been brought to.
  late String? _tour = widget.tour;
  late int _at = math.max(0, widget.stop - 1);
  late bool _playing = widget.playing, _aloud = widget.aloud;
  String? _arrived;
  bool _away = false;

  /// Whether the scene is with the engine: not before it is loaded, nor while another page covers this one.
  bool _drawn = false, _covered = false;

  /// The plan's drawing, kept while the view is open.
  late final ProviderSubscription<Future<Uint8List>> _drawing;

  @override
  void initState() {
    super.initState();
    _drawing = ref.listenManual(planImageProvider(widget.planUid).future, (_, _) {});
    _renderer = ref.read(sceneRendererProvider)();
    _glide = AnimationController(vsync: this, duration: const Duration(milliseconds: 600))..addListener(_gliding);
  }

  @override
  void dispose() {
    _gone = true;
    _glide.dispose();
    _going.dispose();
    _renderer.dispose();
    super.dispose();
  }

  void _cannot() {
    if (!_gone) widget.cannot();
  }

  /// Draws the scene once its document is here; the floor's drawing comes with it, or is left white.
  Future<void> _load(SceneDocument doc) async {
    if (identical(_loading, doc)) return;
    _loading = doc;
    ui.Image? floor;
    try {
      floor = await floorPicture(await _drawing.read());
    } catch (_) {
      // Without the drawing the things on the plan are still worth seeing.
    }
    if (!identical(doc, _stoodSince)) _stood.clear();
    final now = _stood.entries.fold(doc, (d, s) => d.standing(s.key, s.value));
    final shapes = SceneShapes.of(now, representation: 'detailed');
    try {
      await _renderer.start();
      if (_gone || !identical(_loading, doc)) return;
      await _renderer.load(shapes, floor: floor);
    } catch (_) {
      return _cannot();
    } finally {
      floor?.dispose();
    }
    if (_gone || !identical(_loading, doc)) return;
    if (_covered) return _renderer.unload();
    final first = _shapes == null, asked = [widget.focus, widget.inUid].where((u) => u != null && shapes.boxOf(u) != null).firstOrNull;
    setState(() {
      _shapes = shapes;
      _engineHas = now;
      _layers ??= {for (final l in doc.layers) if (l.on && !_offAtFirst.contains(l.id)) l.id, 'devices'};
      if (first) _picked = asked;
      _drawn = true;
    });
    if (_camera case final c?) _renderer.look(c);
    _renderer.showLayers(_layers!);
    _light();
    if (_moving case final m?) _put3d(m);
    unawaited(_models(shapes, doc));
    // For ways without a network, kept with the plan.
    unawaited(ref.read(locationRepositoryProvider).waysKept(widget.planUid).then<void>((_) {}, onError: (_) {}));
    if (first && _from != null && _to != null) unawaited(_findWay());
  }

  /// The uploaded models, one after the other; one that cannot be had stays a box of its size.
  Future<void> _models(SceneShapes shapes, SceneDocument doc) async {
    for (final m in shapes.models) {
      try {
        final file = await ref.read(locationRepositoryProvider).geometryBlob(m.sha256);
        if (_gone || !identical(_loading, doc)) return;
        await _renderer.addModel(m.sha256, file);
      } catch (_) {
        if (_gone) return;
      }
    }
  }

  /// Covered by another page, which may be a 3D view too: its memory is given back, and it is drawn again on return.
  void _seen(bool seen) {
    if (seen != _covered) return;
    _covered = !seen;
    if (seen) return;
    _halt();
    _loading = null;
    Future.microtask(() {
      if (_gone || !_covered) return;
      setState(() => _drawn = false);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!_gone && _covered) _renderer.unload();
      });
    });
  }

  OrbitCamera _whole(SceneDocument d) =>
      OrbitCamera.fit(width: d.width, depth: d.depth, floorY: d.floorY, aspect: _size.width / math.max(1, _size.height));

  void _look(OrbitCamera c) {
    _glide.stop();
    _put(c);
  }

  /// Moved by the person: a walk along a way ends there, and the stop of a tour is left.
  void _byHand(OrbitCamera c) {
    _along = null;
    _away = true;
    _look(c);
  }

  void _put(OrbitCamera c) {
    setState(() => _camera = c);
    _renderer.look(c);
  }

  void _goTo(OrbitCamera to) {
    final from = _camera;
    if (from == null || MediaQuery.disableAnimationsOf(context)) return _look(to);
    _way = (from, to);
    _glide.forward(from: 0);
  }

  void _gliding() {
    final way = _way;
    if (way == null) return;
    final t = Curves.easeInOut.transform(_glide.value);
    _put(_mode == ViewMode.orbit ? OrbitCamera.between(way.$1, way.$2, t) : OrbitCamera.betweenEyes(way.$1, way.$2, t));
  }

  /// To a thing, as one goes about: seen from above, or stood in front of.
  void _goToThing(ShapeBox box) {
    final aspect = _size.width / _size.height, c = _camera!;
    _halt();
    _away = true;
    _goTo(switch (_mode) {
      ViewMode.orbit => c.goingTo(box, aspect),
      ViewMode.walk => _clear(c.standingBefore(box, _shapes!.document.floorY, aspect), box.centre),
      ViewMode.fly => c.goingTo(box, aspect).near4,
    });
  }

  /// Another way to go about: coming down, one stands in front of what was looked at; back above, the view turns about
  /// what is ahead.
  void _go(ViewMode mode) {
    final was = _mode, c = _camera;
    if (mode == was || c == null) return;
    _halt();
    _away = true;
    setState(() => _mode = mode);
    if (mode == ViewMode.walk) {
      final floor = _shapes!.document.floorY;
      return _goTo(was == ViewMode.orbit ? _clear(c.comingDown(floor), Vector3(c.target.x, floor + 1.2, c.target.z)) : _clear(_atEyes(c)));
    }
    if (mode == ViewMode.fly) return _look(c.near4);
    _goTo(c.copyWith(tilt: math.max(c.tilt, 0.35), distance: 8));
  }

  OrbitCamera _atEyes(OrbitCamera c) => c.gone(up: _shapes!.document.floorY + eyeM - c.eye.y);

  /// On foot there, or beside it when something stands there: still looking at [at], else the same way.
  OrbitCamera _clear(OrbitCamera c, [Vector3? at]) {
    final doc = _shapes!.document, eye = c.eye, to = at ?? eye + c.forward * 4;
    final (x, z) = placeToStand(blocksOf(doc, representation: 'detailed'), (eye.x, eye.z), (to.x, to.z), extent: (w: doc.width, d: doc.depth));
    final gone = Vector3(x - eye.x, 0, z - eye.z);
    if (gone.length2 < 1e-6) return c;
    return at == null ? c.copyWith(target: c.target + gone) : OrbitCamera.from(eye + gone, at).near4;
  }

  /// A finger on the picture stops a walk that goes by itself.
  void _touched() {
    if (_along == null) return;
    _halt();
    setState(() => _away = true);
  }

  void _halt() {
    _along = null;
    _right = _ahead = _up = 0;
    _going.stop();
  }

  void _push({double? right, double? ahead, double? up}) {
    _right = right ?? _right;
    _ahead = ahead ?? _ahead;
    _up = up ?? _up;
    if (_right == 0 && _ahead == 0 && _up == 0) return;
    _along = null;
    _away = true;
    _glide.stop();
    _start();
  }

  void _start() {
    if (_going.isActive) return;
    _since = Duration.zero;
    _going.start();
  }

  void _step(Duration now) {
    final seconds = math.min(0.1, (now - _since).inMicroseconds / 1e6), c = _camera, on = _along;
    _since = now;
    if (c == null) return;
    final floor = _shapes!.document.floorY;
    if (on != null) {
      _metres += seconds * on.speed;
      final here = along(on.way, _metres), next = along(on.way, _metres + 2.5);
      final eye = Vector3(here.at.$1, floor + eyeM, here.at.$2), to = Vector3(next.at.$1, floor + eyeM - 0.25, next.at.$2);
      final was = eye + c.forward * 4;
      // Turns towards the way ahead as one walks, rather than at once.
      if (!next.done) was.setFrom((was..y = to.y) + (to - was) * math.min(1, seconds * 3));
      _put(OrbitCamera.from(eye, was).near4);
      if (here.done) {
        _halt();
        on.then?.call();
      }
      return;
    }
    if (_right == 0 && _ahead == 0 && _up == 0) return _going.stop();
    // In flight faster the higher one is: from far above, a building is otherwise a long way.
    final v = _speed[_mode]! * seconds * (_mode == ViewMode.fly ? math.max(1, (c.eye.y - floor) / 10) : 1);
    // On foot at the height of a person, in flight never under the floor.
    final up = _mode == ViewMode.walk
        ? (floor + eyeM - c.eye.y) * math.min(1.0, seconds * 6)
        : math.max(_up * v, floor + 0.2 - c.eye.y);
    _put(c.gone(right: _right * v, up: up, ahead: _ahead * v));
  }

  /// Walks along the way found, on this plan.
  void _walkIt() {
    final way = _way2d(_route);
    if (way.length < 2) return;
    _halt();
    final y = _shapes!.document.floorY + eyeM, first = way.first, next = along(way, 2.5).at;
    setState(() => _mode = ViewMode.walk);
    _look(OrbitCamera.from(Vector3(first.$1, y, first.$2), Vector3(next.$1, y - 0.25, next.$2)).near4);
    _walk(way, _pace, null);
  }

  void _walk(List<(double, double)> way, double speed, VoidCallback? then) {
    _along = (way: way, speed: speed, then: then);
    _metres = 0;
    _start();
  }

  Tour? get _touring => _tour == null ? null : ref.read(toursProvider).value?.where((t) => t.uid == _tour && t.stops.isNotEmpty).firstOrNull;

  Future<void> _tours(List<Tour> tours) async {
    final t = await showModalBottomSheet<Tour>(
        context: context, showDragHandle: true, isScrollControlled: true, useSafeArea: true, builder: (_) => ToursSheet(tours: tours));
    if (t == null || _gone) return;
    setState(() {
      _route = null;
      _playing = _aloud = false;
    });
    _toStop(t, 0);
  }

  /// To a stop: here, or on the plan it is on, whose view takes this one's place in the same tour.
  void _toStop(Tour t, int k) {
    final s = t.stops[k];
    if (s.planUid != widget.planUid) {
      final there = Uri(path: '/plan/${s.planUid}/3d', queryParameters: {
        'tour': t.uid, 'stop': '${k + 1}', if (_playing) 'play': '1', if (_aloud) 'aloud': '1',
      }).toString();
      _halt();
      // From a plan opened by itself one comes back to it.
      if (_tour == null) {
        unawaited(context.push(there));
      } else {
        context.pushReplacement(there);
      }
      return;
    }
    setState(() {
      _tour = t.uid;
      _at = k;
    });
  }

  /// Brings the view to the stop one is at, once the scene and the tour are here. On to the next one on foot, one walks
  /// there where the way is drawn.
  Future<void> _follow() async {
    final t = _touring;
    if (t == null || _camera == null || !_drawn || _covered) return;
    final k = math.min(_at, t.stops.length - 1), s = t.stops[k], before = k > 0 ? t.stops[k - 1] : null, was = _arrived;
    if (s.id == was || s.planUid != widget.planUid) return;
    _arrived = s.id;
    _halt();
    unawaited(ref.read(tourKeeperProvider.notifier).begin(t, here: widget.planUid));
    final from = before?.recordUid, to = s.recordUid;
    if (before == null || before.id != was || before.planUid != widget.planUid || from == null || to == null ||
        _mode != ViewMode.walk || s.mode != ViewMode.walk || MediaQuery.disableAnimationsOf(context)) {
      return _showStop(s);
    }
    _away = false;
    RouteAnswer? r;
    try {
      r = await _ask(from, to, false);
    } catch (_) {
      // Without a way one is simply there.
    }
    if (_gone || _covered || _arrived != s.id || _tour != t.uid || _away) return;
    if (r == null || !r.found || r.legs.length != 1 || r.legs.single.planUid != widget.planUid) return _showStop(s);
    final way = tourWay((_camera!.eye.x, _camera!.eye.z), r.legs.single.points, (s.eye.x, s.eye.z));
    setState(() => _picked = null);
    _light();
    _walk(way, math.max(_pace, lengthOf(way) / 6), () => _showStop(s));
  }

  void _showStop(TourStop s) {
    _halt();
    final shapes = _shapes!, uid = s.recordUid == null || shapes.document.record(s.recordUid!) == null ? null : s.recordUid;
    final layer = uid == null ? null : shapes.document.layerOf(uid);
    setState(() {
      _mode = s.mode;
      _picked = uid;
      _away = false;
      if (layer != null) _layers = {..._layers!, layer};
    });
    _renderer.showLayers(_layers!);
    _light();
    // On foot one stands where the stop is; from above, all that it shows is brought in.
    _goTo(s.mode == ViewMode.orbit ? s.camera.wideOn(_size.width / math.max(1, _size.height)) : s.camera);
  }

  void _comeBack(Tour t) {
    final s = t.stops[_at];
    s.planUid == widget.planUid ? _showStop(s) : _toStop(t, _at);
  }

  void _leaveTour() {
    _halt();
    ref.read(tourKeeperProvider.notifier).stop();
    setState(() {
      _tour = _arrived = null;
      _playing = _aloud = false;
    });
    _light();
  }

  /// What a stop is about keeps its own colours: on a tour the things themselves are looked at. Its name says which it is.
  void _light() {
    final s = _touring?.stops.elementAtOrNull(_at);
    _renderer.select(s != null && s.recordUid == _picked ? null : _picked, rgbOf(_shapes?.document.selected));
  }

  void _select(String? uid) {
    // Another one chosen: the move of the one before is dropped.
    if (_moving != null && _moving!.uid != uid) _leaveMove();
    setState(() => _picked = uid);
    _light();
  }

  /// Takes up the record selected, to put it elsewhere.
  void _takeUp(String uid) {
    final from = Standing.of(_shapes!.document, uid);
    if (from == null) return;
    // What was said of the move before would lie over the buttons of this one.
    ScaffoldMessenger.of(context).removeCurrentSnackBar();
    _halt();
    _put3d(Moving(uid, from, from));
  }

  /// Draws a move where it is now.
  void _put3d(Moving m) {
    final doc = _shapes!.document, e = doc.byRecord[m.uid];
    if (e == null) return;
    final t = m.to.on(doc, e), yaw = m.to.yaw(e);
    setState(() {
      _moving = m;
      _carried = (uids: _carried?.uids ?? doc.heldBy(m.uid).uids, by: carrying(e, t, yaw));
    });
    _draw(m.uid, t, yaw);
  }

  void _draw(String uid, Vector3 t, double yaw) {
    final e = _engineHas?.byRecord[uid];
    if (e != null) _renderer.carry(uid, e.t == t && e.yaw == yaw ? null : carrying(e, t, yaw));
  }

  void _leaveMove() {
    final m = _moving, e = m == null ? null : _shapes!.document.byRecord[m.uid];
    if (e == null) return;
    _draw(m!.uid, e.t, e.yaw);
    setState(() {
      _moving = null;
      _carried = null;
    });
  }

  /// A touch while something is moved: it goes to that point of its floor.
  void _touchedFloor(Offset at) {
    final m = _moving!, doc = _shapes!.document;
    if (m.saving) return;
    final p = _camera!.onFloor(at, _size, doc.byRecord[m.uid]!.t.y);
    if (p != null) _put3d(m.put(m.to.at(doc, p.x, p.z)));
  }

  /// Whether a finger put down there is on what is being moved, or so near that it is meant.
  bool _grab(Offset at) {
    final m = _moving;
    if (m == null || m.saving) return false;
    final doc = _shapes!.document, e = doc.byRecord[m.uid]!, here = m.to.on(doc, e), seen = _camera!.project(here, _size);
    if ((seen == null || (seen - at).distance > 36) && !_carried!.uids.contains(_renderer.pick(at, _size, _camera!))) return false;
    final p = _camera!.onFloor(at, _size, e.t.y);
    _grip = p == null ? null : here - p;
    return _grip != null;
  }

  void _drag(Offset at) {
    final m = _moving, grip = _grip;
    if (m == null || grip == null || m.saving) return;
    final doc = _shapes!.document, p = _camera!.onFloor(at, _size, doc.byRecord[m.uid]!.t.y);
    if (p != null) _put3d(m.put(m.to.at(doc, p.x + grip.x, p.z + grip.z)));
  }

  /// Saves it as its new place: it stays in its room and on its floor, only its point and the way it faces change.
  Future<void> _saveMove() async {
    final m = _moving!, e = _shapes!.document.byRecord[m.uid]!, places = ref.read(locationRepositoryProvider);
    final read = ref.read(planScene3dProvider(widget.planUid)).value;
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _moving = Moving(m.uid, m.from, m.to, saving: true));
    var placeUid = e.placement?.placeUid, levelUid = e.placement?.levelUid;
    try {
      if (e.placement == null) {
        final now = await places.indoors(m.uid);
        (placeUid, levelUid) = (now.placeUid, now.levelUid);
      }
      await places.placeOnPlan(m.uid, planUid: widget.planUid, x: m.to.savedX, y: m.to.savedY,
          placeUid: placeUid, levelUid: levelUid, rotation: m.to.rotation);
    } catch (p) {
      if (!_gone) setState(() => _moving = Moving(m.uid, m.from, m.to, problem: p is Problem ? p.message : tr('ARGUS did not answer.')));
      return;
    }
    if (_gone) return;
    ref.invalidate(planInfoProvider(widget.planUid));
    ref.invalidate(indoorProvider(m.uid));
    ref.invalidate(assetLocationProvider(m.uid));
    messenger.showSnackBar(SnackBar(content: Text(tr('{name} was moved.', {'name': _shapes!.document.record(m.uid)?.title ?? tr('It')}))));
    // The plan is read again, so that the copy kept on the phone has it too; the server may stand it a little
    // differently (in line with a beam, against a wall), and what it says is what is drawn.
    final here = _settled(m.uid, (t: m.to.on(_shapes!.document, e), yaw: m.to.yaw(e),
        placement: (placeUid: placeUid, levelUid: levelUid, x: m.to.savedX, y: m.to.savedY, rotation: m.to.rotation)), read);
    try {
      final said = (await places.scene3d(widget.planUid)).byRecord[m.uid];
      // Meanwhile it may have been taken up again.
      if (said == null || _gone || _moving != null || !identical(_stood[m.uid], here)) return;
      if ((said.t - here.t).length > 0.001 || (said.yaw - here.yaw).abs() > 0.001) {
        _settled(m.uid, (t: said.t, yaw: said.yaw, placement: said.placement), read);
      }
    } catch (_) {
      // It was saved all the same.
    }
  }

  /// What was moved stands there now, whatever [read], the document read before, says.
  Stood _settled(String uid, Stood s, SceneDocument? read) {
    if (!identical(read, _stoodSince)) _stood.clear();
    _stoodSince = read;
    _stood[uid] = s;
    _draw(uid, s.t, s.yaw);
    setState(() {
      _shapes = SceneShapes.of(_shapes!.document.standing(uid, s), representation: 'detailed');
      _moving = null;
      _carried = null;
    });
    return s;
  }

  /// Chosen by its name: shown even where its layer was off, and gone to.
  void _choose(String uid) {
    final shapes = _shapes!, box = shapes.boxOf(uid), layer = shapes.document.layerOf(uid);
    if (!_layers!.contains(layer)) {
      setState(() => _layers = {..._layers!, layer});
      _renderer.showLayers(_layers!);
    }
    _select(uid);
    if (box != null) _goToThing(box);
  }

  Future<void> _find() async {
    final uid = await FindRecordSheet.show(context, title: tr('Find on this plan'), document: _shapes!.document);
    if (uid != null && !_gone) _choose(uid);
  }

  Future<void> _relations(String uid) async {
    final other = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => RelationsSheet(document: _shapes!.document, uid: uid, lines: _lines, showLines: (v) => setState(() => _lines = v)),
    );
    if (other != null && !_gone) _choose(other);
  }

  /// Asks where from, then for the way to [to].
  Future<void> _wayTo(String to) async {
    final from = await FindRecordSheet.show(context, title: tr('From where?'), document: _shapes!.document, everywhere: true);
    if (from == null || _gone) return;
    _from = from;
    _to = to;
    await _findWay();
  }

  /// The server's answer, or, without a network, that of the device over the ways it kept.
  Future<RouteAnswer> _ask(String from, String to, bool stepFree) async {
    final places = ref.read(locationRepositoryProvider);
    try {
      return await places.route(from: from, to: to, stepFree: stepFree);
    } on Problem catch (p) {
      if (p.code != ProblemCode.offline) rethrow;
      final KeptWays kept;
      try {
        kept = await places.waysKept(widget.planUid);
      } catch (_) {
        throw p;
      }
      final now = DateTime.now();
      return kept.route(from: from, to: to, stepFree: stepFree,
          today: '${now.year}-${now.month.toString().padLeft(2, '0')}-${now.day.toString().padLeft(2, '0')}');
    }
  }

  Future<void> _findWay() async {
    final from = _from!, to = _to!, stepFree = _stepFree;
    setState(() => _route = const AsyncLoading());
    final answer = await AsyncValue.guard(() => _ask(from, to, stepFree));
    if (_gone || _from != from || _to != to || _stepFree != stepFree || _route == null) return;
    setState(() => _route = answer);
    // The panel has changed the view's size by then.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_gone || _camera == null) return;
      final way = _way2d(answer);
      if (way.isEmpty) return;
      // Seen from above, whole.
      _halt();
      setState(() => _mode = ViewMode.orbit);
      final box = ShapeBox(), y = _shapes!.document.floorY;
      for (final (x, z) in way) {
        box.add(Vector3(x, y, z));
      }
      _goTo(_camera!.copyWith(tilt: math.max(_camera!.tilt, 0.8)).goingTo(box, _size.width / _size.height));
    });
  }

  /// The way on this plan.
  List<(double, double)> _way2d(AsyncValue<RouteAnswer>? r) =>
      r?.value?.legs.where((l) => l.planUid == widget.planUid).expand((l) => l.points).toList() ?? const [];

  void _openLeg(String planUid) => context.push(Uri(path: '/plan/$planUid/3d',
      queryParameters: {'from': _from!, 'to': _to!, if (_stepFree) 'steps': 'no'}).toString());

  void _sized(Size size) {
    if (size.isEmpty) return;
    final first = _camera == null;
    _size = size;
    if (!first) return;
    final shapes = _shapes!, whole = _whole(shapes.document), box = _picked == null ? null : shapes.boxOf(_picked!);
    _camera = box == null ? whole : whole.goingTo(box, size.width / size.height);
    _renderer.look(_camera!);
  }

  Future<void> _chooseLayers(SceneDocument doc) => showModalBottomSheet<void>(
        context: context,
        showDragHandle: true,
        isScrollControlled: true,
        builder: (_) => SafeArea(
          child: StatefulBuilder(
            builder: (_, redraw) => SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                if (doc.relations.isNotEmpty)
                  SwitchListTile(
                    key: const Key('plan3d-all-relations'),
                    title: Text(tr('Relations as lines')),
                    subtitle: Text(tr('Of what is selected; all of them when nothing is')),
                    value: _lines,
                    onChanged: (on) {
                      setState(() => _lines = on);
                      redraw(() {});
                    },
                  ),
                for (final l in doc.layers)
                  SwitchListTile(
                    key: Key('plan3d-layer-${l.id}'),
                    title: Text(tr(l.label)),
                    value: _layers!.contains(l.id),
                    onChanged: (on) {
                      setState(() => _layers = on ? {..._layers!, l.id} : ({..._layers!}..remove(l.id)));
                      _renderer.showLayers(_layers!);
                      redraw(() {});
                    },
                  ),
              ]),
            ),
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final scene = ref.watch(planScene3dProvider(widget.planUid));
    final doc = scene.value;
    _seen(TickerMode.of(context));
    if (doc != null && !_covered) unawaited(Future.microtask(() => _gone ? null : _load(doc)));
    final shapes = _shapes, asked = ref.watch(toursProvider), tours = asked.value ?? const <Tour>[], tour = _touring;
    if (tour != null) {
      _at = math.min(_at, tour.stops.length - 1);
      unawaited(Future.microtask(() => _gone ? null : _follow()));
    }
    final stop = tour?.stops[_at];
    return PopScope(
      // Going back while something is moved leaves the move first.
      canPop: _moving == null,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && _moving?.saving == false) _leaveMove();
      },
      child: Scaffold(
      appBar: AppBar(title: Text(doc?.name ?? '3D'), actions: [
        if (shapes != null) ...[
          if (tours.isNotEmpty && tour == null && _moving == null)
            IconButton(
              key: const Key('plan3d-tours'),
              tooltip: tr('Tours'),
              icon: const Icon(Icons.tour_outlined),
              onPressed: () => _tours(tours),
            ),
          if (_moving == null) IconButton(
            key: const Key('plan3d-find'),
            tooltip: tr('Find on this plan'),
            icon: const Icon(Icons.search),
            onPressed: _find,
          ),
          IconButton(
            key: const Key('plan3d-whole'),
            tooltip: tr('The whole plan'),
            icon: const Icon(Icons.zoom_out_map),
            onPressed: () {
              _halt();
              _away = true;
              setState(() => _mode = ViewMode.orbit);
              _goTo(_whole(shapes.document));
            },
          ),
          IconButton(
            key: const Key('plan3d-layers'),
            tooltip: tr('What is shown'),
            icon: const Icon(Icons.layers_outlined),
            onPressed: () => _chooseLayers(shapes.document),
          ),
        ],
      ]),
      body: scene.hasError && doc == null
          ? Column(children: [
              Expanded(child: ProblemView(scene.error!, onRetry: () => ref.invalidate(planScene3dProvider(widget.planUid)))),
              // One plan that cannot be opened does not end the tour.
              if (tour != null) _tourPanel(tour),
            ])
          : shapes == null
              ? const Center(child: CircularProgressIndicator())
              : Column(children: [
                  Expanded(child: _view(shapes, stop)),
                  if (_tour != null && tour == null && !asked.isLoading)
                    MaterialBanner(
                      key: const Key('plan3d-tour-missing'),
                      content: Text(asked.hasError ? tr('The tour could not be opened.') : tr('This tour is not there, or is not for you to see.')),
                      actions: [TextButton(onPressed: _leaveTour, child: Text(tr('Close')))],
                    ),
                  if (_moving case final m?)
                    _movePanel(shapes.document, m)
                  else if (_route case final route?)
                    RoutePanel(
                      answer: route,
                      planUid: widget.planUid,
                      stepFree: _stepFree,
                      setStepFree: (v) {
                        _stepFree = v;
                        unawaited(_findWay());
                      },
                      fromElsewhere: () => _wayTo(_to!),
                      openPlan: _openLeg,
                      walkIt: _way2d(route).length < 2 ? null : _walkIt,
                      close: () => setState(() => _route = null),
                    )
                  else if (tour != null && (_picked == null || _picked == stop!.recordUid))
                    _tourPanel(tour)
                  else if (_picked != null)
                    _About(
                      document: shapes.document,
                      uid: _picked!,
                      goTo: shapes.boxOf(_picked!) == null
                          ? null
                          : () => _goToThing(shapes.boxOf(_picked!)!),
                      wayThere: () => _wayTo(_picked!),
                      relations: () => _relations(_picked!),
                      move: shapes.document.byRecord[_picked!]?.movable != true || !_drawn ? null : () => _takeUp(_picked!),
                      close: () => _select(null),
                    ),
                ]),
    ));
  }

  Widget _movePanel(SceneDocument doc, Moving m) {
    final e = doc.byRecord[m.uid]!;
    return MovePanel(
      moving: m,
      title: doc.record(m.uid)?.title ?? 'it',
      metres: m.to.metresFrom(m.from, doc),
      facing: m.to.facing(e),
      turn: (by) => _put3d(m.put(m.to.turned(e, by))),
      save: _saveMove,
      cancel: _leaveMove,
    );
  }

  Widget _tourPanel(Tour tour) => TourPanel(
        tour: tour,
        at: _at,
        playing: _playing,
        aloud: _aloud,
        seen: !_covered,
        away: _away && _arrived == tour.stops[_at].id,
        goTo: (k) => _toStop(tour, k),
        play: (v) => setState(() => _playing = v),
        readAloud: (v) => setState(() => _aloud = v),
        comeBack: () => _comeBack(tour),
        leave: _leaveTour,
      );

  Widget _view(SceneShapes shapes, TourStop? stop) => Stack(children: [
        Positioned.fill(child: _picture(shapes, stop)),
        Positioned(right: 8, top: 8, child: _ModeButton(mode: _mode, go: _go)),
        if (_mode != ViewMode.orbit)
          Positioned(left: 12, bottom: 12, child: WalkStick(key: const Key('plan3d-stick'), pushed: (right, ahead) => _push(right: right, ahead: ahead))),
        if (_mode == ViewMode.fly)
          Positioned(
            right: 12,
            bottom: 12,
            child: Column(children: [
              LiftButton(key: const Key('plan3d-up'), up: true, held: (on) => _push(up: on ? 1 : 0)),
              LiftButton(key: const Key('plan3d-down'), up: false, held: (on) => _push(up: on ? -1 : 0)),
            ]),
          ),
      ]);

  Widget _picture(SceneShapes shapes, TourStop? stop) => LayoutBuilder(builder: (context, box) {
        _sized(box.biggest);
        return _Gestures(
          camera: () => _camera!,
          size: box.biggest,
          look: _byHand,
          around: _mode == ViewMode.orbit,
          touched: _touched,
          tapped: (at) => _moving != null ? _touchedFloor(at) : _select(_renderer.pick(at, box.biggest, _camera!)),
          grab: _grab,
          drag: _drag,
          child: Stack(children: [
            Positioned.fill(child: ColoredBox(color: const Color(0xffeef2f7), child: _drawn ? _renderer.view(context, failed: _cannot) : const Center(child: CircularProgressIndicator()))),
            Positioned.fill(
              child: IgnorePointer(child: CustomPaint(
                painter: Plan3DMarks(
                  shapes: shapes,
                  camera: _camera!,
                  picked: _picked,
                  layers: _layers!,
                  // Not over a way to walk, which they would cover.
                  relations: !_lines || _route != null ? const [] : _picked == null ? shapes.document.relations : shapes.document.relationsOf(_picked!),
                  way: _way2d(_route),
                  also: stop?.also ?? const [],
                  carried: _carried,
                  style: Theme.of(context).textTheme.labelLarge!,
                ),
              )),
            ),
            if (shapes.document.scaleFrom != 'map')
              Positioned(
                left: 8,
                right: 64,
                top: 8,
                child: IgnorePointer(
                  child: Center(
                    child: _Note(tr('Sizes are approximate: the scale of this plan is not measured.'), key: const Key('plan3d-scale')),
                  ),
                ),
              ),
          ]),
        );
      });
}

/// How one goes about: around, on foot, in flight.
class _ModeButton extends StatelessWidget {
  const _ModeButton({required this.mode, required this.go});

  final ViewMode mode;
  final ValueChanged<ViewMode> go;

  static const _names = {
    ViewMode.orbit: (Icons.threed_rotation, 'From above', 'One finger turns the view, two move and zoom it'),
    ViewMode.walk: (Icons.directions_walk, 'Walk', 'A finger looks around, the stick goes'),
    ViewMode.fly: (Icons.flight, 'Fly', 'The same, up and down too'),
  };

  @override
  Widget build(BuildContext context) => Material(
        elevation: 2,
        shape: const CircleBorder(),
        color: Colors.white.withValues(alpha: 0.9),
        child: PopupMenuButton<ViewMode>(
          key: const Key('plan3d-mode'),
          tooltip: tr('How to go about'),
          initialValue: mode,
          icon: Icon(_names[mode]!.$1, color: Theme.of(context).colorScheme.primary),
          onSelected: go,
          itemBuilder: (_) => [
            for (final MapEntry(key: m, value: (icon, name, how)) in _names.entries)
              PopupMenuItem(
                key: Key('plan3d-mode-${m.name}'),
                value: m,
                child: ListTile(contentPadding: EdgeInsets.zero, leading: Icon(icon), title: Text(tr(name)), subtitle: Text(tr(how))),
              ),
          ],
        ),
      );
}

/// One finger turns, two move and zoom, a tap touches. Not [around]: on foot or in flight, a finger looks around.
class _Gestures extends StatefulWidget {
  const _Gestures({required this.camera, required this.size, required this.look, required this.around, required this.touched,
      required this.tapped, required this.grab, required this.drag, required this.child});

  /// Whether a finger put down there takes hold of something, which [drag] then takes along.
  final bool Function(Offset) grab;
  final void Function(Offset) drag;

  final OrbitCamera Function() camera;
  final Size size;
  final void Function(OrbitCamera) look;
  final bool around;

  /// A finger is down: what goes by itself stops.
  final VoidCallback touched;
  final void Function(Offset) tapped;
  final Widget child;

  @override
  State<_Gestures> createState() => _GesturesState();
}

class _GesturesState extends State<_Gestures> {
  double _scale = 1;
  Offset _down = Offset.zero;
  bool _holding = false;

  @override
  Widget build(BuildContext context) => Listener(onPointerDown: (e) {
        _down = e.localPosition;
        widget.touched();
      }, child: GestureDetector(
        key: const Key('plan3d-surface'),
        behavior: HitTestBehavior.opaque,
        onTapUp: (d) => widget.tapped(d.localPosition),
        onScaleStart: (d) {
          _scale = 1;
          _holding = d.pointerCount == 1 && widget.grab(_down);
        },
        onScaleUpdate: (d) {
          if (_holding && d.pointerCount == 1) return widget.drag(d.localFocalPoint);
          final c = widget.camera();
          if (!widget.around) return widget.look(c.lookedAround(d.focalPointDelta));
          if (d.pointerCount < 2) {
            if (d.scale == 1) widget.look(c.turned(d.focalPointDelta, widget.size));
            return;
          }
          widget.look(c.moved(d.focalPointDelta, widget.size).zoomed(d.scale / _scale, d.localFocalPoint, widget.size));
          _scale = d.scale;
        },
        child: widget.child,
      ));
}

/// What is selected: its name and type, and the ways on.
class _About extends StatelessWidget {
  const _About({required this.document, required this.uid, required this.goTo, required this.wayThere, required this.relations, required this.move, required this.close});

  final SceneDocument document;
  final String uid;

  /// [move]: null when this person may not, or not on this plan.
  final VoidCallback? goTo, move;
  final VoidCallback wayThere, relations, close;

  @override
  Widget build(BuildContext context) {
    final record = document.record(uid), entity = document.byRecord[uid];
    if (record == null) return const SizedBox.shrink();
    final rack = entity?.kind == 'rack' ? uid : document.rackOf(uid), tickets = document.ticketsOf(uid).length, related = document.relationsOf(uid).length;
    final unsure = entity != null && !entity.area && entity.role == 'equipment' && entity.uncertaintyM >= 0.55 ? entity.uncertaintyM : null;
    final more = [
      if (entity?.onPlan != null) tr('Placed on the plan {onPlan}.', {'onPlan': entity!.onPlan}),
      if (unsure != null) tr('Its place may be off by {toStringAsFixed} m.', {'toStringAsFixed': unsure.toStringAsFixed(1)}),
      if (entity?.restricted != null) tr('Restricted: {restricted}.', {'restricted': entity!.restricted}),
      if (tickets > 0) trn(tickets, '{n} open ticket.', '{n} open tickets.'),
    ];
    return Material(
      key: const Key('plan3d-about'),
      elevation: 4,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(record.title, style: Theme.of(context).textTheme.titleMedium, maxLines: 2, overflow: TextOverflow.ellipsis),
                  Text([if (record.type != null) builtIn(record.type!), if (record.key != record.title) record.key].whereType<String>().where((t) => t.isNotEmpty).join(' · '),
                      style: Theme.of(context).textTheme.bodySmall),
                ]),
              ),
              IconButton(key: const Key('plan3d-close'), tooltip: tr('Close'), icon: const Icon(Icons.close), onPressed: close),
            ]),
            if (more.isNotEmpty) Text(more.join(' '), style: Theme.of(context).textTheme.bodySmall),
            Wrap(spacing: 8, children: [
              FilledButton(key: const Key('plan3d-open'), onPressed: () => context.push('/asset/$uid'), child: Text(tr('Open'))),
              if (goTo != null) TextButton(key: const Key('plan3d-goto'), onPressed: goTo, child: Text(tr('Go to it'))),
              TextButton(key: const Key('plan3d-way'), onPressed: wayThere, child: Text(tr('How do I get there?'))),
              if (move != null) TextButton(key: const Key('plan3d-move'), onPressed: move, child: Text(tr('Move it'))),
              if (related > 0) TextButton(key: const Key('plan3d-relations'), onPressed: relations, child: Text(tr('Relations ({related})', {'related': related}))),
              if (rack != null)
                TextButton(
                  key: const Key('plan3d-rack'),
                  onPressed: () => context.push(Uri(path: '/rack/$rack', queryParameters: rack == uid ? null : {'unit': uid}).toString()),
                  child: Text(tr('Open the rack')),
                ),
            ]),
          ]),
        ),
      ),
    );
  }
}

class _Note extends StatelessWidget {
  const _Note(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.9), borderRadius: BorderRadius.circular(6)),
        child: Text(text, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Colors.black87)),
      );
}
