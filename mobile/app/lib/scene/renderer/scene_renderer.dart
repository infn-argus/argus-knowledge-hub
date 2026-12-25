/// What the app asks of a 3D engine (docs/3d-architecture.md §11.1). The engine's own code is in one file, behind this.
library;

import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:vector_math/vector_math.dart' as vm show Matrix4;

import '../camera.dart';
import '../shapes.dart';
import 'flutter_scene_renderer.dart';

abstract class SceneRenderer {
  /// Gets the engine ready; throws where this device cannot run it.
  Future<void> start();

  /// Draws [shapes] in place of what was there, with the plan's drawing on the floor.
  Future<void> load(SceneShapes shapes, {ui.Image? floor});

  /// An uploaded model has arrived: it takes the place of the box of its size.
  Future<void> addModel(String sha256, Uint8List glb);

  /// Only these layers are drawn, and can be touched.
  void showLayers(Set<String> layers);

  /// What is selected stands out in [colour]; null: nothing is.
  void select(String? uid, int colour);

  /// Draws a record, with all it holds, moved from where the scene has it; null: back there.
  void carry(String uid, vm.Matrix4? by);

  /// The record at a point of the view, a room or a zone only when nothing else is there.
  String? pick(Offset at, Size view, OrbitCamera camera);

  void look(OrbitCamera camera);

  /// The picture. [failed] is told when the engine cannot draw after all.
  Widget view(BuildContext context, {required VoidCallback failed});

  /// Gives the graphics memory back while the view is not seen; [load] draws it again.
  void unload();

  void dispose();
}

/// Makes the engine; replaced in tests, where there is no graphics card.
final sceneRendererProvider = Provider<SceneRenderer Function()>((_) => FlutterSceneRenderer.new);
