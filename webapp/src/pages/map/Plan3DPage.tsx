import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { indoorApi, type PlanLayerId, type PlanSceneView } from "../../api/client";
import { buildScene, relationsOf, type Picked } from "../../scene/renderers/three/adapter";
import { PROXY } from "../../scene/renderers/three/batches";
import type { SceneDocument, SceneStyle } from "../../scene/types";
import { usePlanImage } from "../../components/PlanView";
import { BEAM_Y, RACK, anchors, arc, bodyOf, deskParts, drawnRelations, elementParts, floorOf, floorSlabs, pipeSegments, planPointOf, relationColour, turnOf, turned, unitBox, type Part } from "../../lib/scene3d";
import { beamAxis, onBeam } from "../../lib/beamSymbols";
import { LAYER_COLOUR } from "./PlanLayersPage";
import { useRights } from "../../lib/permissions";
import { isEmbedded } from "../../api/session";

type Shown = "places" | "beamline" | "racks" | "fixed" | "devices" | "zones" | "paths" | "walls";
const SHOWN: { id: Shown; label: string }[] = [
  { id: "places", label: "Rooms" }, { id: "racks", label: "Racks and units" }, { id: "beamline", label: "Beamline" },
  { id: "fixed", label: "Fixed plant" }, { id: "devices", label: "Other devices" }, { id: "zones", label: "Zones" },
  { id: "paths", label: "Cables and pipes" }, { id: "walls", label: "Walls and doors" },
];
/** Walls cut low, to see into the rooms from the side. */
const LOW_WALLS = 0.35;
const UNIT_COLOURS = ["#334155", "#1d4ed8", "#047857", "#7c3aed", "#b45309", "#be123c", "#0e7490"];
const colourOfType = (t: string) => {
  let h = 0;
  for (const c of t) h = (h * 17 + c.charCodeAt(0)) >>> 0;
  return UNIT_COLOURS[h % UNIT_COLOURS.length];
};

/** Which drawing the page uses (docs/3d-architecture.md roadmap P2): `scene3d` draws the server's compiled scene
 *  (`/scene3d`) through the three.js adapter; `legacy`, the drawing before it, builds the geometry here from `/scene`
 *  and is kept for one release as a way back. `?engine=` picks one for a visit; the page's switch is remembered in
 *  this browser. */
type Engine = "legacy" | "scene3d";
const PREVIOUS_KEY = "argus.plan3d.previous";
export function engineOf(param: string | null): Engine {
  if (param === "legacy" || param === "scene3d") return param;
  try { return localStorage.getItem(PREVIOUS_KEY) ? "legacy" : "scene3d"; } catch { return "scene3d"; }
}

/** How what is selected stands out when the scene does not say (the previous drawing). */
const SELECTED: SceneStyle = { colour: "#f59e0b", emissive: 0.55, outline: true, pin: true, pin_colour: "#ea580c" };

type P3v = [number, number, number];
/** What the page needs besides the drawing, from either source. */
interface Model {
  uid: string; name: string;
  /** Where the scale comes from when the plan is not placed on the map; null when it is. */
  scaleFrom: string | null;
  mpp: number; widthPx: number; heightPx: number;
  relations: { from: string; to: string; type: string; colour: string }[];
  anchors: Map<string, P3v>;
  names: Map<string, string>;
  /** A record standing on this plan: where it is (plan px), the way it faces, the plan it is placed on instead (if
   *  any), whether this viewer may move it, and its room and floor when the source says them. */
  placeOf: (uid: string) => { x: number; y: number; rotation: number; onPlan: string | null; may: boolean;
                              place?: { place_uid: string | null; level_uid: string | null } } | null;
}

function modelOfView(v: PlanSceneView, canModify: boolean): Model {
  const items = new Map(v.items.map((i) => [i.uid, i]));
  return {
    uid: v.uid, name: v.name, scaleFrom: v.scale_known ? null : v.scale_from ?? "assumed",
    mpp: v.metres_per_px, widthPx: v.width_px, heightPx: v.height_px,
    relations: v.relations.map((r) => ({ ...r, colour: relationColour(r.type) })),
    anchors: anchors(v),
    names: new Map<string, string>([...v.items, ...v.units, ...v.outlines, ...v.routes, ...(v.drawn_rooms ?? [])]
      .flatMap((x) => (x.uid ? [[x.uid, x.key || x.name] as [string, string]] : []))),
    placeOf: (uid) => {
      const i = items.get(uid);
      return i ? { x: i.x, y: i.y, rotation: i.rotation ?? 0, onPlan: i.on_plan ?? null, may: canModify } : null;
    },
  };
}

