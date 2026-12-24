import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:go_router/go_router.dart';
import 'package:vector_math/vector_math.dart' show Vector3;

import '../../app/providers.dart';
import '../../core/problem.dart';
import '../../scene/camera.dart';
import '../../scene/document.dart';
import '../../scene/renderer/scene_renderer.dart';
import '../../scene/route.dart';
import '../../scene/shapes.dart';
import '../../scene/ways.dart';
import '../../widgets/common.dart';
import 'plan3d_marks.dart';
import 'plan3d_sheets.dart';

/// A plan in 3D drawn by the app itself (docs/3d-architecture.md, P4; Settings → New 3D view). One finger turns the
/// view, two move and zoom it, a tap says what a thing is and opens it. [focus] is selected and gone to when it opens
/// ([inUid], the room or rack it is in, when it has no point of its own). [cannot] is told when this device cannot
/// draw it: the web's page is shown instead.
class NativePlan3D extends ConsumerStatefulWidget {
  const NativePlan3D({super.key, required this.planUid, this.focus, this.inUid, this.from, this.to, this.stepFree = false, required this.cannot});

  final String planUid;
  final String? focus, inUid;

  /// The way to walk, between two records, when one is asked for.
  final String? from, to;
  final bool stepFree;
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

class _NativePlan3DState extends ConsumerState<NativePlan3D> with SingleTickerProviderStateMixin {
  late final SceneRenderer _renderer;
  late final AnimationController _glide;
  (OrbitCamera, OrbitCamera)? _way;
  SceneShapes? _shapes;
  SceneDocument? _loading;
  OrbitCamera? _camera;
  Size _size = Size.zero;
  Set<String>? _layers;
  String? _picked;

  /// Relations as lines: of what is selected, or all when nothing is.
  bool _lines = false;
  late String? _from = widget.from, _to = widget.to;
  late bool _stepFree = widget.stepFree;
  AsyncValue<RouteAnswer>? _route;
  bool _gone = false;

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
    final shapes = SceneShapes.of(doc, representation: 'detailed');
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
      _layers ??= {for (final l in doc.layers) if (l.on && !_offAtFirst.contains(l.id)) l.id, 'devices'};
      if (first) _picked = asked;
      _drawn = true;
    });
    if (_camera case final c?) _renderer.look(c);
    _renderer
      ..showLayers(_layers!)
      ..select(_picked, rgbOf(doc.selected));
    unawaited(_models(shapes));
    // For ways without a network, kept with the plan.
    unawaited(ref.read(locationRepositoryProvider).waysKept(widget.planUid).then<void>((_) {}, onError: (_) {}));
    if (first && _from != null && _to != null) unawaited(_findWay());
  }

  /// The uploaded models, one after the other; one that cannot be had stays a box of its size.
  Future<void> _models(SceneShapes shapes) async {
    for (final m in shapes.models) {
      try {
        final file = await ref.read(locationRepositoryProvider).geometryBlob(m.sha256);
        if (_gone || !identical(_shapes, shapes)) return;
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
    final c = OrbitCamera.between(way.$1, way.$2, Curves.easeInOut.transform(_glide.value));
    setState(() => _camera = c);
    _renderer.look(c);
  }

  void _select(String? uid) {
    setState(() => _picked = uid);
    _renderer.select(uid, rgbOf(_shapes?.document.selected));
  }

  /// Chosen by its name: shown even where its layer was off, and gone to.
  void _choose(String uid) {
    final shapes = _shapes!, box = shapes.boxOf(uid), layer = shapes.document.layerOf(uid);
    if (!_layers!.contains(layer)) {
      setState(() => _layers = {..._layers!, layer});
      _renderer.showLayers(_layers!);
    }
    _select(uid);
    if (box != null) _goTo(_camera!.goingTo(box, _size.width / _size.height));
  }

  Future<void> _find() async {
    final uid = await FindRecordSheet.show(context, title: 'Find on this plan', document: _shapes!.document);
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
    final from = await FindRecordSheet.show(context, title: 'From where?', document: _shapes!.document, everywhere: true);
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
      final box = ShapeBox(), y = _shapes!.document.floorY;
      for (final (x, z) in way) {
        box.add(Vector3(x, y, z));
      }
      _goTo(_camera!.goingTo(box, _size.width / _size.height));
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
                    title: const Text('Relations as lines'),
                    subtitle: const Text('Of what is selected; all of them when nothing is'),
                    value: _lines,
                    onChanged: (on) {
                      setState(() => _lines = on);
                      redraw(() {});
                    },
                  ),
                for (final l in doc.layers)
                  SwitchListTile(
                    key: Key('plan3d-layer-${l.id}'),
                    title: Text(l.label),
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
    final shapes = _shapes;
    return Scaffold(
      appBar: AppBar(title: Text(doc?.name ?? '3D'), actions: [
        if (shapes != null) ...[
          IconButton(
            key: const Key('plan3d-find'),
            tooltip: 'Find on this plan',
            icon: const Icon(Icons.search),
            onPressed: _find,
          ),
          IconButton(
            key: const Key('plan3d-whole'),
            tooltip: 'The whole plan',
            icon: const Icon(Icons.zoom_out_map),
            onPressed: () => _goTo(_whole(shapes.document)),
          ),
          IconButton(
            key: const Key('plan3d-layers'),
            tooltip: 'What is shown',
            icon: const Icon(Icons.layers_outlined),
            onPressed: () => _chooseLayers(shapes.document),
          ),
        ],
      ]),
      body: scene.hasError && doc == null
          ? ProblemView(scene.error!, onRetry: () => ref.invalidate(planScene3dProvider(widget.planUid)))
          : shapes == null
              ? const Center(child: CircularProgressIndicator())
              : Column(children: [
                  Expanded(child: _view(shapes)),
                  if (_route case final route?)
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
                      close: () => setState(() => _route = null),
                    )
                  else if (_picked != null)
                    _About(
                      document: shapes.document,
                      uid: _picked!,
                      goTo: shapes.boxOf(_picked!) == null
                          ? null
                          : () => _goTo(_camera!.goingTo(shapes.boxOf(_picked!)!, _size.width / _size.height)),
                      wayThere: () => _wayTo(_picked!),
                      relations: () => _relations(_picked!),
                      close: () => _select(null),
                    ),
                ]),
    );
  }

  Widget _view(SceneShapes shapes) => LayoutBuilder(builder: (context, box) {
        _sized(box.biggest);
        return _Gestures(
          camera: () => _camera!,
          size: box.biggest,
          look: _look,
          tapped: (at) => _select(_renderer.pick(at, box.biggest, _camera!)),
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
                  style: Theme.of(context).textTheme.labelLarge!,
                ),
              )),
            ),
            if (shapes.document.scaleFrom != 'map')
              Positioned(
                left: 8,
                right: 8,
                top: 8,
                child: IgnorePointer(
                  child: Center(
                    child: _Note('Sizes are approximate: the scale of this plan is not measured.', key: const Key('plan3d-scale')),
                  ),
                ),
              ),
          ]),
        );
      });
}

