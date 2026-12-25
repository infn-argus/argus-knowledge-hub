/// The scene drawn by flutter_scene, the engine chosen in docs/3d-architecture.md §11.2. Its library is used only here.
library;

import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';
import 'package:flutter_scene/scene.dart';
import 'package:vector_math/vector_math.dart' as vm;

import '../camera.dart';
import '../shapes.dart';
import 'scene_renderer.dart';

/// What was drawn for one batch of parts.
class _Drawn {
  _Drawn(this.node, this.mesh, this.batch);
  final Node node;
  final InstancedMesh mesh;
  final ShapeBatch batch;
}

/// What was drawn for one record and all it holds, and what takes it from where the scene has it to where it is shown.
class _Carried {
  _Carried(this.uids, {required this.parts, required this.models, required this.lines});
  final Set<String> uids;
  final List<(InstancedMesh, int, ShapePlace)> parts;
  final List<(Node, ShapePlace)> models;
  final List<Node> lines;
  vm.Matrix4 by = vm.Matrix4.identity();
}

class FlutterSceneRenderer implements SceneRenderer {
  Scene? _scene;
  final _controller = SceneViewController();
  final _camera = PerspectiveCamera(fovRadiansY: fovY, fovNear: 0.1, fovFar: 1000);
  final _drawn = <_Drawn>[];
  final _byNode = <Node, _Drawn>{};
  final _models = <String, List<(Node, ShapePlace)>>{};
  final _modelOf = <Node, ShapePlace>{};
  final _layerOf = <Node, String>{};
  final _linesOf = <String, List<Node>>{};

  /// What is drawn away from where the scene has it.
  final _carried = <String, _Carried>{};
  Set<String>? _shown;
  Node? _outline;
  SceneShapes? _shapes;
  String? _selected;
  int _colour = 0xf59e0b;

  @override
  Future<void> start() => Scene.initializeStaticResources();

  @override
  Future<void> load(SceneShapes shapes, {ui.Image? floor}) async {
    final scene = Scene()
      ..antiAliasingMode = AntiAliasingMode.msaa
      ..toneMapping = ToneMappingMode.linear
      ..environmentIntensity = 0.55
      ..directionalLight = DirectionalLight(direction: vm.Vector3(-0.4, -1, -0.3), intensity: 1.4);
    _clear();
    final d = shapes.document;
    scene.add(await _floor(d.width, d.depth, d.floorY, floor));
    for (final b in shapes.batches) {
      final material = b.lit
          ? (PhysicallyBasedMaterial()
            ..metallicFactor = 0
            ..roughnessFactor = 0.85
            ..doubleSided = b.doubleSided
            ..alphaMode = b.seeThrough ? AlphaMode.blend : AlphaMode.opaque)
          : (UnlitMaterial()..doubleSided = b.doubleSided);
      final many = InstancedMesh(geometry: _geometry(b.mesh), material: material, cullInstances: b.places.length > 500);
      for (final p in b.places) {
        many.addInstance(p.at, color: _linear(p.rgb, p.opacity));
      }
      final node = Node()..addComponent(InstancedMeshComponent(many));
      node.raycastable = b.picks;
      final drawn = _Drawn(node, many, b);
      _drawn.add(drawn);
      _byNode[node] = drawn;
      _layerOf[node] = b.layer;
      scene.add(node);
    }
    for (final l in shapes.lines) {
      final node = _lines(Float32List.fromList(l.points), l.rgb, 0.02);
      _layerOf[node] = l.layer;
      if (l.entity case final e?) (_linesOf[e] ??= []).add(node);
      scene.add(node);
    }
    for (final m in shapes.models) {
      final boxes = <(Node, ShapePlace)>[];
      for (final p in m.places) {
        final node = Node(localTransform: p.at)
          ..add(Node(localTransform: m.box, mesh: Mesh(_geometry(unitBox), PhysicallyBasedMaterial()
            ..metallicFactor = 0
            ..alphaMode = AlphaMode.blend
            ..baseColorFactor = _linear(p.rgb, 0.35))));
        _modelOf[node] = p;
        _layerOf[node] = p.layer;
        boxes.add((node, p));
        scene.add(node);
      }
      _models[m.sha256] = boxes;
    }
    _shapes = shapes;
    _scene = scene;
    if (_shown != null) showLayers(_shown!);
    select(_selected, _colour);
  }