function modelOfScene(doc: SceneDocument): Model {
  const mpp = doc.frame.scale.metres_per_px;
  const rel = relationsOf(doc);
  const names = new Map<string, string>();
  for (const r of [...doc.entities.map((e) => e.record), ...Object.values(doc.records ?? {})]) {
    if (r) names.set(r.uid, r.key || r.name || r.uid);
  }
  const top = new Map(doc.entities.filter((e) => e.record && e.role === "equipment" && !doc.entities.some((p) => p.id === e.parent))
    .map((e) => [e.record!.uid, e]));
  return {
    uid: doc.scene.plan_uid ?? doc.scene.id.replace(/^plan:/, ""), name: doc.scene.name ?? "",
    scaleFrom: doc.frame.scale.from === "map" ? null : doc.frame.scale.from,
    mpp, widthPx: doc.frame.extent.w / mpp, heightPx: doc.frame.extent.d / mpp,
    relations: rel.items, anchors: rel.anchors, names,
    placeOf: (uid) => {
      const e = top.get(uid);
      if (!e) return null;
      const pl = e.placement;
      return { x: pl?.x ?? e.pose.t[0] / mpp, y: pl?.y ?? e.pose.t[2] / mpp,
               rotation: pl?.rotation ?? Math.round((-(e.pose.yaw ?? 0) * 180) / Math.PI),
               onPlan: e.on_plan ?? null, may: (e.actions ?? []).includes("move"),
               place: pl ? { place_uid: pl.place_uid, level_uid: pl.level_uid } : undefined };
    },
  };
}

/** A simplified 3D view of a floor plan: the drawing on the floor, rooms as glass walls, racks with their units at
 *  their height, beamline, plant and devices; on request, the relations between them as arcs — all of them, some
 *  types, or only those of the record selected. Drag to turn, scroll to zoom where you point, right-drag to move,
 *  double-click to go to something. */
