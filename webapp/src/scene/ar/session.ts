/**
 * An AR session in the browser (WebXR, on ARCore: Chrome on Android), drawing a scene over the camera with the web's
 * own three.js adapter. It says what the phone is aimed at and where on the floor; what that means is the page's.
 */
import * as THREE from "three";
import { buildScene, type Picked } from "../renderers/three/adapter";
import { PROXY } from "../renderers/three/batches";
import { marksOf } from "../renderers/three/marks";
import type { SceneDocument, Vec3 } from "../types";
import type { Alignment } from "./align";

const LAYERS = ["places", "racks", "beamline", "fixed", "devices", "zones", "paths", "walls"];
const THINGS = ["racks", "beamline", "fixed", "devices"];
/** A mark is the middle of what was aimed at over this long, and only if it stayed within so much. */
const HOLD_MS = 400, STILL_M = 0.04;
/** What is taken for the floor, once it is known: nothing this much above or below it. */
const FLOOR_M = 0.15;

export interface Aim {
  /** False while the phone does not know where it is. */
  tracking: boolean;
  /** Whether the ring is on a floor. */
  floor: boolean;
  /** What is drawn under the middle of the screen. */
  over: Picked | null;
}
export interface ArView {
  /** The point of the floor aimed at, once held still; null otherwise. */
  mark: () => Vec3 | null;
  /** The scene laid so, or not shown. */
  lay: (a: Alignment | null) => void;
  /** What stands out, and the points marked in the room; `bare`: nothing drawn, so that the drawing neither hides the
   *  real thing nor draws the eye while it is being marked. */
  show: (bare: boolean, used: string[], marked: Vec3[]) => void;
  walls: (on: boolean) => void;
  stop: () => void;
}

export async function arSupported(): Promise<boolean> {
  try { return !!(await navigator.xr?.isSessionSupported("immersive-ar")); } catch { return false; }
}

