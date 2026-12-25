import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:argus_field/app/app.dart';
import 'package:argus_field/app/providers.dart';
import 'package:argus_field/app/router.dart';
import 'package:argus_field/features/ask/voice.dart';
import 'package:argus_field/features/places/plan3d_marks.dart';
import 'package:argus_field/features/places/plan3d_native.dart';
import 'package:argus_field/features/places/plan3d_screen.dart';
import 'package:argus_field/scene/camera.dart';
import 'package:argus_field/scene/document.dart';
import 'package:argus_field/scene/renderer/scene_renderer.dart';
import 'package:argus_field/scene/shapes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:vector_math/vector_math.dart' show Vector3;
import 'package:vector_math/vector_math.dart' as vm show Matrix4;

import 'fake_server.dart';
import 'harness.dart';

http.Response _json(Object body) => http.Response.bytes(utf8.encode(jsonEncode(body)), 200, headers: {'content-type': 'application/json'});
final _png = base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC');

/// Stands in for the graphics card: remembers what it was asked, and says what is touched.
class _Renderer implements SceneRenderer {
  _Renderer({this.cannot = false});
  final bool cannot;
  SceneShapes? shapes;
  (int, int)? floor;
  String? touched, selected;
  Set<String> layers = {};
  OrbitCamera? camera;
  final models = <String>[];
  bool disposed = false;
  int loads = 0, unloads = 0;

  /// Where what was moved is drawn: what takes it there from where the scene has it.
  final carried = <String, vm.Matrix4>{};

  @override
  Future<void> start() async => cannot ? throw StateError('no graphics') : null;
  @override
  Future<void> load(SceneShapes shapes, {ui.Image? floor}) async {
    loads++;
    carried.clear();
    this.shapes = shapes;
    // As the engine does: it reads the picture while it is given.
    this.floor = floor == null || floor.debugDisposed ? null : (floor.width, floor.height);
  }
  @override
  Future<void> addModel(String sha256, Uint8List glb) async => models.add(sha256);
  @override
  void showLayers(Set<String> layers) => this.layers = layers;
  @override
  void select(String? uid, int colour) => selected = uid;
  @override
  void carry(String uid, vm.Matrix4? by) => by == null ? carried.remove(uid) : carried[uid] = by;
  @override
  String? pick(Offset at, Size view, OrbitCamera camera) => touched;
  @override
  void look(OrbitCamera camera) => this.camera = camera;
  @override
  Widget view(BuildContext context, {required VoidCallback failed}) => const ColoredBox(color: Colors.blueGrey);
  @override
  void unload() => unloads++;
  @override
  void dispose() => disposed = true;
}

/// Reads until it is told that it has, or to be quiet.
class _Voice implements Voice, SpeaksLanguages {
  final said = <(String, String)>[];
  Completer<void>? _now;
  bool broken = false;
  int quieted = 0;

  bool get talking => _now != null;
  void finish() {
    _now?.complete();
    _now = null;
  }

