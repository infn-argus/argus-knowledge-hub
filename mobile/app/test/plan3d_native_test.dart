import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:argus_field/app/app.dart';
import 'package:argus_field/app/providers.dart';
import 'package:argus_field/app/router.dart';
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

  @override
  Future<void> start() async => cannot ? throw StateError('no graphics') : null;
  @override
  Future<void> load(SceneShapes shapes, {ui.Image? floor}) async {
    loads++;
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

final _room = (jsonDecode(File('../../docs/scene/fixtures/rack-room.scene.json').readAsStringSync()) as Map).cast<String, Object?>();
final _doc = SceneDocument(_room);
String _uidOf(String kind) => _doc.entities.firstWhere((e) => e.kind == kind).record!.uid;

void main() {
  Future<(Running, _Renderer)> open(WidgetTester tester, {bool on = true, String query = '', bool cannot = false, http.Response? scene, Map<String, http.Response> routes = const {}}) async {
    final renderer = _Renderer(cannot: cannot);
    final app = await start(tester,
        stored: {...signedIn, if (on) 'argus.pref.native-3d': '1'},
        overrides: [
          sceneRendererProvider.overrideWithValue(() => renderer),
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
    expect(renderer.camera!.turn, closeTo(0, 1e-6));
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
}