export default function Plan3DPage() {
  const { uid = "" } = useParams();
  const navigate = useNavigate();
  // ?focus=<uid> (from a record's "See it in 3D"): that record selected — itself, else the rack or room it is in.
  const [params] = useSearchParams();
  const rights = useRights();
  const focus = params.get("focus"), focusIn = params.get("in");
  const [engine, setEngine] = useState<Engine>(() => engineOf(params.get("engine")));
  const legacyQ = useQuery({ queryKey: ["plan-scene", uid], queryFn: () => indoorApi.scene(uid), enabled: !!uid && engine === "legacy" });
  const sceneQ = useQuery({ queryKey: ["plan-scene3d", uid], queryFn: () => indoorApi.scene3d(uid), enabled: !!uid && engine === "scene3d" });
  const q = engine === "scene3d" ? sceneQ : legacyQ;
  const image = usePlanImage(uid);
  const [on, setOn] = useState<Set<Shown>>(new Set(["places", "racks", "beamline", "fixed", "devices", "walls"]));
  const [lowWalls, setLowWalls] = useState(false);
  const [relationsOn, setRelationsOn] = useState(false);
  const [types, setTypes] = useState<Set<string> | null>(null);
  const [onlySelected, setOnlySelected] = useState(true);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [hover, setHover] = useState<{ text: string; x: number; y: number } | null>(null);
  // Moving the record selected: where it would go (a point of the plan) and the way it would face, shown at once,
  // saved as its new placement.
  const [moving, setMoving] = useState<{ uid: string; x: number; y: number; rotation: number } | null>(null);
  const movingRef = useRef(moving);
  movingRef.current = moving;
  const embedded = isEmbedded();   // inside ARGUS Field
  const queryClient = useQueryClient();
  const host = useRef<HTMLDivElement>(null);
  const world = useRef<{ groups: Record<string, THREE.Group>; relations: THREE.Group; select: THREE.BoxHelper;
                         scene: THREE.Scene; byUid: Map<string, THREE.Object3D>; reset: () => void;
                         groupOf: Map<string, THREE.Group>; fly: (o: THREE.Object3D) => void;
                         mark: THREE.Group; glow: THREE.Mesh; tinted: Map<THREE.Mesh, THREE.Material>;
                         rest: Map<string, { at: THREE.Vector3; yaw: number }>; sync: () => void } | null>(null);
  // Where the view was when the scene is built again (fetched anew, its drawing loaded): it stays there.
  const seen = useRef<{ uid: string; target: THREE.Vector3; position: THREE.Vector3 } | null>(null);

  const v = engine === "legacy" ? legacyQ.data : undefined;
  const doc = engine === "scene3d" ? sceneQ.data : undefined;
  const model = useMemo(() => (doc ? modelOfScene(doc) : v ? modelOfView(v, rights.can_modify) : null),
                        [doc, v, rights.can_modify]);
  const selected = doc?.styles?.selected ?? SELECTED;
  // Where records were saved since the scene was fetched: what is fetched later says it itself.
  const placed = useRef(new Map<string, { x: number; y: number; rotation: number; at: number }>());
  const saved = (id: string) => {
    const p = placed.current.get(id);
    return p && p.at >= q.dataUpdatedAt ? { x: p.x, y: p.y, rotation: p.rotation } : undefined;
  };
  const placeOf = (id: string) => {
    const p = model?.placeOf(id);
    return p ? { ...p, ...saved(id) } : null;
  };
  const hasWalls = !!doc?.layers.some((l) => l.id === "walls");   // read from the plan's own drawing
  const allTypes = useMemo(() => [...new Set((model?.relations ?? []).map((r) => r.type))].sort(), [model]);
  const chosen = types ?? new Set(allTypes);

  // The scene: built once per plan.
  useEffect(() => {
    const el = host.current;
    if (!el || !model) return;
    const W = el.clientWidth, H = el.clientHeight;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W, H);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#eef2f7");
    const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 5000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.zoomToCursor = true;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;   // never below the floor: the plan would show mirrored from beneath                  // a scroll goes towards what is pointed at, a rack in a corner too
    scene.add(new THREE.HemisphereLight("#ffffff", "#94a3b8", 1.6));
    const sun = new THREE.DirectionalLight("#ffffff", 1.4);
    sun.position.set(30, 60, 20);
    scene.add(sun);

    // The drawing lies on the floor its walls stand on (an upper one: just above its slab).
    const base = doc?.entities.find((e) => e.kind === "wall")?.pose.t[1] ?? 0;
    const floorY = base ? base + 0.01 : 0;
    const fw = model.widthPx * model.mpp, fd = model.heightPx * model.mpp;
    // The whole floor in view, from the south and above, whatever the shape of the window: the distance at which
    // its width fits the horizontal field and its depth the vertical one, with a margin.
    const reset = () => {
      const half = THREE.MathUtils.degToRad(camera.fov / 2);
      const across = (fw / 2) / (Math.tan(half) * camera.aspect);
      const deep = (fd / 2) / Math.tan(half);
      const dist = 1.18 * Math.max(across, deep * 0.75);
      controls.target.set(fw / 2, floorY, fd / 2);
      camera.position.set(fw / 2, floorY + dist * 0.82, fd / 2 + dist * 0.57);   // about 55° above the floor
      controls.update();
    };
    reset();
    const kept = seen.current?.uid === model.uid ? seen.current : null;
    if (kept) {
      controls.target.copy(kept.target);
      camera.position.copy(kept.position);
      controls.update();
    }

    // The drawing on the floor.
    const floorMat = new THREE.MeshBasicMaterial({ color: "#ffffff", side: THREE.DoubleSide });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(fw, fd), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(fw / 2, floorY, fd / 2);
    scene.add(floor);
    if (image.data) {
      new THREE.TextureLoader().load(image.data, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        floorMat.map = tex;
        floorMat.needsUpdate = true;
      });
    }

    let groups: Record<string, THREE.Group> = {};
    let byUid = new Map<string, THREE.Object3D>();
    let groupOf = new Map<string, THREE.Group>();   // what stands on this plan itself: what can be moved here
    // What the pointer can pick: every tagged mesh, a desk's parts too (the desk is selected as a whole).
    let pickable: THREE.Object3D[] = [];
    let sync = () => {};
    if (doc) {
      // The server's scene, drawn by the adapter: every size, colour and position as the scene says.
      ({ groups, byUid, movable: groupOf, pickable, sync } = buildScene(doc, scene, SHOWN.map((x) => x.id)));
    } else if (v) {
      for (const s of SHOWN) {
        groups[s.id] = new THREE.Group();
        scene.add(groups[s.id]);
      }
      const tag = (o: THREE.Object3D, p: Picked, selectAs?: THREE.Object3D) => {
        o.userData = p;
        pickable.push(o);
        if (selectAs) { if (!byUid.has(p.uid)) { byUid.set(p.uid, selectAs); selectAs.userData = p; } }
        else byUid.set(p.uid, o);
      };
      drawLegacy(v, groups, tag, groupOf);
    }
    // Where each record that can be moved stands, to put it back when a move is dropped.
    const rest = new Map([...groupOf].map(([id, g]) => [id, { at: g.position.clone(), yaw: g.rotation.y }]));
    for (const id of placed.current.keys()) {
      const p = saved(id), r = rest.get(id), g = groupOf.get(id);
      if (p && r && g) {
        r.at.set(p.x * model.mpp, r.at.y, p.y * model.mpp);
        r.yaw = turnOf(p.rotation);
        g.position.copy(r.at);
        g.rotation.y = r.yaw;
      }
    }

    const relations = new THREE.Group();
    scene.add(relations);
    const select = new THREE.BoxHelper(new THREE.Object3D(), selected.colour);
    select.visible = false;
    scene.add(select);
    // What is selected stands out: tinted, in a glowing box, under a pin that bobs above it, seen from afar.
    const glow = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: selected.colour, transparent: true, opacity: 0.18, depthWrite: false }));
    glow.visible = false;
    scene.add(glow);
    const mark = new THREE.Group();
    const pinMat = new THREE.MeshBasicMaterial({ color: selected.pin_colour ?? selected.colour });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.55, 20), pinMat);
    cone.rotation.x = Math.PI;                 // pointing down at it
    cone.position.y = 0.28;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 12), pinMat);
    head.position.y = 0.62;
    mark.add(cone, head);
    mark.visible = false;
    scene.add(mark);
    // Going to something: it becomes the centre the view turns around, seen from the same side, close enough to
    // fill the view.
    let glide: { t0: number; from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3] } | null = null;
    const fly = (o: THREE.Object3D) => {
      // Where things are, before the first frame has worked it out: a rack is a part of its group, whose
      // position is not in the part's own matrix until the scene's are brought up to date.
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(o);
      const centre = box.getCenter(new THREE.Vector3());
      const away = camera.position.clone().sub(controls.target).normalize()
        .multiplyScalar(Math.max(8, box.getSize(new THREE.Vector3()).length() * 2.2));
      glide = { t0: performance.now(), from: [controls.target.clone(), camera.position.clone()],
                to: [centre, centre.clone().add(away)] };
    };
    world.current = { groups, relations, select, scene, byUid, reset, groupOf, fly, mark, glow, tinted: new Map(), rest, sync };
    const focused = focus ? byUid.get(focus) ?? (focusIn ? byUid.get(focusIn) : undefined) : undefined;
    if (focused && !kept) {
      setPicked(focused.userData as Picked);
      fly(focused);   // opened to show it: go to it
    }

    // Picking: a click (not a drag) selects; hovering names what is under the pointer.
    const ray = new THREE.Raycaster();
    ray.layers.enable(PROXY);   // parts drawn in a batch are picked one by one
    const pointer = new THREE.Vector2();
    const hit = (ev: MouseEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(pointer, camera);
      const visible = (o: THREE.Object3D): boolean => o.visible && (!o.parent || visible(o.parent));
      const hits = ray.intersectObjects(pickable, false).filter((x) => visible(x.object) && x.object.userData.uid);
      return hits.find((x) => !x.object.userData.area) ?? hits[0];
    };
    let down: [number, number] | null = null;
    const onDown = (e: PointerEvent) => { down = [e.clientX, e.clientY]; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const m = movingRef.current;
      if (m) {
        // Moving: a click on the floor (the record's own floor) is where it goes.
        const g = groupOf.get(m.uid);
        const r = renderer.domElement.getBoundingClientRect();
        pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        ray.setFromCamera(pointer, camera);
        const at = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -(g?.position.y ?? 0)), new THREE.Vector3());
        if (at) setMoving({ ...m, ...planPointOf({ metres_per_px: model.mpp, width_px: model.widthPx, height_px: model.heightPx }, at.x, at.z) });
        return;
      }
      const h = hit(e);
      setPicked(h ? (h.object.userData as Picked) : null);
    };
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const h = hit(e);
        const r = el.getBoundingClientRect();
        setHover(h ? { text: `${h.object.userData.key || h.object.userData.name} · ${h.object.userData.type}`,
                       x: e.clientX - r.left, y: e.clientY - r.top } : null);
      });
    };
    // A double click goes to what is under the pointer — a rack in a corner of a large hall, then turned around.
    const onDouble = (e: MouseEvent) => {
      if (movingRef.current) return;
      const h = hit(e);
      if (h) fly(h.object);
    };
    renderer.domElement.addEventListener("dblclick", onDouble);
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointermove", onMove);
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    ro.observe(el);
    let alive = true;
    const loop = () => {
      if (!alive) return;
      if (glide) {
        const k = Math.min(1, (performance.now() - glide.t0) / 700), eased = k * k * (3 - 2 * k);
        controls.target.lerpVectors(glide.from[0], glide.to[0], eased);
        camera.position.lerpVectors(glide.from[1], glide.to[1], eased);
        if (k === 1) glide = null;
      }
      if (glow.visible) (glow.material as THREE.MeshBasicMaterial).opacity = 0.14 + 0.1 * Math.sin(performance.now() / 260);
      if (mark.visible) mark.children.forEach((c, k) => { c.position.y = (k ? 0.62 : 0.28) + 0.12 * Math.sin(performance.now() / 300); });
      controls.update();
      renderer.render(scene, camera);
      requestAnimationFrame(loop);
    };
    loop();
    return () => {
      alive = false;
      seen.current = { uid: model.uid, target: (glide?.to[0] ?? controls.target).clone(), position: (glide?.to[1] ?? camera.position).clone() };
      ro.disconnect();
      cancelAnimationFrame(frame);
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
      });
      floorMat.map?.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      world.current = null;
    };
  }, [model, image.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Layers on and off.
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    for (const s of SHOWN) w.groups[s.id].visible = on.has(s.id);
    // Cut about the floor each stands on, not about the ground.
    for (const g of w.groups.walls.children) g.scale.y = lowWalls ? LOW_WALLS : 1;
  }, [on, lowWalls, model, image.data]);

  // The selection and the relations drawn.
  useEffect(() => {
    const w = world.current;
    if (!w || !model) return;
    const o = picked ? w.byUid.get(picked.uid) : undefined;
    w.scene.updateMatrixWorld(true); // the selection is measured where things stand, also before the first frame
    w.select.visible = !!o && selected.outline !== false;
    if (o) w.select.setFromObject(o);
    // Its own colours back on what was selected before; this one tinted.
    for (const [mesh, mat] of w.tinted) {
      (mesh.material as THREE.Material).dispose();
      mesh.material = mat;
    }
    w.tinted.clear();
    w.glow.visible = w.mark.visible = false;
    if (o) {
      const area = !!picked?.area;
      if (!area) {
        o.traverse((x) => {
          const mesh = x as THREE.Mesh;
          if (!mesh.isMesh || !(mesh.material instanceof THREE.MeshLambertMaterial)) return;
          const lit = mesh.material.clone();
          lit.emissive = new THREE.Color(selected.colour);
          lit.emissiveIntensity = selected.emissive ?? 0.55;
          w.tinted.set(mesh, mesh.material);
          mesh.material = lit;
        });
      }
      if (area) {
        // A room or a zone: its floor (or glass) in the selection's colour, what stands in it still seen.
        o.traverse((x) => {
          const mesh = x as THREE.Mesh;
          if (!mesh.isMesh || !(mesh.material instanceof THREE.MeshLambertMaterial)) return;
          const lit = mesh.material.clone();
          lit.color = new THREE.Color(selected.colour);
          lit.emissive = new THREE.Color(selected.colour);
          lit.emissiveIntensity = selected.emissive ?? 0.55;
          lit.opacity = mesh.userData.part === "floor" ? 0.6 : 0.25;
          w.tinted.set(mesh, mesh.material);
          mesh.material = lit;
        });
      }
      const box = new THREE.Box3().setFromObject(o);
      const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
      if (!area) {
        w.glow.scale.set(size.x + 0.2, size.y + 0.2, size.z + 0.2);
        w.glow.position.copy(centre);
        w.glow.visible = true;
      }
      const big = Math.max(1, Math.min(4, Math.max(size.x, size.z) / 1.5));
      w.mark.scale.setScalar(big);
      w.mark.position.set(centre.x, (area ? box.min.y + 3 : box.max.y) + 0.35 * big, centre.z);
      w.mark.visible = selected.pin !== false;
    }
    w.sync();
    for (const o of w.relations.children as THREE.Mesh[]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    w.relations.clear();
    if (!relationsOn) return;
    const at = model.anchors;
    for (const r of drawnRelations(model, chosen, picked?.uid ?? null, onlySelected)) {
      const a = at.get(r.from), b = at.get(r.to);
      if (!a || !b) continue;
      const curve = new THREE.CatmullRomCurve3(arc(a, b).map((p) => new THREE.Vector3(...p)));
      w.relations.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 32, 0.05, 6, false),
        new THREE.MeshBasicMaterial({ color: r.colour })));
    }
  }, [picked, relationsOn, chosen, onlySelected, model, image.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Moving: the record where it would go, facing the way it would, the selection following it; the others where
  // they stand.
  useEffect(() => {
    const w = world.current;
    if (!w || !model) return;
    for (const [id, g] of w.groupOf) {
      const r = w.rest.get(id);
      if (!r) continue;
      if (moving?.uid === id) {
        g.position.set(moving.x * model.mpp, r.at.y, moving.y * model.mpp);
        g.rotation.y = turnOf(moving.rotation);
      } else {
        g.position.copy(r.at);
        g.rotation.y = r.yaw;
      }
    }
    w.sync();
    const o = picked ? w.byUid.get(picked.uid) : undefined;
    if (o) {
      w.scene.updateMatrixWorld(true);
      w.select.setFromObject(o);
      const box = new THREE.Box3().setFromObject(o);
      const centre = box.getCenter(new THREE.Vector3());
      w.glow.position.copy(centre);
      w.mark.position.set(centre.x, w.mark.position.y, centre.z);
    }
  }, [moving, model, picked]);

  // Another record chosen: the move of the one before is dropped.
  useEffect(() => {
    if (moving && picked?.uid !== moving.uid) setMoving(null);
  }, [picked]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: async (m: { uid: string; x: number; y: number; rotation: number }) => {
      // It stays in its room and on its floor: only its point and facing on this plan change.
      let place = placeOf(m.uid)?.place;
      if (!place) {
        const now = (await indoorApi.indoors(m.uid)).placement;
        place = { place_uid: now?.place?.uid ?? null, level_uid: now?.level?.uid ?? null };
      }
      return indoorApi.setIndoors(m.uid, { ...place, plan_uid: model!.uid, x: m.x, y: m.y, rotation: m.rotation });
    },
    onSuccess: (_r, m) => {
      // Kept where it now is, without building the scene again (the view stays where it is).
      placed.current.set(m.uid, { x: m.x, y: m.y, rotation: m.rotation, at: Date.now() });
      const r = world.current?.rest.get(m.uid);
      if (r && model) {
        r.at.set(m.x * model.mpp, r.at.y, m.y * model.mpp);
        r.yaw = turnOf(m.rotation);
      }
      setMoving(null);
      for (const k of ["asset-indoors", "asset-location", "asset-history", "plan-layers"]) queryClient.invalidateQueries({ queryKey: [k] });
    },
  });

  if (q.isLoading) return <p className="p-6 text-sm text-slate-500">Loading the plan…</p>;
  const chooseEngine = (e: Engine) => {
    try {
      if (e === "legacy") localStorage.setItem(PREVIOUS_KEY, "1"); else localStorage.removeItem(PREVIOUS_KEY);
    } catch { /* private mode: for this visit only */ }
    setMoving(null);
    setEngine(e);
  };
  if ((q.isError || !model) && engine === "scene3d") return (
    <p className="p-6 text-sm text-red-600">The plan could not be loaded.{" "}
      <button type="button" onClick={() => setEngine("legacy")} className="underline">Try the previous drawing</button></p>
  );
  if (q.isError || !model) return <p className="p-6 text-sm text-red-600">The plan could not be loaded.</p>;

  const names = model.names;
  const mine = picked ? model.relations.filter((r) => r.from === picked.uid || r.to === picked.uid) : [];
  const chip = (active: boolean) => `rounded-full border px-2.5 py-1 text-xs ${active ? "border-slate-400 bg-white text-slate-900" : "border-slate-200 bg-slate-50 text-slate-500"}`;
  const toggle = <T,>(set: Set<T>, x: T) => { const n = new Set(set); if (n.has(x)) n.delete(x); else n.add(x); return n; };

  return (
    <div className={`flex flex-col gap-3 ${embedded ? "p-2" : "p-4 sm:p-6"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">{model.name} · 3D</h1>
          <p className="text-sm text-slate-600">
            {embedded ? <>One finger turns, two fingers zoom and move. Tap something to see what it is.</> : <>
            <Link to={`/plans/${model.uid}`} className="text-indigo-700 hover:underline">Back to the plan</Link>
            {" · "}Drag to turn, scroll to zoom where you point, right-drag to move, double-click to go to something.</>}
            {hasWalls && " Walls, doors and windows are read from the drawing; their heights are usual ones unless the floor or the drawing says its own."}
            {model.scaleFrom && <span className="text-amber-700"> The plan is not placed on the map: its scale is {model.scaleFrom === "beamline" ? "estimated from the elements' positions along the beam" : "assumed"}.</span>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-slate-600" title="The 3D view as it was drawn before, kept for a while in case something is wrong with the new one.">
            <input type="checkbox" checked={engine === "legacy"} onChange={(e) => chooseEngine(e.target.checked ? "legacy" : "scene3d")} />
            Previous drawing
          </label>
          <button type="button" onClick={() => world.current?.reset()} className="rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50">Reset view</button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="What to show">
        {SHOWN.filter((s) => s.id !== "walls" || hasWalls).map((s) => (
          <button key={s.id} type="button" aria-pressed={on.has(s.id)} onClick={() => setOn(toggle(on, s.id))} className={chip(on.has(s.id))}>{s.label}</button>
        ))}
        {hasWalls && on.has("walls") && (
          <button type="button" aria-pressed={lowWalls} onClick={() => setLowWalls(!lowWalls)} className={chip(lowWalls)}>Low walls</button>
        )}
        <button type="button" aria-pressed={relationsOn} onClick={() => setRelationsOn(!relationsOn)}
                className={`${chip(relationsOn)} font-medium`}>Relations {model.relations.length}</button>
      </div>
      {relationsOn && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Relation types">
          <label className="mr-2 flex items-center gap-1 text-xs text-slate-700">
            <input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} />
            only those of the record selected
          </label>
          {allTypes.map((t) => (
            <button key={t} type="button" aria-pressed={chosen.has(t)} onClick={() => setTypes(toggle(chosen, t))} className={chip(chosen.has(t))}>
              <span aria-hidden="true" className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: model.relations.find((r) => r.type === t)?.colour ?? relationColour(t) }} />{t}
            </button>
          ))}
          {allTypes.length === 0 && <span className="text-xs text-slate-500">No relations between what this plan shows.</span>}
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_18rem]">
        <div ref={host} className={`relative ${embedded ? "h-[62vh] min-h-[16rem]" : "h-[68vh] min-h-[22rem]"} overflow-hidden rounded border ${moving ? "cursor-crosshair border-amber-400" : "border-slate-200"}`}
             role="img" aria-label={`3D view of ${model.name}`}>
          {hover && (
            <div className="pointer-events-none absolute z-10 rounded bg-slate-900/85 px-2 py-0.5 text-xs text-white"
                 style={{ left: hover.x + 12, top: hover.y + 12 }}>{hover.text}</div>
          )}
        </div>
        <aside className="space-y-2 text-sm">
          {!picked ? <p className="text-slate-500">Click a rack, a unit, a room or a device to see what it is and how it is related.</p> : (
            <section aria-label="Selected" className="rounded border border-slate-200 bg-white p-3">
              <Link to={`/assets/${picked.uid}`} className="font-medium text-indigo-700 hover:underline">{picked.key || picked.name}</Link>
              <div className="text-xs text-slate-500">{picked.name !== picked.key && picked.key ? `${picked.name} · ` : ""}{picked.type}</div>
              {picked.rack && <button type="button" onClick={() => navigate(`/racks/${picked.uid}`)} className="mt-2 text-xs text-indigo-700 underline">Open the rack</button>}
              {picked.inRack && <button type="button" onClick={() => navigate(`/racks/${picked.inRack}?unit=${picked.uid}`)} className="mt-2 text-xs text-indigo-700 underline">Open it in its rack</button>}
              {(() => {
                const item = placeOf(picked.uid);
                if (!item || !rights.can_modify) return null;
                if (item.onPlan) return <p className="mt-2 text-xs text-slate-500">It is placed on the plan <b>{item.onPlan}</b>: move it there.</p>;
                if (!item.may) return null;
                if (!moving || moving.uid !== picked.uid) {
                  return <button type="button" onClick={() => { save.reset(); setMoving({ uid: picked.uid, x: item.x, y: item.y, rotation: item.rotation }); }}
                                 className="mt-2 block rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50">Move it</button>;
                }
                return (
                  <div className="mt-2 space-y-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs" aria-label="Moving it">
                    <p className="text-slate-700">Click the floor where it goes; turn it to face the right way.</p>
                    <div className="flex items-center gap-1">
                      <button type="button" aria-label="Turn left 15°" onClick={() => setMoving({ ...moving, rotation: turned(moving.rotation, -15) })}
                              className="rounded border border-slate-300 bg-white px-2 py-0.5">↺ 15°</button>
                      <button type="button" aria-label="Turn right 15°" onClick={() => setMoving({ ...moving, rotation: turned(moving.rotation, 15) })}
                              className="rounded border border-slate-300 bg-white px-2 py-0.5">↻ 15°</button>
                      <button type="button" aria-label="Turn half round" onClick={() => setMoving({ ...moving, rotation: turned(moving.rotation, 180) })}
                              className="rounded border border-slate-300 bg-white px-2 py-0.5">180°</button>
                      <span className="ml-1 text-slate-600">facing {moving.rotation}°</span>
                    </div>
                    <p className="text-slate-500">At {Math.round(moving.x)}, {Math.round(moving.y)} px of the plan.</p>
                    {save.isError && <p className="text-rose-700">{(save.error as Error).message}</p>}
                    <div className="flex gap-2">
                      <button type="button" disabled={save.isPending} onClick={() => save.mutate(moving)}
                              className="rounded bg-slate-900 px-2 py-1 text-white disabled:opacity-50">{save.isPending ? "Saving…" : "Save"}</button>
                      <button type="button" onClick={() => setMoving(null)} className="text-slate-600 underline">Cancel</button>
                    </div>
                  </div>
                );
              })()}
              {mine.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-xs text-slate-700">
                  {mine.map((r, k) => (
                    <li key={k}>
                      <span aria-hidden="true" className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: r.colour }} />
                      {r.from === picked.uid ? <>{r.type} <b>{names.get(r.to)}</b></> : <><b>{names.get(r.from)}</b> {r.type} it</>}
                    </li>
                  ))}
                </ul>
              )}
              {mine.length > 0 && !relationsOn && (
                <button type="button" onClick={() => setRelationsOn(true)} className="mt-2 text-xs text-indigo-700 underline">Show them in 3D</button>
              )}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

/** The page's own drawing from `/scene` (before the server compiled scenes), kept behind the engine switch until
 *  the adapter's drawing has replaced it (docs/3d-architecture.md roadmap P2). */
function drawLegacy(v: PlanSceneView, groups: Record<string, THREE.Group>,
                    tag: (o: THREE.Object3D, p: Picked, selectAs?: THREE.Object3D) => void,
                    groupOf: Map<string, THREE.Group>) {
  // Rooms as glass walls (from the map, or from the drawing ARGUS made), zones as tinted floor, routes as lines
  // just above it.
  for (const s of [...v.outlines, ...(v.drawn_rooms ?? [])]) {
    const shape = new THREE.Shape(s.points.map(([x, y]) => {
      const [wx, wz] = floorOf(v, x, y);
      return new THREE.Vector2(wx, -wz);
    }));
    const room = s.layer === "places";
    const geo = new THREE.ExtrudeGeometry(shape, { depth: room ? 2.8 : 0.03, bevelEnabled: false });
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
      color: room ? LAYER_COLOUR.places : LAYER_COLOUR.zones, transparent: true, opacity: room ? 0.06 : 0.22,
      depthWrite: false, side: THREE.DoubleSide }));
    mesh.rotation.x = -Math.PI / 2;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30),
      new THREE.LineBasicMaterial({ color: room ? "#0f766e" : "#a16207", transparent: true, opacity: 0.6 }));
    edges.rotation.x = -Math.PI / 2;
    const g = new THREE.Group();
    g.add(mesh, edges);
    // A room of an upper floor stands on its floor: its walls that high, and the floor itself under what is in it.
    const floorY = s.floor_m ?? 0;
    if (floorY > 0) {
      const slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: false }),
        new THREE.MeshLambertMaterial({ color: "#cbd5e1", transparent: true, opacity: 0.55, side: THREE.DoubleSide }));
      slab.rotation.x = -Math.PI / 2;
      slab.position.y = -0.2;
      const rim = new THREE.LineSegments(new THREE.EdgesGeometry(slab.geometry, 30), new THREE.LineBasicMaterial({ color: "#475569" }));
      rim.rotation.x = -Math.PI / 2;
      rim.position.y = -0.2;
      g.add(slab, rim);
      g.position.y = floorY;
    }
    if (s.uid) tag(mesh, { uid: s.uid, name: s.name, key: s.key, type: s.type, area: true });
    groups[room ? "places" : "zones"].add(g);
  }
  for (const r of v.routes) {
    const pts = r.points.map(([x, y]) => {
      const [wx, wz] = floorOf(v, x, y);
      return new THREE.Vector3(wx, 0.08, wz);
    });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: LAYER_COLOUR.paths }));
    tag(line, { uid: r.uid, name: r.name, key: r.key, type: r.type });
    groups.paths.add(line);
  }

  // Records standing on the plan; racks as cabinets with their units inside.
  const unitsOf = new Map<string, PlanSceneView["units"]>();
  for (const u of v.units) unitsOf.set(u.rack_uid, [...(unitsOf.get(u.rack_uid) ?? []), u]);
  // A part of a composed body: a box, or a cylinder along the beam.
  const meshOf = (pt: Part) => {
    const geo = pt.round ? new THREE.CylinderGeometry(pt.w / 2, pt.w / 2, pt.d, 24) : new THREE.BoxGeometry(pt.w, pt.h, pt.d);
    if (pt.round) geo.rotateX(Math.PI / 2);                 // the cylinder's axis along z, the beam
    const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: pt.colour,
      transparent: pt.opacity != null, opacity: pt.opacity ?? 1 }));
    m.position.set(pt.x, pt.y, pt.z);
    return m;
  };
  // Beam elements whose facing was not said stand along the beam (a layout drawing: only their points are known).
  const axis = beamAxis(v.items, v.metres_per_px);
  const pipePoints: { s: number; at: [number, number, number] }[] = [];
  for (const i of v.items) {
    const stands = onBeam(i, axis, v.metres_per_px);
    const [x, z] = floorOf(v, stands.x, stands.y);
    const g = new THREE.Group();
    // Its point on the plan, on its floor (the first floor's racks above the ground floor's), turned the way its
    // placement says it faces.
    g.position.set(x, i.floor_m ?? 0, z);
    g.rotation.y = turnOf(stands.rotation);
    if (!i.on_plan) groupOf.set(i.uid, g);
    if (i.shape === "desk") {
      // A workstation: the desk it is used at, its screens on it. Its own parts select the workstation; a screen
      // that is a record of its own (a monitor attached to it) selects that monitor.
      const own: Picked = { uid: i.uid, name: i.name, key: i.key, type: i.type };
      for (const pt of deskParts(i)) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(pt.w, pt.h, pt.d), new THREE.MeshLambertMaterial({ color: pt.colour }));
        m.position.set(pt.x, pt.y, pt.z);
        if (pt.part === "screen") {
          const face = new THREE.Mesh(new THREE.PlaneGeometry(pt.w - 0.03, pt.h - 0.03),
            new THREE.MeshBasicMaterial({ color: "#38bdf8", transparent: true, opacity: 0.55 }));
          face.position.set(pt.x, pt.y, pt.z + pt.d / 2 + 0.002);
          g.add(face);
        }
        if (pt.uid && pt.uid !== i.uid) tag(m, { uid: pt.uid, name: pt.name ?? "", key: pt.key ?? null, type: pt.type ?? "" });
        else tag(m, own, g);
        g.add(m);
      }
      groups.devices.add(g);
      continue;
    }
    if (i.element) {
      // A beam element, as the beamline draws it: its kind's shape, its length along the beam, the way it faces.
      const own: Picked = { uid: i.uid, name: i.name, key: i.key, type: i.type };
      for (const pt of elementParts(i.element.kind, i.element.length)) {
        const m = meshOf(pt);
        tag(m, own, g);
        g.add(m);
      }
      if (i.element.s != null) pipePoints.push({ s: i.element.s, at: [x, BEAM_Y + (i.floor_m ?? 0), z] });
      groups.beamline.add(g);
      continue;
    }
    const b = bodyOf(i);
    const rack = i.layer === "racks";
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), new THREE.MeshLambertMaterial({
      color: rack ? "#1e293b" : LAYER_COLOUR[i.layer as PlanLayerId], transparent: rack, opacity: rack ? 0.25 : 1,
      depthWrite: !rack }));
    mesh.position.set(0, rack ? RACK.base + b.h / 2 : b.y, 0);
    tag(mesh, { uid: i.uid, name: i.name, key: i.key, type: i.type, rack });
    g.add(mesh);
    if (rack) {
      const frame3 = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: "#0f172a" }));
      frame3.position.copy(mesh.position);
      g.add(frame3);
      for (const u of unitsOf.get(i.uid) ?? []) {
        const ub = unitBox(u, b.h);
        const zero = u.kind === "zero_u" || u.start_u == null;
        const box = new THREE.Mesh(new THREE.BoxGeometry(zero ? 0.05 : RACK.w - 0.08, ub.h - 0.004, zero ? 0.05 : 0.3),
          new THREE.MeshLambertMaterial({ color: colourOfType(u.type) }));
        box.position.set(zero ? RACK.w / 2 - 0.06 : 0, ub.y, ub.dz);
        tag(box, { uid: u.uid, name: u.name, key: u.key, type: u.type, inRack: i.uid });
        g.add(box);
      }
    }
    groups[i.layer === "racks" ? "racks" : i.layer in groups ? i.layer : "devices"].add(g);
  }

  // An upper floor with things on it and no room drawn there: the slab they stand on.
  const slabs = floorSlabs(v.items.map((i) => ({ at: floorOf(v, i.x, i.y) as [number, number], floor: i.floor_m ?? 0 })),
    [...v.outlines, ...(v.drawn_rooms ?? [])].map((o) => o.floor_m ?? 0));
  for (const sl of slabs) {
    const w = sl.x1 - sl.x0, d = sl.z1 - sl.z0;
    const slab = new THREE.Mesh(new THREE.BoxGeometry(w, 0.2, d),
      new THREE.MeshLambertMaterial({ color: "#cbd5e1", transparent: true, opacity: 0.55 }));
    slab.position.set(sl.x0 + w / 2, sl.floor - 0.1, sl.z0 + d / 2);
    const rim = new THREE.LineSegments(new THREE.EdgesGeometry(slab.geometry), new THREE.LineBasicMaterial({ color: "#475569" }));
    rim.position.copy(slab.position);
    groups.places.add(slab, rim);
  }
  // The beam pipe between the elements, in the order of s.
  for (const [a, b] of pipeSegments(pipePoints)) {
    const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b);
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, from.distanceTo(to), 10),
      new THREE.MeshLambertMaterial({ color: "#94a3b8" }));
    pipe.position.copy(from).add(to).multiplyScalar(0.5);
    pipe.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    groups.beamline.add(pipe);
  }
}