/** Starts the session; to be called from a click. `overlay` is shown over the camera. */
export async function startAr(doc: SceneDocument, overlay: HTMLElement,
                              on: { aim: (a: Aim) => void; jumped: () => void; ended: () => void }): Promise<ArView> {
  const session = await navigator.xr!.requestSession("immersive-ar", {
    requiredFeatures: ["hit-test", "dom-overlay"], domOverlay: { root: overlay },
  });
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  let hits: XRHitTestSource;
  try {
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local");
    await renderer.xr.setSession(session);
    hits = (await session.requestHitTestSource!({ space: await session.requestReferenceSpace("viewer") }))!;
  } catch (e) {
    renderer.dispose();
    await session.end().catch(() => undefined);
    throw e;
  }
  scene.add(new THREE.HemisphereLight("#ffffff", "#94a3b8", 2.4));

  const room = new THREE.Group();
  room.visible = false;
  scene.add(room);
  const built = buildScene(doc, room, LAYERS);
  for (const id of LAYERS) built.groups[id].visible = THINGS.includes(id);
  const marks = marksOf(room, built.byUid, doc.styles, built.sync);
  const things = built.pickable.filter((o) => !o.userData.area);
  const all = [...built.byUid.keys()];

  const ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.065, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: "#f59e0b", depthTest: false }));
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.008, 16).rotateX(-Math.PI / 2), ring.material);
  ring.add(dot);
  ring.renderOrder = dot.renderOrder = 10;
  ring.visible = false;
  scene.add(ring);
  const spots = new THREE.Group();
  const spotGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.01, 20), spotMat = new THREE.MeshBasicMaterial({ color: "#22c55e" });
  scene.add(spots);

  let floorY: number | null = null, held: { at: Vec3; time: number }[] = [], used: string[] = [];
  let laid = false, bare = false, last = "", over: Picked | null = null, count = 0, alive = true;
  const dress = () => marks.set({ uncertain: all, search_hit: used, hovered: over ? [over.uid] : [] });

  // The scene's own space, and the ray through the middle of the screen.
  const space = renderer.xr.getReferenceSpace()!;
  space.addEventListener("reset", () => { held = []; on.jumped(); });
  const ray = new THREE.Raycaster();
  ray.layers.enable(PROXY);
  ray.far = 25;

  const floorAt = (frame: XRFrame): Vec3 | null => {
    for (const r of frame.getHitTestResults(hits)) {
      const m = r.getPose(space)?.transform.matrix;
      // Level, so a floor (or a table: until the floor is known, the ring shows which).
      if (m && m[5] > 0.95 && (floorY === null || Math.abs(m[13] - floorY) < FLOOR_M)) return [m[12], floorY ?? m[13], m[14]];
    }
    // Known already, and not seen well here: where the ray meets it.
    const { origin: o, direction: d } = ray.ray;
    if (floorY === null || d.y > -0.15) return null;
    const k = (floorY - o.y) / d.y;
    return k > 0 && k < 10 ? [o.x + d.x * k, floorY, o.z + d.z * k] : null;
  };

  renderer.setAnimationLoop((time, frame) => {
    if (!frame) return;
    const pose = frame.getViewerPose(space);
    let at: Vec3 | null = null;
    if (pose && !pose.emulatedPosition) {
      const m = new THREE.Matrix4().fromArray(pose.transform.matrix);
      ray.ray.origin.setFromMatrixPosition(m);
      ray.ray.direction.set(0, 0, -1).transformDirection(m);
      at = floorAt(frame);
    }
    ring.visible = !!at;
    if (at) ring.position.set(...at);
    held = at ? [...held.filter((h) => time - h.time < HOLD_MS), { at, time }] : [];
    if (room.visible && pose && count++ % 6 === 0) {
      const visible = (o: THREE.Object3D | null): boolean => !o || (o.visible && visible(o.parent));
      const hit = ray.intersectObjects(things, false).find((h) => visible(h.object));
      const now = hit ? (hit.object.userData as Picked) : null;
      if (now?.uid !== over?.uid) { over = now; dress(); }
    }
    const aim: Aim = { tracking: !!pose && !pose.emulatedPosition, floor: !!at, over };
    const key = `${aim.tracking}|${aim.floor}|${over?.uid}`;
    if (key !== last) { last = key; on.aim(aim); }
    renderer.render(scene, camera);
  });

  session.addEventListener("end", () => {
    alive = false;
    renderer.setAnimationLoop(null);
    marks.dispose();
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      (m.material as THREE.Material | undefined)?.dispose?.();
      if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
    });
    spotGeo.dispose();
    spotMat.dispose();
    renderer.dispose();
    on.ended();
  }, { once: true });

  return {
    mark: () => {
      if (held.length < 5 || held[held.length - 1].time - held[0].time < HOLD_MS / 2) return null;
      const mid = [0, 1, 2].map((k) => held.reduce((s, h) => s + h.at[k], 0) / held.length) as Vec3;
      if (held.some((h) => Math.hypot(h.at[0] - mid[0], h.at[2] - mid[2]) > STILL_M)) return null;
      floorY ??= mid[1];
      return mid;
    },
    lay: (a) => {
      laid = !!a;
      room.visible = laid && !bare;
      if (!a) { over = null; return; }
      room.position.set(...a.t);
      room.rotation.y = a.yaw;
      room.updateMatrixWorld(true);
      built.sync();
      dress();
    },
    show: (b, u, marked) => {
      bare = b;
      room.visible = laid && !bare;
      if (bare) over = null;
      used = u;
      spots.clear();
      for (const p of marked) {
        const o = new THREE.Mesh(spotGeo, spotMat);
        o.position.set(...p);
        spots.add(o);
      }
      if (!marked.length) floorY = null;           // starting over: the first mark says the floor again
      dress();
    },
    walls: (shown) => { built.groups.walls.visible = shown; },
    stop: () => { if (alive) void session.end(); },
  };
}