  @override
  Future<void> speakIn(String language, String text) {
    if (broken) throw StateError('no voice');
    said.add((language, text));
    return (_now = Completer<void>()).future;
  }
  @override
  Future<void> quiet() async {
    quieted++;
    finish();
  }
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

final _room = (jsonDecode(File('../../docs/scene/fixtures/rack-room.scene.json').readAsStringSync()) as Map).cast<String, Object?>();
final _doc = SceneDocument(_room);
String _uidOf(String kind) => _doc.entities.firstWhere((e) => e.kind == kind).record!.uid;

void main() {
  Future<(Running, _Renderer)> open(WidgetTester tester, {bool on = true, String query = '', bool cannot = false, http.Response? scene, Map<String, http.Response> routes = const {}, _Voice? voice}) async {
    final renderer = _Renderer(cannot: cannot);
    final app = await start(tester,
        stored: {...signedIn, if (on) 'argus.pref.native-3d': '1'},
        overrides: [
          sceneRendererProvider.overrideWithValue(() => renderer),
          if (voice != null) voiceProvider.overrideWithValue(voice),
          embeddedPageProvider.overrideWithValue((context, ref, page) => Text('embedded $page')),
        ]);
    app.server.routes.addAll(routes);
    app.server.routes['GET /v1/plans/p1/scene3d'] = scene ?? _json(_room);
    app.server.routes['GET /v1/plans/p1/image'] = http.Response.bytes(_png, 200, headers: {'content-type': 'image/png'});
    ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp))).read(routerProvider).go('/plan/p1/3d$query');
    // The plan's picture is decoded outside the test's own clock.
    for (var k = 0; k < 20 && find.byKey(const Key('plan3d-surface')).evaluate().isEmpty; k++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
      await tester.pump(const Duration(milliseconds: 20));
    }
    return (app, renderer);
  }

  testWidgets('off unless asked for: the web view is shown as before', (tester) async {
    final (_, renderer) = await open(tester, on: false);
    expect(find.textContaining('embedded '), findsOneWidget);
    expect(renderer.shapes, isNull);
  });

  testWidgets('a switch in the settings turns it on, and it stays on', (tester) async {
    final app = await start(tester);
    await app.go('/settings');
    await app.tap('settings-native-3d');
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('settings-native-3d'))).value, isTrue);
  });

  testWidgets('a touch says what a thing is, and opens it', (tester) async {
    final (app, renderer) = await open(tester);
    expect(renderer.shapes!.document.entities.length, _doc.entities.length);
    expect(renderer.floor, (1, 1), reason: "the plan's drawing lies on the floor");
    expect(renderer.layers, isNot(contains('zones')), reason: 'off at first, as on the web');
    expect(find.byKey(const Key('plan3d-about')), findsNothing);

    final unit = _uidOf('rack_unit');
    renderer.touched = unit;
    await tester.tap(find.byKey(const Key('plan3d-surface')));
    await tester.pump();
    expect(renderer.selected, unit);
    expect(find.text(_doc.record(unit)!.title), findsOneWidget);
    expect(find.byKey(const Key('plan3d-rack')), findsOneWidget, reason: 'a unit is in a rack');

    renderer.touched = null;
    await tester.tap(find.byKey(const Key('plan3d-surface')));
    await tester.pump();
    expect(renderer.selected, isNull);
    expect(find.byKey(const Key('plan3d-about')), findsNothing);

    renderer.touched = unit;
    await tester.tap(find.byKey(const Key('plan3d-surface')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('plan3d-open')));
    await tester.pump(const Duration(milliseconds: 500));
    expect(app.server.requests.any((r) => r.url.path.contains(unit)), isTrue);
  });

  testWidgets('a finger turns the view, and the whole plan comes back', (tester) async {
    final (_, renderer) = await open(tester);
    final before = renderer.camera!;
    await tester.drag(find.byKey(const Key('plan3d-surface')), const Offset(120, 0));
    await tester.pump();
    expect(renderer.camera!.turn, isNot(closeTo(before.turn, 0.1)));
    expect(renderer.camera!.distance, before.distance);
    await tester.tap(find.byKey(const Key('plan3d-whole')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(renderer.camera!.turn, closeTo(0, 1e-3));
  });

  testWidgets('two fingers moved apart come closer, without turning', (tester) async {
    final (_, renderer) = await open(tester);
    final before = renderer.camera!, middle = tester.getCenter(find.byKey(const Key('plan3d-surface')));
    final one = await tester.startGesture(middle - const Offset(40, 0)), two = await tester.startGesture(middle + const Offset(40, 0));
    for (var k = 0; k < 8; k++) {
      await one.moveBy(const Offset(-10, 0));
      await two.moveBy(const Offset(10, 0));
      await tester.pump(const Duration(milliseconds: 16));
    }
    await one.up();
    await two.up();
    await tester.pump(const Duration(milliseconds: 400));
    expect(renderer.camera!.distance, lessThan(before.distance * 0.6));
    expect(renderer.camera!.turn, closeTo(before.turn, 0.02));
    expect(renderer.selected, isNull, reason: 'it was no touch');
  });

  testWidgets('opened for a record, it is selected and gone to; or the rack it is in', (tester) async {
    final rack = _uidOf('rack');
    final (_, renderer) = await open(tester, query: '?focus=unknown&in=$rack');
    expect(renderer.selected, rack);
    expect((renderer.camera!.target - renderer.shapes!.boxOf(rack)!.centre).length, lessThan(1e-6));
  });

  Future<void> settle(WidgetTester tester) async {
    for (var k = 0; k < 8; k++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  testWidgets('a thing is found by its name, shown even where its layer was off, and gone to', (tester) async {
    final (_, renderer) = await open(tester);
    final zone = _doc.entities.firstWhere((e) => e.kind == 'zone').record!;
    await tester.tap(find.byKey(const Key('plan3d-find')));
    await settle(tester);
    await tester.enterText(find.byKey(const Key('plan3d-find-text')), 'zzzz');
    await tester.pump();
    expect(find.text('Nothing on this plan is called this.'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('plan3d-find-text')), zone.title);
    await tester.pump();
    await tester.tap(find.byKey(Key('plan3d-found-${zone.uid}')));
    await settle(tester);
    expect(renderer.selected, zone.uid);
    expect(renderer.layers, contains('zones'));
    expect((renderer.camera!.target - renderer.shapes!.boxOf(zone.uid)!.centre).length, lessThan(1e-6));
  });

  Plan3DMarks marks(WidgetTester tester) => tester
      .widgetList<CustomPaint>(find.byType(CustomPaint)).map((p) => p.painter).whereType<Plan3DMarks>().single;

  testWidgets('covered by another page its memory is given back; on return it is drawn again as it was left', (tester) async {
    final (app, renderer) = await open(tester);
    final unit = _uidOf('rack_unit');
    renderer.touched = unit;
    await tester.tap(find.byKey(const Key('plan3d-surface')));
    await tester.drag(find.byKey(const Key('plan3d-surface')), const Offset(120, 0));
    await tester.pump();
    final left = renderer.camera!;
    expect((renderer.loads, renderer.unloads), (1, 0));
    final router = ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp))).read(routerProvider);
    // A sheet over it does not cover it.
    await tester.tap(find.byKey(const Key('plan3d-layers')));
    await settle(tester);
    expect(renderer.unloads, 0);
    Navigator.of(tester.element(find.byKey(const Key('plan3d-layer-racks')))).pop();
    await settle(tester);

    unawaited(router.push('/settings'));
    await settle(tester);
    expect((renderer.loads, renderer.unloads), (1, 1));
    renderer.camera = null;
    router.pop();
    for (var k = 0; k < 10; k++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect((renderer.loads, renderer.unloads), (2, 1));
    expect(renderer.selected, unit);
    expect((renderer.camera!.turn, renderer.camera!.distance), (left.turn, left.distance));
    expect(app.server.requests.where((r) => r.url.path.endsWith('/scene3d')).length, 1, reason: 'not asked for again');

    router.go('/settings');
    await settle(tester);
    expect(renderer.disposed, isTrue);
  });

  testWidgets('its relations are told, drawn as lines, and lead to the other one', (tester) async {
    final (_, renderer) = await open(tester);
    final r = _doc.relations.first;
    renderer.touched = r.from;
    await tester.tap(find.byKey(const Key('plan3d-surface')));
    await tester.pump();
    expect(marks(tester).relations, isEmpty);
    await tester.tap(find.byKey(const Key('plan3d-relations')));
    await settle(tester);
    await tester.tap(find.byKey(const Key('plan3d-relations-lines')));
    await tester.pump();
    expect(marks(tester).relations.length, _doc.relationsOf(r.from).length);
    final k = _doc.relationsOf(r.from).indexWhere((x) => x.to == r.to);
    await tester.tap(find.byKey(Key('plan3d-relation-$k')));
    await settle(tester);
    expect(renderer.selected, r.to);
    expect(marks(tester).relations.length, _doc.relationsOf(r.to).length);
  });

  Map<String, Object?> way({bool found = true}) => {
        'from': {'uid': 'a', 'name': 'Entrance'},
        'to': {'uid': 'b', 'name': 'Pump'},
        'found': found,
        if (!found) 'reason': 'No way is drawn on this plan yet.',
        if (found) ...{
          'm': 61.2,
          'minutes': 1,
          'legs': [
            {'plan': {'uid': 'p1', 'name': 'Ground floor'}, 'points': [[1, 2], [5, 2], [5, 9]], 'm': 11, 'by': [{'kind': 'door', 'name': null}],
             'then': {'kind': 'stairs', 'to_plan': 'First floor'}},
            {'plan': {'uid': 'p2', 'name': 'First floor'}, 'points': [[1, 1], [3, 1]], 'm': 50.2, 'by': []},
          ],
          'restricted': [{'uid': 'z', 'name': 'Bunker', 'why': 'Radiation area'}],
          'unsure': ['The stairs are not measured.'],
        },
      };

  testWidgets('the way to walk to a thing: asked from where, drawn, and told with what is not entered freely', (tester) async {
    final (app, renderer) = await open(tester);
    app.server.routes['GET /v1/routes'] = _json(way());
    final rack = _uidOf('rack'), room = _doc.entities.firstWhere((e) => e.kind == 'room').record!;
    renderer.touched = rack;
    await tester.tap(find.byKey(const Key('plan3d-surface')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('plan3d-way')));
    await settle(tester);
    await tester.enterText(find.byKey(const Key('plan3d-find-text')), room.title);
    await settle(tester);
    await tester.tap(find.byKey(Key('plan3d-found-${room.uid}')));
    await settle(tester);
    final asked = app.server.requests.lastWhere((r) => r.url.path == '/v1/routes').url.queryParameters;
    expect((asked['from'], asked['to'], asked['step_free']), (room.uid, rack, null));
    expect(find.text('61 m, about 1 min from Entrance'), findsOneWidget);
    expect(find.textContaining('Bunker: Radiation area'), findsOneWidget);
    expect(find.textContaining('ask before you go'), findsOneWidget);
    expect(find.text('Then the stairs to First floor'), findsOneWidget);
    expect(marks(tester).way, [(1.0, 2.0), (5.0, 2.0), (5.0, 9.0)], reason: 'only what is on this plan');

    await tester.ensureVisible(find.byKey(const Key('plan3d-route-steps')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('plan3d-route-steps')));
    await settle(tester);
    expect(app.server.requests.lastWhere((r) => r.url.path == '/v1/routes').url.queryParameters['step_free'], 'true');

    await tester.ensureVisible(find.byKey(const Key('plan3d-route-close')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('plan3d-route-close')));
    await tester.pump();
    expect(marks(tester).way, isEmpty);
    expect(find.byKey(const Key('plan3d-about')), findsOneWidget);
  });

  testWidgets('opened with a way to walk, it is found at once; where there is none, the reason is said', (tester) async {
    final (app, _) = await open(tester, query: '?from=a&to=b&steps=no', routes: {'GET /v1/routes': _json(way(found: false))});
    await settle(tester);
    expect(app.server.requests.lastWhere((r) => r.url.path == '/v1/routes').url.queryParameters, {'from': 'a', 'to': 'b', 'step_free': 'true'});
    expect(find.text('No way is drawn on this plan yet.'), findsOneWidget);
    expect(marks(tester).way, isEmpty);
  });

  testWidgets('without a network the way is found on the phone, from what was kept when the plan was open', (tester) async {
    final rack = _uidOf('rack'), room = _doc.entities.firstWhere((e) => e.kind == 'room').record!.uid;
    Map<String, Object?> spot(double x) => {'plan': 'p1', 'at': [x, 2.0], for (final k in ['any', 'free']) k: {'edge': 0, 't': x / 10, 'off': 1.0, 'through': []}};
    final (app, _) = await open(tester, routes: {
      'GET /v1/plans/p1/ways/kept': _json({
        'plans': [{'uid': 'p1', 'name': 'Ground floor', 'nodes': [
          {'id': 'a', 'kind': 'junction', 'x': 0.0, 'z': 1.0}, {'id': 'b', 'kind': 'junction', 'x': 10.0, 'z': 1.0},
        ], 'edges': [{'a': 'a', 'b': 'b', 'through': [[0, 0.4, 0.5]]}]}],
        'links': [], 'areas': [{'uid': null, 'name': 'A restricted area', 'level': 1}],
        'spots': [spot(2), spot(8)],
        'records': {room: {'name': 'Room', 'key': null, 'spot': 0}, rack: {'name': 'Rack', 'key': null, 'spot': 1}},
      }),
    });
    await settle(tester);
    final router = ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp))).read(routerProvider)..go('/');
    await settle(tester);
    app.server.offline = true;
    router.go('/plan/p1/3d?from=$room&to=$rack');
    for (var k = 0; k < 30; k++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.text('8 m, about 1 min from Room'), findsOneWidget);
    expect(find.textContaining('A restricted area'), findsOneWidget);
    expect(find.byKey(const Key('plan3d-route-kept')), findsOneWidget);
    expect(marks(tester).way, [(2.0, 2.0), (2.0, 1.0), (8.0, 1.0), (8.0, 2.0)]);
  });

  testWidgets('what is shown can be chosen', (tester) async {
    final (_, renderer) = await open(tester);
    await tester.tap(find.byKey(const Key('plan3d-layers')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(find.byKey(const Key('plan3d-layer-racks')));
    await tester.pump();
    expect(renderer.layers, isNot(contains('racks')));
    expect(renderer.layers, contains('places'));
  });

  testWidgets('where the device cannot draw it, the other view is shown and it is said', (tester) async {
    final (_, renderer) = await open(tester, cannot: true);
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.textContaining('embedded '), findsOneWidget);
    expect(find.textContaining('cannot draw the new 3D view'), findsOneWidget);
    expect(renderer.disposed, isTrue);
  });

  testWidgets('opened once, it opens again without a network, and says it is a saved copy', (tester) async {
    final (app, renderer) = await open(tester);
    final router = ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp))).read(routerProvider);
    router.go('/');
    await settle(tester);
    app.server.offline = true;
    await tester.scrollUntilVisible(find.byKey(const Key('home-plan-p1')), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.byKey(const Key('home-plan-p1')));
    for (var k = 0; k < 30; k++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.byKey(const Key('plan3d-surface')), findsOneWidget);
    expect(renderer.loads, 2);
    expect(renderer.floor, (1, 1), reason: 'with its drawing');
    expect(find.byKey(const Key('offline-banner')), findsOneWidget);
  });

  testWidgets('a plan that is no longer theirs to see leaves the list', (tester) async {
    final (app, _) = await open(tester);
    final container = ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp)));
    expect((await container.read(keptPlansProvider).read()).map((p) => (p.uid, p.name, p.in3d)), [('p1', _doc.name, true)]);
    container.read(routerProvider).go('/');
    await settle(tester);
    app.server.routes['GET /v1/plans/p1/scene3d'] = FakeArgus.problem(404, 'not_found');
    container.read(routerProvider).go('/plan/p1/3d');
    await settle(tester);
    expect(await container.read(keptPlansProvider).read(), isEmpty);
  });

  testWidgets('a plan one may not see is said, not drawn', (tester) async {
    final (_, renderer) = await open(tester, scene: http.Response('{"detail":"Not found"}', 404));
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('Not found'), findsOneWidget);
    expect(renderer.shapes, isNull);
  });

  testWidgets("a drawing made of lines is made into a picture finer than its own size", (tester) async {
    await tester.runAsync(() async {
      final svg = utf8.encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" width="200" height="100"><rect width="50" height="50" fill="#ff0000"/></svg>');
      final image = await floorPicture(Uint8List.fromList(svg));
      expect((image.width, image.height), (3072, 1536));
      final pixels = (await image.toByteData())!;
      int red(int x, int y) => pixels.getUint8((y * image.width + x) * 4 + 1);   // its green: 0 where red
      expect(red(100, 100), lessThan(10));
      expect(red(3000, 1500), greaterThan(245), reason: 'white where nothing is drawn');
      expect((await floorPicture(_png)).width, 1);
    });
  });

  // ------------------------------------------------------------------ going about

  void at(_Renderer r, double x, double? y, double z, {double within = 1e-3, String? reason}) {
    final e = r.camera!.eye;
    expect(e.x, closeTo(x, within), reason: reason);
    if (y != null) expect(e.y, closeTo(y, within), reason: reason);
    expect(e.z, closeTo(z, within), reason: reason);
  }

  Future<void> mode(WidgetTester tester, String name) async {
    await tester.tap(find.byKey(const Key('plan3d-mode')));
    await settle(tester);
    await tester.tap(find.byKey(Key('plan3d-mode-$name')));
    await settle(tester);
  }

  testWidgets('on foot the stick goes, a finger looks around, and the eyes stay at their height', (tester) async {
    final (_, renderer) = await open(tester);
    expect(find.byKey(const Key('plan3d-stick')), findsNothing);
    await mode(tester, 'walk');
    final floor = _doc.floorY, start = renderer.camera!;
    expect(start.eye.y, closeTo(floor + eyeM, 1e-3));

    final stick = await tester.startGesture(tester.getCenter(find.byKey(const Key('plan3d-stick'))));
    await stick.moveBy(const Offset(0, -60));
    for (var k = 0; k < 20; k++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    final on = renderer.camera!;
    final went = on.eye - start.eye;
    expect(went.length, closeTo(1.8, 0.2), reason: 'a second at a walking pace');
    expect(went.normalized().dot(start.forward..y = 0), greaterThan(0.95));

    // The other thumb looks around meanwhile.
    await tester.dragFrom(tester.getTopLeft(find.byKey(const Key('plan3d-surface'))) + const Offset(60, 60), const Offset(80, 0));
    await tester.pump(const Duration(milliseconds: 50));
    expect(renderer.camera!.turn, isNot(closeTo(on.turn, 0.05)));
    await stick.up();
    await tester.pump(const Duration(milliseconds: 50));
    final stopped = renderer.camera!.eye;
    await tester.pump(const Duration(seconds: 1));
    expect((renderer.camera!.eye - stopped).length, 0);
    expect(stopped.y, closeTo(floor + eyeM, 1e-3));
    expect(tester.binding.hasScheduledFrame, isFalse, reason: 'standing still nothing is drawn again');

    await mode(tester, 'orbit');
    expect(find.byKey(const Key('plan3d-stick')), findsNothing);
    expect(renderer.camera!.tilt, greaterThan(0.3));
  });

  testWidgets('in flight one goes up and down too, never under the floor', (tester) async {
    final (_, renderer) = await open(tester);
    await mode(tester, 'fly');
    final y = renderer.camera!.eye.y;
    final up = await tester.startGesture(tester.getCenter(find.byKey(const Key('plan3d-up'))));
    for (var k = 0; k < 30; k++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    await up.up();
    expect(renderer.camera!.eye.y, greaterThan(y + 3));
    final down = await tester.startGesture(tester.getCenter(find.byKey(const Key('plan3d-down'))));
    for (var k = 0; k < 400; k++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    await down.up();
    await tester.pump();
    expect(renderer.camera!.eye.y, closeTo(_doc.floorY + 0.2, 1e-3));
  });

  testWidgets('coming down where a cabinet stands, one is beside it', (tester) async {
    final rack = (_room['entities']! as List).cast<Map<String, Object?>>().firstWhere((e) => e['kind'] == 'rack');
    Map<String, Object?> at(double z) => {...rack, 'id': 'asset:in-the-way-$z', 'record': {'uid': 'in-the-way-$z', 'name': 'In the way'},
      'pose': {...rack['pose']! as Map<String, Object?>, 't': [_doc.width / 2, _doc.floorY, z]}};
    // The view from above looks at the middle of the plan, from the south: one comes down 5 m south of it.
    final z = _doc.depth / 2 + 5;
    final (_, renderer) = await open(tester, scene: _json({..._room, 'entities': [...(_room['entities']! as List), at(z)]}));
    await mode(tester, 'walk');
    final eye = renderer.camera!.eye, box = renderer.shapes!.boxOf('in-the-way-$z')!;
    expect((eye.x - _doc.width / 2).abs() + (eye.z - z).abs(), lessThan(4), reason: 'near where one would have been');
    expect(eye.x > box.max.x + 0.3 || eye.x < box.min.x - 0.3 || eye.z > box.max.z + 0.3 || eye.z < box.min.z - 0.3, isTrue, reason: '$eye');
    expect(eye.y, closeTo(_doc.floorY + eyeM, 1e-3));
  });

  testWidgets('on foot one goes up to a thing that was asked for', (tester) async {
    final (_, renderer) = await open(tester);
    await mode(tester, 'walk');
    final rack = _uidOf('rack');
    renderer.touched = rack;
    await tester.tapAt(tester.getTopLeft(find.byKey(const Key('plan3d-surface'))) + const Offset(60, 60));
    await settle(tester);
    await tester.tap(find.byKey(const Key('plan3d-goto')));
    await settle(tester);
    final c = renderer.camera!, to = renderer.shapes!.boxOf(rack)!.centre - c.eye;
    expect(c.eye.y, closeTo(_doc.floorY + eyeM, 1e-3));
    expect(to.normalized().dot(c.forward), greaterThan(0.99));
  });

  testWidgets('a way found is walked, until a finger stops it', (tester) async {
    final (_, renderer) = await open(tester, query: '?from=a&to=b', routes: {'GET /v1/routes': _json(way())});
    await settle(tester);
    await tester.ensureVisible(find.byKey(const Key('plan3d-route-walk')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('plan3d-route-walk')));
    await tester.pump();
    for (var k = 0; k < 20; k++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    at(renderer, 1 + 2.2, null, 2, within: 0.2);
    await tester.tapAt(tester.getTopLeft(find.byKey(const Key('plan3d-surface'))) + const Offset(60, 60));
    await tester.pump();
    final there = renderer.camera!.eye;
    await tester.pump(const Duration(seconds: 1));
    expect((renderer.camera!.eye - there).length, 0);
  });

  testWidgets('a way walked to its end ends there', (tester) async {
    final (_, renderer) = await open(tester, query: '?from=a&to=b', routes: {'GET /v1/routes': _json(way())});
    await settle(tester);
    await tester.ensureVisible(find.byKey(const Key('plan3d-route-walk')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('plan3d-route-walk')));
    for (var k = 0; k < 140; k++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    at(renderer, 5, _doc.floorY + eyeM, 9);
    expect(tester.binding.hasScheduledFrame, isFalse);
  });

  // ------------------------------------------------------------------ tours

  final rackUid = _uidOf('rack'), unitUid = _uidOf('rack_unit');
  Map<String, Object?> stop(String id, {String plan = 'p1', String mode = 'walk', String? record, List<double> t = const [2, 1.65, 2], List<double> at = const [2, 1.65, 0], String text = 'Here is the rack of the servers.'}) => {
        'id': id, 'title': 'Stop $id', 'text': text, 'plan_uid': plan, 'record_uid': record, 'mode': mode,
        'record': record == null ? null : {'uid': record, 'key': 'K', 'name': 'N', 'type': 'Rack'},
        'camera': {'t': t, 'target': at}, 'dwell_s': 3,
      };
  http.Response tours(List<Map<String, Object?>> stops, {int leftOut = 0}) =>
      _json([{'uid': 't1', 'name': 'Round', 'description': null, 'published': true, 'version': 1, 'stops': stops, 'left_out': leftOut, 'may_edit': false}]);

  Future<void> later(WidgetTester tester) async {
    for (var k = 0; k < 15; k++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 10)));
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  testWidgets('without tours there is nothing to choose', (tester) async {
    await open(tester, routes: {'GET /v1/tours': _json(const [])});
    expect(find.byKey(const Key('plan3d-tours')), findsNothing);
  });

  testWidgets('a tour is chosen, its stops seen as they were made, and left', (tester) async {
    final (app, renderer) = await open(tester, routes: {
      'GET /v1/tours': tours([stop('a', record: rackUid), stop('b', mode: 'orbit', record: 'gone', t: [4, 6, 9], at: [4, 0, 3])], leftOut: 1),
    });
    await settle(tester);
    await tester.tap(find.byKey(const Key('plan3d-tours')));
    await settle(tester);
    expect(find.text('2 stops · 1 on plans you may not see · on this phone'), findsOneWidget);
    await tester.tap(find.byKey(const Key('plan3d-tour-t1')));
    await settle(tester);
    expect(find.text('Round · 1 of 2'), findsOneWidget);
    expect(find.text('Here is the rack of the servers.'), findsOneWidget);
    at(renderer, 2, 1.65, 2);
    expect(find.byKey(const Key('plan3d-stick')), findsOneWidget, reason: 'the stop is on foot');
    expect(renderer.selected, isNull, reason: 'what is looked at keeps its colours');
    expect(marks(tester).picked, rackUid);
    expect(tester.widget<IconButton>(find.byKey(const Key('plan3d-tour-return'))).onPressed, isNull);
    final height = tester.getSize(find.byKey(const Key('plan3d-tour'))).height;

    // Looking elsewhere, one can come back.
    await tester.dragFrom(tester.getTopLeft(find.byKey(const Key('plan3d-surface'))) + const Offset(60, 60), const Offset(150, 0));
    await tester.pump();
    expect(tester.getSize(find.byKey(const Key('plan3d-tour'))).height, height, reason: 'the stick stays under the thumb');
    await tester.tap(find.byKey(const Key('plan3d-tour-return')));
    await settle(tester);
    expect(renderer.camera!.turn, closeTo(0, 1e-3));

    // Touching something else says what it is; closed, the tour is there again.
    renderer.touched = unitUid;
    await tester.tapAt(tester.getTopLeft(find.byKey(const Key('plan3d-surface'))) + const Offset(60, 60));
    await settle(tester);
    expect(find.byKey(const Key('plan3d-tour')), findsNothing);
    expect(renderer.selected, unitUid);
    await tester.tap(find.byKey(const Key('plan3d-close')));
    await tester.pump();

    await tester.tap(find.byKey(const Key('plan3d-tour-next')));
    await settle(tester);
    expect(find.text('Round · 2 of 2'), findsOneWidget);
    final seen = tester.getSize(find.byKey(const Key('plan3d-surface')));
    final from = OrbitCamera.from(Vector3(4, 6, 9), Vector3(4, 0, 3)).wideOn(seen.width / seen.height).eye;
    at(renderer, from.x, from.y, from.z, within: 0.5);
    expect(find.byKey(const Key('plan3d-stick')), findsNothing);
    expect(tester.widget<IconButton>(find.byKey(const Key('plan3d-tour-next'))).onPressed, isNull);

    await tester.tap(find.byKey(const Key('plan3d-tour-leave')));
    await tester.pump();
    expect(find.byKey(const Key('plan3d-tour')), findsNothing);
    expect(find.byKey(const Key('plan3d-tours')), findsOneWidget);
    expect(app.server.requests.where((r) => r.url.path == '/v1/tours').length, 1);
  });

  testWidgets('on foot one walks to the next stop where the way is drawn', (tester) async {
    final (app, renderer) = await open(tester, query: '?tour=t1&stop=1', routes: {
      'GET /v1/tours': tours([stop('a', record: rackUid), stop('b', record: unitUid, t: [8, 1.65, 8], at: [8, 1.65, 6])]),
      'GET /v1/routes': _json({'from': {'uid': 'a', 'name': 'A'}, 'to': {'uid': 'b', 'name': 'B'}, 'found': true, 'm': 12, 'minutes': 1,
        'legs': [{'plan': {'uid': 'p1', 'name': 'G'}, 'points': [[1, 1], [2, 8], [9, 9]], 'm': 12, 'by': []}], 'restricted': [], 'unsure': []}),
    });
    await later(tester);
    await tester.tap(find.byKey(const Key('plan3d-tour-next')));
    for (var k = 0; k < 16; k++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(app.server.requests.lastWhere((r) => r.url.path == '/v1/routes').url.queryParameters, {'from': rackUid, 'to': unitUid});
    final eye = renderer.camera!.eye;
    expect(eye.x, closeTo(2, 1e-3), reason: 'on the way, not in a straight line');
    expect(eye.z, inExclusiveRange(3, 7));
    await later(tester);
    await later(tester);
    await later(tester);
    await later(tester);
    at(renderer, 8, 1.65, 8);
    expect(renderer.camera!.turn, closeTo(0, 1e-3), reason: 'then looks where the stop looks');
  });

  testWidgets('a stop on another plan opens that plan in the tour, and one comes back to where it began', (tester) async {
    final (app, _) = await open(tester, routes: {
      'GET /v1/tours': tours([stop('a', record: rackUid), stop('b', plan: 'p2', mode: 'orbit'), stop('c', plan: 'p3')]),
      'GET /v1/plans/p2/scene3d': _json(_room), 'GET /v1/plans/p2/image': http.Response.bytes(_png, 200, headers: {'content-type': 'image/png'}),
      'GET /v1/plans/p3/scene3d': FakeArgus.problem(404, 'not_found'),
    });
    await settle(tester);
    await tester.tap(find.byKey(const Key('plan3d-tours')));
    await settle(tester);
    await tester.tap(find.byKey(const Key('plan3d-tour-t1')));
    await settle(tester);
    await tester.tap(find.byKey(const Key('plan3d-tour-next')));
    await later(tester);
    expect(app.server.requests.any((r) => r.url.path == '/v1/plans/p2/scene3d'), isTrue);
    expect(find.text('Round · 2 of 3'), findsOneWidget);
    // One plan that cannot be opened does not end the tour.
    await tester.tap(find.byKey(const Key('plan3d-tour-next')));
    await later(tester);
    expect(find.text('Round · 3 of 3'), findsOneWidget);
    await tester.tap(find.byKey(const Key('plan3d-tour-back')));
    await later(tester);
    expect(find.text('Round · 2 of 3'), findsOneWidget);
    expect(find.byKey(const Key('plan3d-surface')), findsOneWidget);
  });

  testWidgets('it goes on by itself, and stops at the end and while another page is over it', (tester) async {
    await open(tester, query: '?tour=t1&stop=1', routes: {
      'GET /v1/tours': tours([stop('a', mode: 'orbit'), stop('b', mode: 'orbit'), stop('c', mode: 'orbit')]),
    });
    await later(tester);
    await tester.tap(find.byKey(const Key('plan3d-tour-play')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 2900));
    expect(find.text('Round · 1 of 3'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(find.text('Round · 2 of 3'), findsOneWidget);
    final router = ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp))).read(routerProvider);
    unawaited(router.push('/settings'));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 10));
    router.pop();
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('Round · 2 of 3'), findsOneWidget, reason: 'it waited');
    await later(tester);
    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('Round · 3 of 3'), findsOneWidget);
    expect(tester.widget<IconButton>(find.byKey(const Key('plan3d-tour-play'))).onPressed, isNull, reason: 'at the end it no longer plays');
  });

  testWidgets('read aloud it goes on when the words are said; a voice that fails leaves the stop its time', (tester) async {
    final voice = _Voice();
    await open(tester, voice: voice, query: '?tour=t1&stop=1&play=1&aloud=1', routes: {
      'GET /v1/tours': tours([stop('a', mode: 'orbit'), stop('b', mode: 'orbit', text: 'Qui è il **quadro** della sala, con gli interruttori.'), stop('c', mode: 'orbit'), stop('d', mode: 'orbit')]),
    });
    await later(tester);
    expect(voice.said, [('en-GB', 'Stop a. Here is the rack of the servers.')]);
    await tester.pump(const Duration(seconds: 20));
    expect(find.text('Round · 1 of 4'), findsOneWidget, reason: 'still talking');
    voice.finish();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 1300));
    await tester.pump();
    expect(voice.said.last, ('it-IT', 'Stop b. Qui è il quadro della sala, con gli interruttori.'));
    voice.broken = true;
    await tester.tap(find.byKey(const Key('plan3d-tour-next')));
    await tester.pump();
    expect(voice.talking, isFalse);
    await tester.pump(const Duration(milliseconds: 3100));
    await tester.pump();
    expect(find.text('Round · 4 of 4'), findsOneWidget);
    voice.broken = false;
    await tester.tap(find.byKey(const Key('plan3d-tour-back')));
    await tester.pump();
    expect(voice.talking, isTrue);
    await tester.tap(find.byKey(const Key('plan3d-tour-leave')));
    await tester.pump();
    expect(voice.talking, isFalse, reason: 'left, it is quiet');
  });

  testWidgets('a tour that is not there is said', (tester) async {
    await open(tester, query: '?tour=nope', routes: {'GET /v1/tours': tours([stop('a')])});
    await later(tester);
    expect(find.byKey(const Key('plan3d-tour-missing')), findsOneWidget);
    await tester.tap(find.text('Close'));
    await tester.pump();
    expect(find.byKey(const Key('plan3d-tour-missing')), findsNothing);
  });

  testWidgets('a tour opened once is followed again without a network', (tester) async {
    final (app, _) = await open(tester, query: '?tour=t1', routes: {'GET /v1/tours': tours([stop('a', mode: 'orbit')])});
    await later(tester);
    final router = ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp))).read(routerProvider)..go('/');
    await settle(tester);
    app.server.offline = true;
    router.go('/plan/p1/3d?tour=t1');
    await later(tester);
    await later(tester);
    expect(find.text('Round · 1 of 1'), findsOneWidget);
  });

  group('the plans of a tour are kept on the phone', () {
    final sha = 'c' * 64, kept = find.byKey(const Key('plan3d-tour-kept'));
    String says(WidgetTester tester) => tester.widget<Tooltip>(kept).message!;
    http.Response picture() => http.Response.bytes(_png, 200, headers: {'content-type': 'image/png'});
    Map<String, http.Response> three({http.Response? third}) => {
          'GET /v1/tours': tours([stop('a', mode: 'orbit'), stop('b', plan: 'p2', mode: 'orbit'), stop('c', plan: 'p3', mode: 'orbit'), stop('d', plan: 'p2', mode: 'orbit')]),
          'GET /v1/plans/p2/scene3d': _json({..._room, 'extra': 'sha256:$sha'}), 'GET /v1/plans/p2/image': picture(),
          'GET /v1/geometry/blobs/$sha': http.Response.bytes([1, 2], 200),
          'GET /v1/plans/p3/scene3d': third ?? _json({..._room, 'extra': 'sha256:$sha'}), 'GET /v1/plans/p3/image': picture(),
        };
    int asked(Running app, String path) => app.server.requests.where((r) => r.url.path == path).length;

    testWidgets('when it begins, so that it goes on without a network', (tester) async {
      final (app, renderer) = await open(tester, query: '?tour=t1', routes: three());
      await later(tester);
      expect(says(tester), 'On this phone: it can be followed without a network');
      expect(asked(app, '/v1/geometry/blobs/$sha'), 1, reason: 'a model of two plans is read once');
      expect(asked(app, '/v1/plans/p2/ways/kept'), 1);
      app.server.offline = true;
      await tester.tap(find.byKey(const Key('plan3d-tour-next')));
      await later(tester);
      await later(tester);
      expect(find.text('Stop b'), findsOneWidget);
      expect(renderer.shapes, isNotNull);
      expect(find.byKey(const Key('plan3d-surface')), findsOneWidget);
      expect(says(tester), 'On this phone: it can be followed without a network');

      // The list of tours says it too.
      await tester.tap(find.byKey(const Key('plan3d-tour-leave')));
      await tester.pump();
      expect(kept, findsNothing);
      await tester.tap(find.byKey(const Key('plan3d-tours')));
      await later(tester);
      expect(find.textContaining('4 stops · on this phone'), findsOneWidget);
    });

    testWidgets('once, however many of its stops are visited', (tester) async {
      final (app, _) = await open(tester, query: '?tour=t1', routes: three());
      await later(tester);
      final before = asked(app, '/v1/plans/p3/scene3d');
      await tester.tap(find.byKey(const Key('plan3d-tour-next')));
      await later(tester);
      expect((before, asked(app, '/v1/plans/p3/scene3d')), (1, 1));
    });

    testWidgets('one that cannot be had is told, and the others are kept', (tester) async {
      final (app, _) = await open(tester, query: '?tour=t1', routes: three(third: http.Response('{"detail":"broken"}', 500)));
      await later(tester);
      expect(says(tester), '2 of its 3 plans are on this phone: the others need a network');
      expect(asked(app, '/v1/plans/p3/image'), 0);
    });

    testWidgets('cut off, it goes on at the next stop', (tester) async {
      final (app, _) = await open(tester, routes: three());
      await later(tester);
      await tester.tap(find.byKey(const Key('plan3d-tours')));
      await tester.pumpAndSettle();
      app.server.offline = true;
      await tester.tap(find.byKey(const Key('plan3d-tour-t1')));
      await later(tester);
      expect(says(tester), '1 of its 3 plans is on this phone: the others need a network');
      app.server.offline = false;
      await tester.tap(find.byKey(const Key('plan3d-tour-next')));
      await later(tester);
      await later(tester);
      expect(says(tester), 'On this phone: it can be followed without a network');
    });
  });

  group('moving a record', () {
    const rack = 'ee2e8ade-2fd2-5e2d-9b20-0a3f83c6da2c', put = 'PUT /v1/assets/$rack/indoors';

    /// The room with its first rack placed, and movable for this person; [x], [y] and [rotation] as saved.
    Map<String, Object?> room({double x = 200, double y = 150, double? rotation, List<double>? drawn}) {
      final m = (jsonDecode(jsonEncode(_room)) as Map).cast<String, Object?>();
      final e = (m['entities']! as List).cast<Map>().firstWhere((e) => e['id'] == 'asset:$rack');
      e['actions'] = ['open', 'move', 'turn'];
      e['placement'] = {'uid': 'pl-1', 'place_uid': 'room-1', 'level_uid': 'floor-1', 'x': x, 'y': y, 'rotation': rotation};
      e['pose'] = {'t': drawn ?? [x / 10, 0, y / 10], 'yaw': -(rotation ?? 0) * math.pi / 180};
      return m;
    }

    final surface = find.byKey(const Key('plan3d-surface'));
    Future<void> press(WidgetTester tester, String key) async {
      await tester.tap(find.byKey(Key(key)));
      await tester.pump();
    }

    Future<(Running, _Renderer)> take(WidgetTester tester, {Map<String, http.Response> routes = const {}, double? rotation}) async {
      final (app, renderer) = await open(tester, query: '?focus=$rack', scene: _json(room(rotation: rotation)), routes: routes);
      await tester.pump(const Duration(seconds: 1));
      await press(tester, 'plan3d-move');
      expect(find.byKey(const Key('plan3d-moving')), findsOneWidget);
      return (app, renderer);
    }

    /// Where a point of the floor is on the screen.
    Offset seen(WidgetTester tester, _Renderer r, double x, double z) {
      final box = tester.getRect(surface);
      return box.topLeft + r.camera!.project(Vector3(x, 0, z), box.size)!;
    }

    Map<String, Object?> saved(Running app) =>
        (jsonDecode(app.server.requests.lastWhere((r) => r.method == 'PUT').body) as Map).cast<String, Object?>();

    testWidgets('is offered only for what this person may move here', (tester) async {
      final (_, renderer) = await open(tester, query: '?focus=$rack');
      expect(find.byKey(const Key('plan3d-about')), findsOneWidget);
      expect(find.byKey(const Key('plan3d-move')), findsNothing, reason: 'the server does not say it may be moved');
      expect(renderer.selected, rack);
    });

    testWidgets("one placed on another plan is moved there, not here", (tester) async {
      final scene = room();
      (scene['entities']! as List).cast<Map>().firstWhere((e) => e['id'] == 'asset:$rack')['on_plan'] = 'Control room plan';
      await open(tester, query: '?focus=$rack', scene: _json(scene));
      expect(find.textContaining('Placed on the plan Control room plan'), findsOneWidget);
      expect(find.byKey(const Key('plan3d-move')), findsNothing);
    });

    testWidgets('a touch on the floor puts it there; saved, it stays, in its room and on its floor', (tester) async {
      final (app, renderer) = await take(tester, routes: {put: _json(<String, Object?>{})});
      expect(tester.widget<FilledButton>(find.byKey(const Key('plan3d-move-save'))).onPressed, isNull, reason: 'nothing to save yet');
      await tester.tapAt(seen(tester, renderer, 21, 15.5));
      await tester.pump();
      final at = renderer.carried[rack]!.transformed3(Vector3(20, 0, 15));
      expect((at.x - 21).abs() + (at.z - 15.5).abs(), lessThan(0.02));
      expect(find.textContaining('1.1 m from where it was'), findsOneWidget);
      expect(renderer.selected, rack, reason: 'what is touched meanwhile is not selected');

      app.server.routes['GET /v1/plans/p1/scene3d'] = _json(room(x: 210, y: 155));
      await press(tester, 'plan3d-move-save');
      await settle(tester);
      final body = saved(app);
      expect((body['plan_uid'], body['place_uid'], body['level_uid']), ('p1', 'room-1', 'floor-1'));
      expect(body['x'], closeTo(210, 0.2));
      expect(body['y'], closeTo(155, 0.2));
      expect(body.containsKey('rotation'), isFalse, reason: 'nobody said which way it faces, and it was not turned');
      expect(find.byKey(const Key('plan3d-moving')), findsNothing);
      expect(find.textContaining('was moved'), findsOneWidget);
      expect(renderer.loads, 1, reason: 'the view is not built again');
      expect(renderer.carried[rack]!.transformed3(Vector3(20, 0, 15)).x, closeTo(21, 0.02));
      expect(app.server.requests.where((r) => r.url.path.endsWith('/scene3d')).length, 2, reason: 'the copy on the phone has it too');

      // Taken up again it starts from where it now is, and left it goes back there.
      await press(tester, 'plan3d-move');
      expect(find.textContaining('Where it was'), findsOneWidget);
      await press(tester, 'plan3d-turn-quarter');
      await press(tester, 'plan3d-move-cancel');
      final back = renderer.carried[rack]!.transformed3(Vector3(20, 0, 14));
      expect((back.x - 21).abs() + (back.z - 14.5).abs(), lessThan(0.03));
    });

    testWidgets('a finger on it drags it along, elsewhere it turns the view', (tester) async {
      final (_, renderer) = await take(tester);
      final before = renderer.camera!;
      await tester.dragFrom(seen(tester, renderer, 20, 15) + const Offset(8, 0), const Offset(60, 0));
      await tester.pump();
      expect(renderer.camera!.turn, before.turn, reason: 'the view stays');
      final at = renderer.carried[rack]!.transformed3(Vector3(20, 0, 15)), to = seen(tester, renderer, at.x, at.z);
      expect(to.dx - seen(tester, renderer, 20, 15).dx, closeTo(60, 1.5), reason: 'as far as the finger, but for the perspective, whatever part of it was held');
      final carried = renderer.carried[rack]!.clone();
      await tester.dragFrom(tester.getRect(surface).topLeft + const Offset(30, 200), const Offset(60, 0));
      await tester.pump();
      expect(renderer.camera!.turn, isNot(before.turn));
      expect(renderer.carried[rack], carried);
    });

    testWidgets('it does not leave the plan', (tester) async {
      final (_, renderer) = await take(tester);
      await press(tester, 'plan3d-whole');
      await tester.pump(const Duration(seconds: 1));
      await tester.tapAt(seen(tester, renderer, -4, 15));
      await tester.pump();
      expect(renderer.carried[rack]!.transformed3(Vector3(20, 0, 15)).x, closeTo(0, 1e-6));
    });

    testWidgets('it is turned clockwise from the way it faced, and saved so', (tester) async {
      final (app, renderer) = await take(tester, routes: {put: _json(<String, Object?>{})}, rotation: 350);
      await press(tester, 'plan3d-turn-right');
      expect(find.textContaining('Facing 5°'), findsOneWidget);
      // Facing up is towards -z; clockwise seen from above turns it towards +x.
      await press(tester, 'plan3d-turn-quarter');
      await press(tester, 'plan3d-turn-left');
      expect(find.textContaining('Facing 80°'), findsOneWidget);
      app.server.routes['GET /v1/plans/p1/scene3d'] = _json(room(rotation: 80));
      await press(tester, 'plan3d-move-save');
      await settle(tester);
      expect(saved(app)['rotation'], 80);
      expect((saved(app)['x'], saved(app)['y']), (200, 150), reason: 'turned, not moved');
      final e = _doc.byRecord[rack]!, front = renderer.carried[rack]!.transformed3(Vector3(20 - math.sin(350 * math.pi / 180) * -1, 0, 15 - math.cos(350 * math.pi / 180)));
      expect(e.t.x, 20);
      expect((front.x - (20 + math.sin(80 * math.pi / 180))).abs() + (front.z - (15 - math.cos(80 * math.pi / 180))).abs(), lessThan(1e-3));
    });

    testWidgets('where the server stands it a little differently, that is what is drawn', (tester) async {
      final (app, renderer) = await take(tester, routes: {put: _json(<String, Object?>{})});
      await tester.tapAt(seen(tester, renderer, 21, 15.5));
      await tester.pump();
      app.server.routes['GET /v1/plans/p1/scene3d'] = _json(room(x: 210, y: 155, drawn: [21, 0, 15.9]));
      await press(tester, 'plan3d-move-save');
      await settle(tester);
      expect(renderer.carried[rack]!.transformed3(Vector3(20, 0, 15)).z, closeTo(15.9, 1e-6));
    });

    testWidgets('not saved, the reason is said and nothing is lost', (tester) async {
      final (app, renderer) = await take(tester, routes: {put: http.Response('{"detail":"Not permitted"}', 403)});
      await tester.tapAt(seen(tester, renderer, 21, 15.5));
      await tester.pump();
      await press(tester, 'plan3d-move-save');
      await settle(tester);
      expect(find.byKey(const Key('plan3d-move-problem')), findsOneWidget);
      expect(find.textContaining('1.1 m from where it was'), findsOneWidget);
      app.server.offline = true;
      await press(tester, 'plan3d-move-save');
      await settle(tester);
      expect(find.byKey(const Key('plan3d-move-problem')), findsOneWidget);
      app.server.offline = false;
      app.server.routes[put] = _json(<String, Object?>{});
      await press(tester, 'plan3d-move-save');
      await settle(tester);
      expect(find.byKey(const Key('plan3d-moving')), findsNothing);
    });

    testWidgets('going back leaves the move, not the plan', (tester) async {
      final (_, renderer) = await take(tester);
      await tester.tapAt(seen(tester, renderer, 21, 15.5));
      await tester.pump();
      expect(renderer.carried, isNotEmpty);
      await tester.binding.handlePopRoute();
      await settle(tester);
      expect(find.byKey(const Key('plan3d-moving')), findsNothing);
      expect(renderer.carried, isEmpty);
      expect(find.byKey(const Key('plan3d-about')), findsOneWidget);
    });

    testWidgets('covered by another page, it is drawn on return where it was put and where it was saved', (tester) async {
      final (app, renderer) = await take(tester, routes: {put: _json(<String, Object?>{})});
      final router = ProviderScope.containerOf(tester.element(find.byType(ArgusFieldApp))).read(routerProvider);
      Future<void> away() async {
        unawaited(router.push('/settings'));
        await settle(tester);
        router.pop();
        for (var k = 0; k < 10; k++) {
          await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
          await tester.pump(const Duration(milliseconds: 100));
        }
      }

      await tester.tapAt(seen(tester, renderer, 21, 15.5));
      await tester.pump();
      await away();
      expect(renderer.loads, 2);
      expect(renderer.carried[rack]!.transformed3(Vector3(20, 0, 15)).x, closeTo(21, 0.02), reason: 'still being moved');
      app.server.routes['GET /v1/plans/p1/scene3d'] = _json(room(x: 210, y: 155));
      await press(tester, 'plan3d-move-save');
      await settle(tester);
      await away();
      expect(renderer.loads, 3);
      expect(renderer.carried, isEmpty);
      expect(renderer.shapes!.document.byRecord[rack]!.t.x, closeTo(21, 0.02));
    });
  });
}