  Future<Node> _floor(double w, double d, double y, ui.Image? drawing) async {
    // Just under what lies on it.
    final at = y - 0.03;
    final material = drawing == null
        ? (UnlitMaterial()..baseColorFactor = vm.Vector4(1, 1, 1, 1))
        : UnlitMaterial(colorTexture: await Texture2D.fromImage(drawing, sampling: const TextureSampling(mipmaps: true)));
    final geometry = MeshGeometry.fromArrays(
        positions: Float32List.fromList([0, at, 0, 0, at, d, w, at, d, w, at, 0]),
        normals: Float32List.fromList([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
        texCoords: Float32List.fromList([0, 0, 0, 1, 1, 1, 1, 0]),
        indices: const [0, 1, 2, 0, 2, 3]);
    return Node(name: 'floor', mesh: Mesh(geometry, material))..raycastable = false;
  }

  MeshGeometry _geometry(ShapeMesh m) =>
      MeshGeometry.fromArrays(positions: m.positions, normals: m.normals, indices: m.indices, retainCpuData: true);

  Node _lines(Float32List points, int rgb, double width) =>
      Node(mesh: Mesh(LineSegmentsGeometry(LineSegmentData(positions: points), width: width), UnlitMaterial()..baseColorFactor = _linear(rgb, 1)))
        ..raycastable = false;

  @override
  Future<void> addModel(String sha256, Uint8List glb) async {
    final places = _models[sha256], scene = _scene;
    if (places == null || places.isEmpty) return;
    final first = await Node.fromGlbBytes(glb);
    if (!identical(scene, _scene)) return; // another plan meanwhile
    for (final (k, (node, _)) in places.indexed) {
      node
        ..removeAll()
        ..add(k == 0 ? first : first.clone());
    }
    _redraw();
  }

  @override
  void showLayers(Set<String> layers) {
    _shown = layers;
    _layerOf.forEach((node, layer) => node.visible = layers.contains(layer));
    _redraw();
  }

  @override
  void select(String? uid, int colour) {
    final before = _selected;
    _selected = uid;
    _colour = colour;
    for (final d in _drawn) {
      for (final (k, p) in d.batch.places.indexed) {
        if (p.uid == null || (p.uid != uid && p.uid != before)) continue;
        d.mesh.setInstanceColor(k, p.uid == uid ? _tinted(p, colour) : _linear(p.rgb, p.opacity));
      }
    }
    final old = _outline;
    if (old != null) _scene?.remove(old);
    _outline = null;
    final box = uid == null ? null : _shapes?.boxOf(uid);
    if (box != null) {
      _outline = _lines(_edgesOf(box), colour, math.max(0.02, box.size.length * 0.004));
      for (final c in _carried.values) {
        if (c.uids.contains(uid)) _outline!.localTransform = c.by;
      }
      _scene?.add(_outline!);
    }
    _redraw();
  }

  @override
  void carry(String uid, vm.Matrix4? by) {
    final shapes = _shapes;
    if (shapes == null) return;
    // Which parts are its own is looked up once: a finger dragging it asks for this at every frame.
    final c = _carried[uid] ??= () {
      final held = shapes.document.heldBy(uid);
      return _Carried(held.uids,
          parts: [for (final d in _drawn) for (final (k, p) in d.batch.places.indexed) if (held.ids.contains(p.entity)) (d.mesh, k, p)],
          models: [for (final MapEntry(key: node, value: p) in _modelOf.entries) if (held.ids.contains(p.entity)) (node, p)],
          lines: [for (final id in held.ids) ...?_linesOf[id]]);
    }();
    final to = c.by = by ?? vm.Matrix4.identity();
    if (by == null) _carried.remove(uid);
    for (final (mesh, k, p) in c.parts) {
      mesh.setInstanceTransform(k, to.multiplied(p.at));
    }
    for (final (node, p) in c.models) {
      node.localTransform = to.multiplied(p.at);
    }
    for (final node in c.lines) {
      node.localTransform = to;
    }
    if (c.uids.contains(_selected)) _outline?.localTransform = to;
    _redraw();
  }

  /// The part in the selection's colour, with enough of its own to be known by; a room only a little less see-through.
  vm.Vector4 _tinted(ShapePlace p, int colour) {
    final a = _linear(p.rgb, p.opacity), b = _linear(colour, p.opacity), k = p.area ? 1.0 : 0.8;
    return vm.Vector4(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k,
        p.area ? math.max(p.opacity, 0.2) : p.opacity);
  }

  static Float32List _edgesOf(ShapeBox box) {
    const pairs = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
    const out = 0.04;
    return Float32List.fromList([
      for (final c in pairs) ...[
        c & 1 == 0 ? box.min.x - out : box.max.x + out,
        c & 2 == 0 ? box.min.y - out : box.max.y + out,
        c & 4 == 0 ? box.min.z - out : box.max.z + out,
      ],
    ]);
  }

  @override
  String? pick(Offset at, Size view, OrbitCamera camera) {
    final scene = _scene;
    if (scene == null) return null;
    final ray = vm.Ray.originDirection(camera.eye, camera.ray(at, view));
    String? hit({required bool areas}) {
      final h = scene.raycast(ray, where: (n) {
        for (Node? x = n; x != null; x = x.parent) {
          final layer = _layerOf[x];
          if (layer == null) continue;
          if (_shown != null && !_shown!.contains(layer)) return false;
          return (_byNode[x]?.batch.area ?? _modelOf[x]?.area ?? false) == areas;
        }
        return false;
      });
      for (Node? x = h?.node; x != null; x = x.parent) {
        final d = _byNode[x];
        if (d != null) return d.batch.places[h!.instanceIndex ?? 0].uid;
        if (_modelOf[x] case final p?) return p.uid;
      }
      return null;
    }

    return hit(areas: false) ?? hit(areas: true);
  }

  @override
  void look(OrbitCamera camera) {
    _camera
      ..position = camera.eye
      ..target = camera.target
      ..fovNear = camera.near
      ..fovFar = camera.far;
    _redraw();
  }

  void _redraw() => _controller.requestFrame(settleFrames: 2);

  @override
  Widget view(BuildContext context, {required VoidCallback failed}) {
    final full = MediaQuery.devicePixelRatioOf(context);
    return SceneView(_scene!,
        camera: _camera,
        controller: _controller,
        // Nothing is drawn while nothing changes.
        renderMode: SceneRenderMode.onDemand,
        // Half the screen's resolution: many see-through rooms at full resolution are slow (docs/3d-engine-benchmark.md).
        pixelRatio: math.min(full, math.max(1.5, full * 0.5)),
        warmUp: true,
        errorBuilder: (context, error, _) {
          WidgetsBinding.instance.addPostFrameCallback((_) => failed());
          return const SizedBox.shrink();
        });
  }

  void _clear() {
    // The scene is the app's to dispose: without it, its pictures stay in graphics memory until some later collection.
    _scene
      ?..removeAll()
      ..dispose();
    _scene = null;
    _shapes = null;
    _outline = null;
    _drawn.clear();
    _byNode.clear();
    _models.clear();
    _modelOf.clear();
    _layerOf.clear();
    _linesOf.clear();
    _carried.clear();
  }

  @override
  void unload() => _clear();

  @override
  void dispose() => _clear();
}

/// A colour as the engine computes with it.
vm.Vector4 _linear(int rgb, double opacity) {
  double of(int c) {
    final v = c / 255;
    return v <= 0.04045 ? v / 12.92 : math.pow((v + 0.055) / 1.055, 2.4).toDouble();
  }

  return vm.Vector4(of(rgb >> 16 & 255), of(rgb >> 8 & 255), of(rgb & 255), opacity);
}
