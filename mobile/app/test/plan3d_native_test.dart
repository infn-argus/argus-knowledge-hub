import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:argus_field/app/app.dart';
import 'package:argus_field/app/router.dart';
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

  @override
  Future<void> start() async => cannot ? throw StateError('no graphics') : null;
  @override
  Future<void> load(SceneShapes shapes, {ui.Image? floor}) async {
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
  void dispose() => disposed = true;
}

final _room = (jsonDecode(File('../../docs/scene/fixtures/rack-room.scene.json').readAsStringSync()) as Map).cast<String, Object?>();
final _doc = SceneDocument(_room);
String _uidOf(String kind) => _doc.entities.firstWhere((e) => e.kind == kind).record!.uid;

void main() {
  Future<(Running, _Renderer)> open(WidgetTester tester, {bool on = true, String query = '', bool cannot = false, http.Response? scene}) async {
    final renderer = _Renderer(cannot: cannot);
    final app = await start(tester,
        stored: {...signedIn, if (on) 'argus.pref.native-3d': '1'},
        overrides: [
          sceneRendererProvider.overrideWithValue(() => renderer),
          embeddedPageProvider.overrideWithValue((context, ref, page) => Text('embedded $page')),
        ]);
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