/// One finger turns, two move and zoom, a tap touches.
class _Gestures extends StatefulWidget {
  const _Gestures({required this.camera, required this.size, required this.look, required this.tapped, required this.child});

  final OrbitCamera Function() camera;
  final Size size;
  final void Function(OrbitCamera) look;
  final void Function(Offset) tapped;
  final Widget child;

  @override
  State<_Gestures> createState() => _GesturesState();
}

class _GesturesState extends State<_Gestures> {
  double _scale = 1;

  @override
  Widget build(BuildContext context) => GestureDetector(
        key: const Key('plan3d-surface'),
        behavior: HitTestBehavior.opaque,
        onTapUp: (d) => widget.tapped(d.localPosition),
        onScaleStart: (_) => _scale = 1,
        onScaleUpdate: (d) {
          final c = widget.camera();
          if (d.pointerCount < 2) {
            if (d.scale == 1) widget.look(c.turned(d.focalPointDelta, widget.size));
            return;
          }
          widget.look(c.moved(d.focalPointDelta, widget.size).zoomed(d.scale / _scale, d.localFocalPoint, widget.size));
          _scale = d.scale;
        },
        child: widget.child,
      );
}

/// What is selected: its name and type, and the ways on.
class _About extends StatelessWidget {
  const _About({required this.document, required this.uid, required this.goTo, required this.wayThere, required this.relations, required this.close});

  final SceneDocument document;
  final String uid;
  final VoidCallback? goTo;
  final VoidCallback wayThere, relations, close;

  @override
  Widget build(BuildContext context) {
    final record = document.record(uid), entity = document.byRecord[uid];
    if (record == null) return const SizedBox.shrink();
    final rack = entity?.kind == 'rack' ? uid : document.rackOf(uid), tickets = document.ticketsOf(uid).length, related = document.relationsOf(uid).length;
    final unsure = entity != null && !entity.area && entity.role == 'equipment' && entity.uncertaintyM >= 0.55 ? entity.uncertaintyM : null;
    final more = [
      if (entity?.onPlan != null) 'Placed on the plan ${entity!.onPlan}.',
      if (unsure != null) 'Its place may be off by ${unsure.toStringAsFixed(1)} m.',
      if (entity?.restricted != null) 'Restricted: ${entity!.restricted}.',
      if (tickets > 0) tickets == 1 ? '1 open ticket.' : '$tickets open tickets.',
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
                  Text([record.type, if (record.key != record.title) record.key].whereType<String>().where((t) => t.isNotEmpty).join(' · '),
                      style: Theme.of(context).textTheme.bodySmall),
                ]),
              ),
              IconButton(key: const Key('plan3d-close'), tooltip: 'Close', icon: const Icon(Icons.close), onPressed: close),
            ]),
            if (more.isNotEmpty) Text(more.join(' '), style: Theme.of(context).textTheme.bodySmall),
            Wrap(spacing: 8, children: [
              FilledButton(key: const Key('plan3d-open'), onPressed: () => context.push('/asset/$uid'), child: const Text('Open')),
              if (goTo != null) TextButton(key: const Key('plan3d-goto'), onPressed: goTo, child: const Text('Go to it')),
              TextButton(key: const Key('plan3d-way'), onPressed: wayThere, child: const Text('How do I get there?')),
              if (related > 0) TextButton(key: const Key('plan3d-relations'), onPressed: relations, child: Text('Relations ($related)')),
              if (rack != null)
                TextButton(
                  key: const Key('plan3d-rack'),
                  onPressed: () => context.push(Uri(path: '/rack/$rack', queryParameters: rack == uid ? null : {'unit': uid}).toString()),
                  child: const Text('Open the rack'),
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
