import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { aiApi, geometryApi, indoorApi, toursApi, waysApi, type Tour, type TourMode, type TourStop } from "../../api/client";
import { GuidePanel } from "../../components/GuidePanel";
import { RoutePanel, useRoute } from "../../components/RoutePanel";
import { TourList, TourPlayer } from "../../components/TourPanel";
import type { GuideRoute, GuideView } from "../../api/types";
import { buildScene, relationsOf, type Picked } from "../../scene/renderers/three/adapter";
import { PROXY } from "../../scene/renderers/three/batches";
import { drawRelations } from "../../scene/renderers/three/relations";
import { badgesOf, type Badges } from "../../scene/renderers/three/badges";
import { namesOf, type Names } from "../../scene/renderers/three/names";
import { walkerOf, EYE_M, type Walker } from "../../scene/renderers/three/walk";
import { blocksOf, placeToStand } from "../../scene/footing";
import { along, drawRoute, tourWay } from "../../scene/renderers/three/route";
import { marksOf, type Marks } from "../../scene/renderers/three/marks";
import { arSupported } from "../../scene/ar/session";
import { findIn, levelsOf, recordsOf, statesOf, ticketsOf, unsureOf } from "../../scene/find";
import { uidOf, type SceneDocument, type SceneStyle, type SceneTicket } from "../../scene/types";
import { usePlanImage } from "../../components/PlanView";
import { arc, drawnRelations, planPointOf, turnOf, turned } from "../../lib/scene3d";
import { useRights } from "../../lib/permissions";
import { isEmbedded } from "../../api/session";
import { Tr, builtIn, tr, trn } from "../../i18n";
import { Connection } from "../../i18n/connections";
import { entryRule } from "../../i18n/words";

type Shown = "places" | "beamline" | "racks" | "fixed" | "devices" | "zones" | "paths" | "walls";
const SHOWN: { id: Shown; label: string }[] = [
  { id: "places", label: tr("Rooms") }, { id: "racks", label: tr("Racks and units") }, { id: "beamline", label: tr("Beamline") },
  { id: "fixed", label: tr("Fixed plant") }, { id: "devices", label: tr("Other devices") }, { id: "zones", label: tr("Zones") },
  { id: "paths", label: tr("Cables and pipes") }, { id: "walls", label: tr("Walls and doors") },
];
/** Walls cut low, to see into the rooms from the side. */
const LOW_WALLS = 0.35;
/** The plan's drawing as a texture; one made of lines is drawn as finely as the screen card takes, not at its own size. */
async function drawingOf(url: string, most: number): Promise<THREE.Texture> {
  const img = await new THREE.ImageLoader().loadAsync(url);
  const svg = await fetch(url).then((r) => r.blob()).then((b) => b.type.includes("svg"), () => false);
  const k = Math.min(4096, most) / Math.max(img.width, img.height, 1);
  if (!svg || k <= 1) return Object.assign(new THREE.Texture(img), { needsUpdate: true });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * k);
  canvas.height = Math.round(img.height * k);
  canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new THREE.CanvasTexture(canvas);
}
/** Remembers that how to move was read: it is said once, then under "?". */
const HINTED = "argus.3d.hinted";
const hinted = () => { try { return localStorage.getItem(HINTED) === "1"; } catch { return true; } };
/** A screen where the panels lie one over another. */
const narrow = () => !!window.matchMedia?.("(max-width: 639px)").matches;

/** How many of the records found are listed. */
const LISTED = 8;

/** How what is selected stands out when the scene does not say. */
const SELECTED: SceneStyle = { colour: "#f59e0b", emissive: 0.55, outline: true, pin: true, pin_colour: "#ea580c" };

type P3v = [number, number, number];
/** What the page needs of the scene besides its drawing. */
interface Model {
  uid: string; name: string;
  /** Where the scale comes from when the plan is not placed on the map; null when it is. */
  scaleFrom: string | null;
  mpp: number; widthPx: number; heightPx: number;
  relations: { from: string; to: string; type: string; colour: string }[];
  anchors: Map<string, P3v>;
  /** By key, short enough for the lines; `called`: by name. */
  names: Map<string, string>;
  called: Map<string, string>;
  /** A record standing on this plan: where it is (plan px), the way it faces, the plan it is placed on instead (if
   *  any), whether this viewer may move it, and its room and floor when its placement says them. */
  placeOf: (uid: string) => { x: number; y: number; rotation: number; onPlan: string | null; may: boolean;
                              place?: { place_uid: string | null; level_uid: string | null } } | null;
}

function modelOfScene(doc: SceneDocument): Model {
  const mpp = doc.frame.scale.metres_per_px;
  const rel = relationsOf(doc);
  const names = new Map<string, string>(), called = new Map<string, string>();
  for (const r of [...doc.entities.map((e) => e.record), ...Object.values(doc.records ?? {})]) {
    if (!r) continue;
    names.set(r.uid, r.key || r.name || r.uid);
    called.set(r.uid, r.name || r.key || r.uid);
  }
  const top = new Map(doc.entities.filter((e) => e.record && e.role === "equipment" && !doc.entities.some((p) => p.id === e.parent))
    .map((e) => [e.record!.uid, e]));
  return {
    uid: doc.scene.plan_uid ?? doc.scene.id.replace(/^plan:/, ""), name: doc.scene.name ?? "",
    scaleFrom: doc.frame.scale.from === "map" ? null : doc.frame.scale.from,
    mpp, widthPx: doc.frame.extent.w / mpp, heightPx: doc.frame.extent.d / mpp,
    relations: rel.items, anchors: rel.anchors, names, called,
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

/** A button lying on the drawing. */
const onTop = "rounded-lg border border-slate-200 bg-white shadow-md";
const bar = `${onTop} px-3 py-2 text-sm text-slate-800 hover:bg-slate-50`;

/** One thing to show or not, in the list "Show" opens. */
function Tick({ on, set, label, hint, n, colour }: { on: boolean; set: () => void; label: string; hint?: string; n?: number; colour?: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm text-slate-800 hover:bg-slate-50" title={hint}>
      <input type="checkbox" checked={on} onChange={set} />
      {colour && <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: colour }} />}
      <span>{label}</span>
      {n != null && <span className="ml-auto text-xs text-slate-500">{n}</span>}
    </label>
  );
}
const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset className="mt-2 first:mt-0"><legend className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</legend>{children}</fieldset>
);

/** A simplified 3D view of a floor plan: the drawing on the floor, rooms as glass walls, racks with their units at
 *  their height, beamline, plant and devices; on request, the relations between them as arcs — all of them, some
 *  types, or only those of the record selected. Drag to turn, scroll to zoom where you point, right-drag to move,
 *  double-click to go to something. The drawing takes the whole page: what to show, the tours, Ask ARGUS and what is
 *  selected lie on it, and are there when they are wanted. */
export default function Plan3DPage() {
  const { uid = "" } = useParams();
  const navigate = useNavigate();
  // ?focus=<uid> (from a record's "See it in 3D"): that record selected — itself, else the rack or room it is in.
  const [params] = useSearchParams();
  const rights = useRights();
  const focus = params.get("focus"), focusIn = params.get("in");
  const q = useQuery({ queryKey: ["plan-scene3d", uid], queryFn: () => indoorApi.scene3d(uid), enabled: !!uid });
  const image = usePlanImage(uid);
  const [on, setOn] = useState<Set<Shown>>(new Set(["places", "racks", "beamline", "fixed", "devices", "walls"]));
  const [lowWalls, setLowWalls] = useState(false);
  const [relationsOn, setRelationsOn] = useState(false);
  const [types, setTypes] = useState<Set<string> | null>(null);
  const [onlySelected, setOnlySelected] = useState(true);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [hover, setHover] = useState<{ uid: string; text: string; x: number; y: number } | null>(null);
  const [text, setText] = useState("");
  const [unsureOn, setUnsureOn] = useState(false);
  const [ticketsOn, setTicketsOn] = useState(true);
  const [restrictedOn, setRestrictedOn] = useState(false);
  const [mode, setMode] = useState<TourMode>("orbit");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const walker = useRef<Walker | null>(null);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const tourUid = params.get("tour"), touring = !!tourUid || editing;
  const [shown, setShown] = useState<GuideView | null>(null);   // where Ask ARGUS asked to look, until something else is
  const route = useRoute();
  const walking = useRef<{ points: [number, number][]; m: number; y: number; speed: number; then?: () => void } | null>(null);   // along a way, by itself
  const [detailed, setDetailed] = useState(true);   // things as they are built, or as plain blocks
  // Moving the record selected: where it would go (a point of the plan) and the way it would face, shown at once,
  // saved as its new placement.
  const [moving, setMoving] = useState<{ uid: string; x: number; y: number; rotation: number } | null>(null);
  const movingRef = useRef(moving);
  movingRef.current = moving;
  const embedded = isEmbedded();   // inside ARGUS Field
  const [open, setOpen] = useState<"show" | "tours" | "ask" | "help" | "floors" | null>(null);
  const [hint, setHint] = useState(() => !hinted());
  const [near, setNear] = useState(true);              // the names of what is near
  const [crowd, setCrowd] = useState<string[] | null>(null);   // the records under one badge, to choose from
  const [full, setFull] = useState(false);
  const [ar, setAr] = useState(false);   // a phone whose browser can lay the plan over the camera
  useEffect(() => { if (!embedded) void arSupported().then(setAr); }, [embedded]);
  const queryClient = useQueryClient();
  const host = useRef<HTMLDivElement>(null);
  const world = useRef<{ groups: Record<string, THREE.Group>; relations: THREE.Group; select: THREE.BoxHelper;
                         scene: THREE.Scene; byUid: Map<string, THREE.Object3D>; reset: () => void;
                         groupOf: Map<string, THREE.Group>; fly: (o: THREE.Object3D) => void;
                         mark: THREE.Group; glow: THREE.Mesh; marks: Marks; badges: Badges; names: Names;
                         rest: Map<string, { at: THREE.Vector3; yaw: number }>; sync: () => void;
                         camera: THREE.PerspectiveCamera; controls: OrbitControls; canvas: HTMLElement; floorY: number;
                         view: (t: THREE.Vector3, target: THREE.Vector3) => void;
                         clear: (at: THREE.Vector3, target: THREE.Vector3) => THREE.Vector3 } | null>(null);
  // Where the view was when the scene is built again (fetched anew, its drawing loaded): it stays there.
  const seen = useRef<{ uid: string; target: THREE.Vector3; position: THREE.Vector3 } | null>(null);

  const plans = useQuery({ queryKey: ["plans"], queryFn: indoorApi.plans, staleTime: 300_000, retry: false });
  const tours = useQuery({ queryKey: ["tours"], queryFn: toursApi.list, retry: false });
  const ai = useQuery({ queryKey: ["ai-status"], queryFn: aiApi.status, staleTime: 60_000, retry: false });
  // The whole screen: the page over everything, and the browser's own bars away where it can.
  const wide = (on_: boolean) => {
    setFull(on_);
    if (on_) void document.documentElement.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  useEffect(() => {
    const left = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener("fullscreenchange", left);
    return () => {
      document.removeEventListener("fullscreenchange", left);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);
  // Escape closes what lies on top, the last first.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (moving) setMoving(null);
      else if (open && !editing) setOpen(null);
      else if (crowd) setCrowd(null);
      else if (picked) setPicked(null);
      else if (full) wide(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [moving, open, editing, crowd, picked, full]);

  const doc = q.data;
  const model = useMemo(() => (doc ? modelOfScene(doc) : null), [doc]);
  const records = useMemo(() => (doc ? recordsOf(doc) : []), [doc]);
  const found = useMemo(() => findIn(records, text), [records, text]);
  const unsure = useMemo(() => (doc ? unsureOf(doc) : new Map<string, number>()), [doc]);
  const tickets = useMemo(() => (doc ? ticketsOf(doc) : new Map<string, SceneTicket[]>()), [doc]);
  const states = useMemo(() => (doc ? statesOf(doc) : { restricted: new Map<string, string>(), empty: new Set<string>() }), [doc]);
  const levels = useMemo(() => (doc ? levelsOf(doc) : new Map<string, number>()), [doc]);
  // Counts the uploaded models that have arrived since the scene was built: what is selected or marked is drawn anew.
  const [arrived, setArrived] = useState(0);
  const openTickets = doc?.overlays.incidents?.items.length ?? 0;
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
    if (!el || !model || !doc) return;
    const W = el.clientWidth, H = el.clientHeight;
    let alive = true;
    const renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true });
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
    const base = doc.entities.find((e) => e.kind === "wall")?.pose.t[1] ?? 0;
    const floorY = base ? base + 0.01 : 0;
    const fw = model.widthPx * model.mpp, fd = model.heightPx * model.mpp;
    // The view on its way from one place to another.
    let glide: { t0: number; from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3] } | null = null;
    // The whole floor in view, from the south and above, whatever the shape of the window: the distance at which
    // its width fits the horizontal field and its depth the vertical one, with a margin.
    const reset = () => {
      walker.current = null;      // on foot no more: the centre set here stays
      glide = null;
      walking.current = null;
      setMode("orbit");
      const half = THREE.MathUtils.degToRad(camera.fov / 2);
      const across = (fw / 2) / (Math.tan(half) * camera.aspect);
      const deep = (fd / 2) / Math.tan(half);
      const dist = 1.18 * Math.max(across, deep * 0.75);
      controls.target.set(fw / 2, floorY, fd / 2);
      camera.position.set(fw / 2, floorY + dist * 0.82, fd / 2 + dist * 0.57);   // about 55° above the floor
      controls.update();
    };
    const kept = seen.current?.uid === model.uid ? seen.current : null;
    if (kept) {
      controls.target.copy(kept.target);
      camera.position.copy(kept.position);
      controls.update();
    } else reset();

    // The drawing on the floor, just behind whatever else lies on it.
    const floorMat = new THREE.MeshBasicMaterial({ color: "#ffffff", side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 8 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(fw, fd), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(fw / 2, floorY, fd / 2);
    scene.add(floor);
    if (image.data) {
      void drawingOf(image.data, renderer.capabilities.maxTextureSize).then((tex) => {
        if (!alive) return tex.dispose();
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        floorMat.map = tex;
        floorMat.needsUpdate = true;
      });
    }

    // The server's scene, drawn by the adapter: every size, colour and position as the scene says. `groupOf` is what
    // stands on this plan itself: what can be moved here.
    const { groups, byUid, movable: groupOf, pickable, sync, drop } = buildScene(doc, scene, SHOWN.map((x) => x.id), undefined, detailed ? "detailed" : "schematic",
      { fetch: geometryApi.blob, arrived: () => setArrived((n) => n + 1) });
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
    const marks = marksOf(scene, byUid, doc.styles, sync);
    // A unit's ticket is on its rack's badge: one inside the cabinet would hide behind it.
    const count = new Map<string, number>();
    for (const t of doc.overlays.incidents?.items ?? []) {
      const id = uidOf(t.at);
      if (id) count.set(id, (count.get(id) ?? 0) + 1);
    }
    const badges = badgesOf(scene, byUid, count, doc.styles.has_open_ticket?.colour);
    const names = namesOf(el, camera, byUid, groups.walls, () => modeRef.current === "walk", badges.over);
    // Going to something: it becomes the centre the view turns around, seen from the same side, close enough to
    // fill the view.
    const view = (position: THREE.Vector3, target: THREE.Vector3) => {
      glide = { t0: performance.now(), from: [walker.current?.ahead() ?? controls.target.clone(), camera.position.clone()], to: [target, position] };
    };
    // On foot where one wants to be, or beside it when something stands there.
    let blocks: ReturnType<typeof blocksOf> | null = null;
    const clear = (at: THREE.Vector3, target: THREE.Vector3) => {
      blocks ??= blocksOf(doc, floorY, detailed ? "detailed" : "schematic");
      const [x, z] = placeToStand(blocks, [at.x, at.z], [target.x, target.z], { w: fw, d: fd });
      return new THREE.Vector3(x, floorY + EYE_M, z);
    };
    const fly = (o: THREE.Object3D) => {
      // Where things are, before the first frame has worked it out: a rack is a part of its group, whose
      // position is not in the part's own matrix until the scene's are brought up to date.
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(o);
      const centre = box.getCenter(new THREE.Vector3());
      if (modeRef.current === "walk") {
        // On foot: gone up to, from the side it is seen from.
        const side = camera.position.clone().sub(centre).setY(0);
        if (side.lengthSq() < 0.01) side.set(0, 0, 1);
        const size = box.getSize(new THREE.Vector3());
        // As far as it takes to see all of it, top and foot, from the height of the eyes.
        const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.9;
        const tall = Math.max(box.max.y - centre.y, centre.y - box.min.y) / half;
        const wide = Math.hypot(size.x, size.z) / 2 / (half * camera.aspect);
        view(clear(centre.clone().add(side.normalize().multiplyScalar(Math.max(1.6, tall, wide) + Math.max(size.x, size.z) / 2)), centre), centre);
        return;
      }
      const away = camera.position.clone().sub(controls.target).normalize()
        .multiplyScalar(Math.max(8, box.getSize(new THREE.Vector3()).length() * 2.2));
      view(centre.clone().add(away), centre);
    };
    world.current = { camera, controls, canvas: renderer.domElement, floorY, view, clear, groups, relations, select, scene, byUid, reset, groupOf, fly, mark, glow, marks, badges, names, rest, sync };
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
      const hits = ray.intersectObjects([...badges.sprites, ...pickable], false).filter((x) => visible(x.object) && x.object.userData.uid);
      // A badge is seen through what stands in front of it, and picked so.
      return hits.find((x) => x.object.userData.badge) ?? hits.find((x) => !x.object.userData.area) ?? hits[0];
    };
    let down: [number, number] | null = null;
    const onDown = (e: PointerEvent) => {
      walking.current = null;
      down = [e.clientX, e.clientY];
      setHint((was) => { if (was) try { localStorage.setItem(HINTED, "1"); } catch { /* said again next time */ } return false; });
    };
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
      const h = hit(e), several = h?.object.userData.together as string[] | undefined;
      setCrowd(several ?? null);
      setPicked(h && !several ? (h.object.userData as Picked) : null);
      // A list just looked at goes; what is being worked with stays, unless there is no room for both.
      setOpen((was) => (was === "help" || was === "floors" || (narrow() && !editingRef.current) ? null : was));
    };
    let frame = 0;
    const onLeave = () => { cancelAnimationFrame(frame); setHover(null); };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || e.buttons) return onLeave();   // a finger, or the view being turned: nothing is pointed at
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const h = hit(e);
        const r = el.getBoundingClientRect();
        // A relation in front of what is pointed at says what it joins; its label is seen through things, and read so.
        const lines = ray.intersectObjects(relations.children, false);
        const line = lines.find((x) => x.object instanceof THREE.Sprite) ?? lines[0];
        if (line && (line.object instanceof THREE.Sprite || !h || h.object.userData.area || line.distance < h.distance)) {
          return setHover({ uid: "", text: line.object.userData.says, x: e.clientX - r.left, y: e.clientY - r.top });
        }
        const several = h?.object.userData.together as string[] | undefined;
        if (several) return setHover({ uid: "", text: tr("{n} things with open tickets", { n: several.length }), x: e.clientX - r.left, y: e.clientY - r.top });
        setHover(h ? { uid: h.object.userData.uid, text: `${h.object.userData.key || h.object.userData.name} · ${builtIn(h.object.userData.type ?? "")}`,
                       x: e.clientX - r.left, y: e.clientY - r.top } : null);
      });
    };
    // A double click goes to what is under the pointer — a rack in a corner of a large hall, then turned around.
    const onDouble = (e: MouseEvent) => {
      if (movingRef.current) return;
      const h = hit(e);
      if (!h) return;
      const several = h.object.userData.together as string[] | undefined;
      if (!several) return fly(byUid.get(h.object.userData.uid) ?? h.object);
      // Several under one badge: as near as it takes to see all of them.
      const all = new THREE.Box3();
      scene.updateMatrixWorld(true);
      for (const id of several) { const o = byUid.get(id); if (o) all.expandByObject(o); }
      const centre = all.getCenter(new THREE.Vector3());
      const back = camera.position.clone().sub(controls.target).normalize();
      view(centre.clone().add(back.multiplyScalar(Math.max(6, all.getSize(new THREE.Vector3()).length() * 1.4))), centre);
    };
    renderer.domElement.addEventListener("dblclick", onDouble);
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerleave", onLeave);
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    ro.observe(el);
    let last = performance.now();
    const loop = () => {
      if (!alive) return;
      const now = performance.now(), seconds = (now - last) / 1000;
      last = now;
      if (glide) {
        const k = Math.min(1, (performance.now() - glide.t0) / 700), eased = k * k * (3 - 2 * k);
        controls.target.lerpVectors(glide.from[0], glide.to[0], eased);
        camera.position.lerpVectors(glide.from[1], glide.to[1], eased);
        walker.current?.look(controls.target);
        if (k === 1) glide = null;
      }
      const go = walking.current;
      if (go && walker.current && !glide) {
        go.m += seconds * go.speed;
        const now_ = along(go.points, go.m), next_ = along(go.points, go.m + 2.5);
        camera.position.set(now_.at[0], go.y + EYE_M, now_.at[1]);
        const turn = new THREE.Vector3(next_.at[0], go.y + EYE_M - 0.25, next_.at[1]);
        if (!next_.done) walker.current.look(walker.current.ahead().setY(turn.y).lerp(turn, Math.min(1, seconds * 3)));
        if (now_.done) { walking.current = null; go.then?.(); }
      }
      if (glow.visible) (glow.material as THREE.MeshBasicMaterial).opacity = 0.14 + 0.1 * Math.sin(performance.now() / 260);
      if (mark.visible) mark.children.forEach((c, k) => { c.position.y = (k ? 0.62 : 0.28) + 0.12 * Math.sin(performance.now() / 300); });
      walker.current?.step(seconds);
      if (!walker.current) controls.update();
      badges.group(camera, el.clientWidth, el.clientHeight);
      names.step(now, el.clientWidth, el.clientHeight);
      renderer.render(scene, camera);
      requestAnimationFrame(loop);
    };
    loop();
    return () => {
      alive = false;
      drop();
      seen.current = { uid: model.uid, target: (glide?.to[0] ?? controls.target).clone(), position: (glide?.to[1] ?? camera.position).clone() };
      ro.disconnect();
      onLeave();
      controls.dispose();
      marks.dispose();
      badges.dispose();
      names.dispose();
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
  }, [model, image.data, detailed]); // eslint-disable-line react-hooks/exhaustive-deps

  // On foot or in flight the same camera is moved another way; back to orbiting, about what was looked at.
  useEffect(() => {
    const w = world.current;
    if (!w || mode === "orbit") return;
    w.controls.enabled = false;
    const own = walkerOf(w.camera, w.canvas, w.floorY, mode);
    walker.current = own;
    return () => {
      if (walker.current === own) w.controls.target.copy(own.ahead());      // unless the view was reset
      w.controls.enabled = true;
      own.dispose();
      walker.current = null;
    };
  }, [mode, model, image.data, detailed]);

  // Coming down from the view above, one stands in front of what was being looked at, not under where the view was,
  // and not inside a cabinet.
  const enter = (m: TourMode) => {
    const w = world.current;
    if (w && m === "walk" && mode === "orbit") {
      const at = w.controls.target.clone().setY(w.floorY + 1.2);
      const back = w.camera.position.clone().sub(w.controls.target);
      const far = Math.min(5, back.length());
      back.y = 0;
      if (back.lengthSq() < 0.01) back.set(0, 0, 1);
      w.view(w.clear(at.clone().add(back.normalize().multiplyScalar(far)), at), at);
    } else if (w && m === "walk" && walker.current) {
      // Down from flight: where one is, looking the same way, unless something stands there.
      const was = w.camera.position, ahead = walker.current.ahead(), to = w.clear(was, ahead);
      const gone = to.clone().sub(was).setY(0);
      if (gone.lengthSq() > 1e-6) w.view(was.clone().add(gone), ahead.add(gone));
    }
    setMode(m);
  };

  // The tour being followed and its stop are in the address: kept over a reload, a link, or the way to another floor.
  const at = Math.max(0, Number(params.get("stop") ?? 1) - 1 || 0);
  const tour = useQuery({ queryKey: ["tours", tourUid], queryFn: () => toursApi.get(tourUid!), enabled: !!tourUid, retry: false });
  const here = tour.data?.stops[at];
  const show = (s: Pick<TourStop, "mode" | "camera" | "record_uid">) => {
    const w = world.current;
    if (!w) return;
    setMode(s.mode);
    w.view(new THREE.Vector3(...s.camera.t), new THREE.Vector3(...s.camera.target));
    const o = s.record_uid ? w.byUid.get(s.record_uid) : undefined;
    setPicked(o ? (o.userData as Picked) : null);
  };
  const goStop = (t: Tour, k: number) => {
    const s = t.stops[k];
    setShown(null);
    if (s) navigate(`/plans/${s.plan_uid}/3d?tour=${t.uid}&stop=${k + 1}`, { replace: !!tourUid });
  };
  const ready = !!model && !q.isFetching;
  const before = useRef<string | null>(null);   // the stop one was at
  useEffect(() => {
    if (!here || !ready || here.plan_uid !== uid || shown) return;
    const from = tour.data?.stops[at - 1], w = world.current;
    const next_ = !!from && before.current === from.id;
    before.current = here.id;
    // On to the next stop, one walks there where the way is drawn; else, or without motion, one is there at once.
    if (!w || !next_ || !from.record_uid || !here.record_uid || from.plan_uid !== uid || mode !== "walk" || here.mode !== "walk"
        || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { show(here); return; }
    let gone = false;
    const [a, b] = [from.record_uid, here.record_uid];
    void queryClient.fetchQuery({ queryKey: ["route", { from: a }, b, false], queryFn: () => waysApi.route({ from: a }, b, false), staleTime: 300_000, retry: false })
      .catch(() => null).then((r) => {
        if (gone) return;
        const leg = r?.found && r.legs.length === 1 && r.legs[0].plan.uid === uid ? r.legs[0] : null;
        if (!leg) { show(here); return; }
        const points = tourWay([w.camera.position.x, w.camera.position.z], leg.points, [here.camera.t[0], here.camera.t[2]]);
        const long = points.slice(1).reduce((m, p, k) => m + Math.hypot(p[0] - points[k][0], p[1] - points[k][1]), 0);
        setPicked(null);
        walking.current = { points, m: 0, y: leg.plan.floor_m, speed: Math.max(2.2, long / 6), then: () => show(here) };
      });
    return () => { gone = true; walking.current = null; };
  }, [here?.id, tourUid, uid, ready, image.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // What the guide shows: on this plan at once, on another one when its scene is there. The tour and its stop stay in
  // the address, to return to.
  const guided = (v: GuideView | GuideRoute) => {
    if ("route" in v) {
      const asked = { from: null, at: null, steps: null, ...v.route };
      if (v.plan_uid === uid) route.set(asked);
      else navigate(`/plans/${v.plan_uid}/3d?${new URLSearchParams({ ...(tourUid ? { tour: tourUid, stop: String(at + 1) } : {}), ...v.route })}`);
      return;
    }
    setShown(v);
    if (v.plan_uid !== uid) navigate(`/plans/${v.plan_uid}/3d${tourUid ? `?tour=${tourUid}&stop=${at + 1}` : ""}`);
  };
  useEffect(() => {
    if (!shown || !ready || shown.plan_uid !== uid) return;
    show({ mode: shown.mode, camera: shown.camera, record_uid: shown.record_uid });
    if (shown.overlay === "tickets") setTicketsOn(true);
    if (shown.overlay === "restricted") { setOn((was) => new Set([...was, "places" as const, "zones" as const])); setRestrictedOn(true); }
    if (shown.overlay === "relations") { setOnlySelected(true); setRelationsOn(true); }
  }, [shown, uid, ready, image.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const lit = shown ? shown.also : here?.also ?? [];

  // The way there, on this plan's floor.
  const legs = route.answer.data?.found ? route.answer.data.legs.filter((l) => l.plan.uid === uid) : [];
  const drawnWay = JSON.stringify(legs.map((l) => [l.points, l.plan.floor_m]));
  useEffect(() => {
    const w = world.current;
    if (!w || !legs.length) return;
    const groups = legs.map((l) => drawRoute(l.points, l.plan.floor_m));
    groups.forEach((g) => w.scene.add(g));
    return () => {
      walking.current = null;
      groups.forEach((g) => { w.scene.remove(g); g.traverse((o) => (o as THREE.Mesh).geometry?.dispose?.()); });
    };
  }, [drawnWay, ready, image.data, detailed]); // eslint-disable-line react-hooks/exhaustive-deps
  const walkIt = () => {
    const l = legs[0], w = world.current;
    if (!l || !w) return;
    setMode("walk");
    const [x, z] = l.points[0], ahead = along(l.points, 2.5).at, y = l.plan.floor_m;
    w.view(new THREE.Vector3(x, y + EYE_M, z), new THREE.Vector3(ahead[0], y + EYE_M - 0.25, ahead[1]));
    walking.current = { points: l.points, m: 0, y, speed: 2.2 };
  };
  // On foot, where one stands; from above, what is looked at.
  const standing = () => {
    const c = viewNow()?.camera, p = c && (mode === "orbit" ? c.target : c.t);
    return p ? `${uid},${p[0].toFixed(2)},${p[2].toFixed(2)}` : null;
  };

  const viewNow = () => {
    const w = world.current;
    if (!w) return null;
    const to3 = (v: THREE.Vector3) => v.toArray().map((x) => Math.round(x * 1000) / 1000) as [number, number, number];
    return { mode, camera: { t: to3(w.camera.position), target: to3(walker.current?.ahead() ?? w.controls.target) },
             record: picked ? { uid: picked.uid, name: picked.name || picked.key || "" } : null };
  };

  // Layers on and off.
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    for (const s of SHOWN) w.groups[s.id].visible = on.has(s.id);
    // Cut about the floor each stands on, not about the ground.
    for (const g of w.groups.walls.children) g.scale.y = lowWalls ? LOW_WALLS : 1;
  }, [on, lowWalls, model, image.data, detailed]);

  // The selection and the relations drawn.
  useEffect(() => {
    const w = world.current;
    if (!w || !model) return;
    const o = picked ? w.byUid.get(picked.uid) : undefined;
    w.scene.updateMatrixWorld(true); // the selection is measured where things stand, also before the first frame
    w.select.visible = !!o && selected.outline !== false;
    if (o) w.select.setFromObject(o);
    w.glow.visible = w.mark.visible = false;
    if (o) {
      const area = !!picked?.area;
      const box = new THREE.Box3().setFromObject(o);
      const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
      if (!area) {
        w.glow.scale.set(size.x + 0.2, size.y + 0.2, size.z + 0.2);
        w.glow.position.copy(centre);
        w.glow.visible = !touring;
      }
      const big = Math.max(1, Math.min(4, Math.max(size.x, size.z) / 1.5));
      w.mark.scale.setScalar(big);
      w.mark.position.set(centre.x, (area ? box.min.y + 3 : box.max.y) + 0.35 * big, centre.z);
      w.mark.visible = selected.pin !== false;
    }
    const at = model.anchors;
    drawRelations(w.relations, !relationsOn ? [] : drawnRelations(model, chosen, picked?.uid ?? null, onlySelected).flatMap((r) => {
      const a = at.get(r.from), b = at.get(r.to);
      return a && b ? [{ a: arc(a, b), type: builtIn(r.type), colour: r.colour,
                         says: `${model.names.get(r.from) ?? "?"} ${builtIn(r.type)} ${model.names.get(r.to) ?? "?"}` }] : [];
    }));
  }, [picked, relationsOn, chosen, onlySelected, model, image.data, arrived, detailed, touring]); // eslint-disable-line react-hooks/exhaustive-deps

  // What stands out: the selection, what is related to it, what is pointed at, what was searched for, and on request
  // what is not known to stand exactly there. A room pointed at is only named: the pointer is always over one.
  const pointed = hover && !world.current?.byUid.get(hover.uid)?.userData.area && !moving ? hover.uid : null;
  useEffect(() => {
    const w = world.current;
    if (!w || !model) return;
    const related = new Set<string>();
    if (picked) {
      for (const r of model.relations) {
        if (r.from === picked.uid) related.add(r.to);
        else if (r.to === picked.uid) related.add(r.from);
      }
    }
    // On a tour the things themselves are looked at: what a stop is about keeps its colours, in its outline and under its pin.
    w.marks.set({ selected: picked && !touring ? [picked.uid] : [], related: touring ? [] : related, hovered: pointed ? [pointed] : [],
                  search_hit: lit.length ? lit : touring ? [] : found.map((r) => r.uid), uncertain: unsureOn ? unsure.keys() : [],
                  restricted_area: restrictedOn ? states.restricted.keys() : [], position_empty: states.empty }, levels);
  }, [lit.join(), picked, pointed, found, unsureOn, unsure, restrictedOn, states, levels, on, model, image.data, arrived, detailed, touring]);
  useEffect(() => { world.current?.badges.follow(ticketsOn); }, [ticketsOn, on, moving, model, image.data, detailed]);

  useEffect(() => { world.current?.names.set(picked && !picked.area ? picked.uid : null, near && !touring); },
    [picked, near, touring, on, moving, model, image.data, arrived, detailed]);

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
    w.marks.follow();
  }, [moving, model, picked, detailed]);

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
      for (const k of ["asset-indoors", "asset-location", "asset-history", "plan-layers", "relations", "hub-asset"]) queryClient.invalidateQueries({ queryKey: [k] });
    },
  });

  if (q.isLoading) return <p className="p-6 text-sm text-slate-500">{tr("Loading the plan…")}</p>;
  if (q.isError || !model) return (
    <p className="p-6 text-sm text-red-600">{tr("The plan could not be loaded.")}{" "}
      <button type="button" onClick={() => q.refetch()} className="underline">{tr("Try again")}</button></p>
  );

  // Going to a record found: selected, its layer shown.
  const goTo = (id: string) => {
    const w = world.current, o = w?.byUid.get(id);
    if (!w || !o) return;
    for (let g: THREE.Object3D | null = o; g; g = g.parent) {
      const layer = SHOWN.find((s) => w.groups[s.id] === g);
      if (layer && !on.has(layer.id)) setOn(new Set([...on, layer.id]));
    }
    setCrowd(null);
    setPicked(o.userData as Picked);
    w.fly(o);
  };
  // Enter goes to the first, and again to the next.
  const next = () => {
    if (found.length) goTo(found[(found.findIndex((r) => r.uid === picked?.uid) + 1) % found.length].uid);
  };
  const mine = picked ? model.relations.filter((r) => r.from === picked.uid || r.to === picked.uid) : [];
  const toggle = <T,>(set: Set<T>, x: T) => { const n = new Set(set); if (n.has(x)) n.delete(x); else n.add(x); return n; };
  const press = (x: NonNullable<typeof open>) => { setOpen(open === x ? null : x); if (narrow()) { setPicked(null); setCrowd(null); } };
  const plan = plans.data?.find((p) => p.uid === uid);
  const floors = plan ? plans.data!.filter((p) => p.place.uid === plan.place.uid) : [];
  const floorOf = (p: { name: string; level: { name: string } | null }) => (
    !p.level ? p.name : floors.filter((x) => x.level?.name === p.level!.name).length > 1 ? `${p.level.name} · ${p.name}` : p.level.name);
  const hasTours = rights.can_modify || !!tours.data?.length;
  const canAsk = !!ai.data?.validated && !!ai.data?.enabled;
  const how = embedded ? tr("One finger turns, two fingers zoom and move. Tap something to see what it is.")
    : tr("Drag to turn, scroll to zoom where you point, right-drag to move, double-click to go to something.");
  const modes = [["orbit", tr("Orbit")], ["walk", tr("Walk")], ["fly", tr("Fly")]] as const;
  // On a narrow screen a panel lies across the bottom, over the buttons' row; else it stands above its button.
  const panel = `absolute inset-x-2 bottom-16 z-20 max-h-[55%] overflow-y-auto sm:inset-x-auto sm:left-3 sm:w-80 sm:max-h-[calc(100%-9rem)] rounded-lg shadow-lg`;

  return (
    <div className={`${full || embedded ? "fixed inset-0 z-40" : "relative h-full min-h-[24rem]"} overflow-hidden bg-[#eef2f7]`}>
      <div ref={host} className={`absolute inset-0 overflow-hidden ${moving ? "cursor-crosshair ring-2 ring-inset ring-amber-400" : ""}`}
           role="img" aria-label={tr("3D view of {name}", { name: model.name })} />
      {hover && (
        <div className="pointer-events-none absolute z-10 rounded bg-slate-900/85 px-2 py-0.5 text-xs text-white"
             style={{ left: hover.x + 12, top: hover.y + 12 }}>{hover.text}</div>
      )}

      {/* Where one is. */}
      <div className={`absolute left-2 top-2 ${open === "floors" ? "z-30" : "z-10"} max-w-[calc(100%-1rem)] sm:left-3 sm:top-3 sm:max-w-[45%]`}>
        <div className={`${onTop} flex w-fit max-w-full items-center gap-1 px-3 py-2 text-sm`}>
          {!embedded && <Link to={`/plans/${model.uid}`} aria-label={tr("Back to the plan")} title={tr("Back to the plan")} className="-ml-1 rounded px-1 text-slate-700 hover:bg-slate-100">←</Link>}
          <h1 className="min-w-0 truncate text-slate-900">
            {plan ? <><b className="font-semibold">{plan.place.name}</b>{" · "}{floorOf(plan)}</> : <b className="font-semibold">{model.name}</b>}
            <span className="sr-only"> · 3D</span>
          </h1>
          {floors.length > 1 && (
            <button type="button" aria-expanded={open === "floors"} aria-label={tr("Other floors")} title={tr("Other floors")} onClick={() => press("floors")}
                    className="shrink-0 rounded px-1 text-slate-700 hover:bg-slate-100">▾</button>
          )}
        </div>
        {open === "floors" && (
          <ul aria-label={tr("Floors")} className={`${onTop} mt-1 max-h-72 overflow-y-auto py-1 text-sm`}>
            {floors.map((p) => (
              <li key={p.uid}><Link to={`/plans/${p.uid}/3d`} aria-current={p.uid === uid ? "page" : undefined} onClick={() => setOpen(null)}
                className={`block px-3 py-1.5 hover:bg-slate-50 ${p.uid === uid ? "font-semibold text-slate-900" : "text-indigo-700"}`}>{floorOf(p)}</Link></li>
            ))}
          </ul>
        )}
        {/* Under the search box where it takes the whole width. */}
        <div className="max-sm:mt-14">
        {model.scaleFrom && <p className={`${onTop} mt-1 px-3 py-1 text-xs text-amber-800`}>{model.scaleFrom === "beamline" ? tr("The plan is not placed on the map: its scale is estimated from the elements' positions along the beam.") : tr("The plan is not placed on the map: its scale is assumed.")}</p>}
        {hint && mode === "orbit" && !touring && <p className="mt-1 hidden w-fit rounded-lg bg-slate-900/85 px-3 py-1.5 text-xs text-white sm:block">{how}</p>}
        {mode !== "orbit" && (
          <div className="mt-1 w-fit max-w-xs rounded-lg bg-slate-900/85 p-2 text-xs text-white">
            <p className={touring ? "hidden" : "hidden sm:block"}>{mode === "fly" ? tr("Drag to look, arrows or W A S D to go, Q and E down and up, Shift faster.") : tr("Drag to look, arrows or W A S D to go, Shift faster.")}</p>
            <div className="flex gap-1 sm:mt-1">
              {([["←", tr("Left"), [-1, 0, 0]], ["↑", tr("Ahead"), [0, 0, 1]], ["↓", tr("Back"), [0, 0, -1]], ["→", tr("Right"), [1, 0, 0]]] as [string, string, [number, number, number]][]).map(([sign, name, way]) => (
                <button key={name} type="button" aria-label={name} className="h-8 w-8 touch-none select-none rounded bg-white/15 hover:bg-white/25"
                        onPointerDown={() => walker.current?.hold(way)} onPointerUp={() => walker.current?.hold(null)}
                        onPointerLeave={() => walker.current?.hold(null)} onPointerCancel={() => walker.current?.hold(null)}>{sign}</button>
              ))}
            </div>
          </div>
        )}
        </div>
      </div>

      {/* Finding something, and what is selected. */}
      <div className="pointer-events-none absolute inset-x-2 bottom-16 top-14 z-10 flex flex-col justify-between gap-2 sm:inset-x-auto sm:right-3 sm:top-3 sm:w-80 sm:justify-start">
        <div className="flex shrink-0 justify-end gap-2">
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") next(); }}
                 placeholder={tr("Find on this plan")} aria-label={tr("Find on this plan")}
                 className={`${onTop} pointer-events-auto min-w-0 flex-1 px-3 py-2 text-sm`} />
          {ar && <Link to={`/plans/${model.uid}/ar`} className={`${bar} pointer-events-auto`}>{tr("Try in AR")}</Link>}
          {!embedded && <button type="button" aria-pressed={full} aria-label={full ? tr("Leave full screen") : tr("Full screen")} title={full ? tr("Leave full screen") : tr("Full screen")}
                                onClick={() => wide(!full)} className={`${bar} pointer-events-auto`}><svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d={full ? "M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" : "M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"} /></svg></button>}
        </div>
        <div className={`min-h-0 space-y-2 overflow-y-auto text-sm ${open ? "max-sm:hidden" : ""} [&>*]:pointer-events-auto [&>*]:shadow-lg max-sm:max-h-[60%]`}>
          {text.trim().length > 1 && (
            <section aria-label={tr("Found")} className="rounded-lg border border-slate-200 bg-white p-3 text-xs">
              <p className="text-slate-600" role="status">{found.length ? tr("{n} found on this plan", { n: found.length }) : tr("Nothing on this plan matches.")}</p>
              <ul className="mt-1 space-y-0.5">
                {found.slice(0, LISTED).map((r) => (
                  <li key={r.uid}>
                    <button type="button" onClick={() => goTo(r.uid)} aria-current={picked?.uid === r.uid || undefined}
                            className={`text-left text-indigo-700 hover:underline ${picked?.uid === r.uid ? "font-semibold" : ""}`}>{r.key || r.name}</button>
                    <span className="text-slate-500">{r.key && r.name && r.name !== r.key ? ` ${r.name}` : ""} · {builtIn(r.type ?? "")}</span>
                  </li>
                ))}
              </ul>
              {found.length > LISTED && <p className="mt-1 text-slate-500">{tr("and {n} more, outlined on the plan.", { n: found.length - LISTED })}</p>}
            </section>
          )}
          <RoutePanel route={route} planUid={uid} view="/3d" here={standing} onWalk={walkIt} />
          {crowd && (
            <section aria-label={tr("Open tickets close together")} className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="flex items-start gap-2">
                <h2 className="font-semibold text-slate-900">{tr("Open tickets close together")}</h2>
                <button type="button" aria-label={tr("Close")} onClick={() => setCrowd(null)} className="ml-auto rounded px-1 text-slate-600 hover:bg-slate-100">✕</button>
              </div>
              <ul className="mt-1 space-y-1">
                {crowd.map((id) => {
                  const r = world.current?.byUid.get(id)?.userData as Picked | undefined;
                  return r && <li key={id} className="flex items-baseline gap-2"><button type="button" onClick={() => goTo(id)} className="text-left text-indigo-700 hover:underline">{r.name || r.key}</button>
                    <span className="ml-auto shrink-0 text-xs text-red-700">{trn(tickets.get(id)?.length ?? 0, "{n} open ticket", "{n} open tickets")}</span></li>;
                })}
              </ul>
            </section>
          )}
          {/* What a stop is about is said by the tour itself. */}
          {picked && !(here && !shown && picked.uid === here.record_uid) && (
            <section aria-label={tr("Selected")} className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="flex items-start gap-2">
                <h2 className="min-w-0 break-words font-semibold text-slate-900">{picked.name || picked.key}</h2>
                <button type="button" aria-label={tr("Close")} onClick={() => setPicked(null)} className="ml-auto rounded px-1 text-slate-600 hover:bg-slate-100">✕</button>
              </div>
              <p className="text-xs text-slate-500">{picked.name && picked.key && picked.name !== picked.key ? `${picked.key} · ` : ""}{builtIn(picked.type)}</p>
              {unsure.has(picked.uid) && <p className="mt-1 text-xs text-amber-700">{tr("Its place on the plan is known to about {unsure} m.", { unsure: unsure.get(picked.uid) })}</p>}
              {states.restricted.has(picked.uid) && <p className="mt-1 text-xs font-medium text-red-700">{entryRule(states.restricted.get(picked.uid)!)}.</p>}
              {states.empty.has(picked.uid) && <p className="mt-1 text-xs text-slate-600">{tr("Nothing is installed here now.")}</p>}
              {tickets.has(picked.uid) && (
                <div className="mt-2 text-xs">
                  <p className="font-medium text-red-700">{trn(tickets.get(picked.uid)!.length, "{n} open ticket", "{n} open tickets")}</p>
                  <ul aria-label={tr("Open tickets")} className="mt-0.5 space-y-0.5">
                    {tickets.get(picked.uid)!.map((t) => (
                      <li key={t.uid}><Link to={`/tickets/${t.uid}`} className="text-red-700 hover:underline">{t.key || tr("Ticket")}</Link>
                        <span className="text-slate-600"> {t.title}</span></li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="mt-2 flex flex-col items-start gap-1.5 text-sm text-indigo-700">
                <Link to={`/assets/${picked.uid}`} className="hover:underline">{tr("Open the record")}</Link>
                {picked.rack && <button type="button" onClick={() => navigate(`/racks/${picked.uid}`)} className="hover:underline">{tr("Open the rack")}</button>}
                {picked.inRack && <button type="button" onClick={() => navigate(`/racks/${picked.inRack}?unit=${picked.uid}`)} className="hover:underline">{tr("Open it in its rack")}</button>}
                <button type="button" onClick={() => route.set({ to: picked.uid, from: null, at: null })} className="hover:underline">{tr("How do I get there?")}</button>
              </div>
              {mine.length > 0 && (
                <details className="mt-1.5" open={relationsOn} onToggle={(e) => { const to = e.currentTarget.open; if (to !== relationsOn) setRelationsOn(to); }}>
                  <summary className="cursor-pointer text-indigo-700">{tr("What it is connected to")} <span className="text-xs text-slate-500">({mine.length})</span></summary>
                  <ul className="mt-1 space-y-0.5 text-xs text-slate-700">
                    {mine.map((r, k) => {
                      const outbound = r.from === picked.uid, other = outbound ? r.to : r.from;
                      return (
                        <li key={k}>
                          <span aria-hidden="true" className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: r.colour }} />
                          <Connection relation={r.type} outbound={outbound} other={<button type="button" onClick={() => goTo(other)} className="font-medium hover:underline">{model.called.get(other) ?? "?"}</button>} />
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
              {(() => {
                const item = placeOf(picked.uid);
                if (!item || !rights.can_modify) return null;
                if (item.onPlan) return <p className="mt-2 text-xs text-slate-500"><Tr text="It is placed on the plan <b/>: move it there." tags={{ b: () => <b>{item.onPlan}</b> }} /></p>;
                if (!item.may) return null;
                if (!moving || moving.uid !== picked.uid) {
                  return <button type="button" onClick={() => { save.reset(); setMoving({ uid: picked.uid, x: item.x, y: item.y, rotation: item.rotation }); }}
                                 className="mt-2 block rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50">{tr("Move it")}</button>;
                }
                return (
                  <div className="mt-2 space-y-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs" aria-label={tr("Moving it")}>
                    <p className="text-slate-700">{tr("Click the floor where it goes; turn it to face the right way.")}</p>
                    <div className="flex items-center gap-1">
                      <button type="button" aria-label={tr("Turn left 15°")} onClick={() => setMoving({ ...moving, rotation: turned(moving.rotation, -15) })}
                              className="rounded border border-slate-300 bg-white px-2 py-0.5">↺ 15°</button>
                      <button type="button" aria-label={tr("Turn right 15°")} onClick={() => setMoving({ ...moving, rotation: turned(moving.rotation, 15) })}
                              className="rounded border border-slate-300 bg-white px-2 py-0.5">↻ 15°</button>
                      <button type="button" aria-label={tr("Turn half round")} onClick={() => setMoving({ ...moving, rotation: turned(moving.rotation, 180) })}
                              className="rounded border border-slate-300 bg-white px-2 py-0.5">180°</button>
                      <span className="ml-1 text-slate-600">{tr("facing {rotation}°", { rotation: moving.rotation })}</span>
                    </div>
                    <p className="text-slate-500">{tr("At {Math}, {Math2} px of the plan.", { Math: Math.round(moving.x), Math2: Math.round(moving.y) })}</p>
                    {save.isError && <p className="text-rose-700">{(save.error as Error).message}</p>}
                    <div className="flex gap-2">
                      <button type="button" disabled={save.isPending} onClick={() => save.mutate(moving)}
                              className="rounded bg-slate-900 px-2 py-1 text-white disabled:opacity-50">{save.isPending ? tr("Saving…") : tr("Save")}</button>
                      <button type="button" onClick={() => setMoving(null)} className="text-slate-600 underline">{tr("Cancel")}</button>
                    </div>
                  </div>
                );
              })()}
            </section>
          )}
        </div>
      </div>

      {/* What the buttons below open. The tours and the conversation stay as they are while they are closed. */}
      {open === "show" && (
        <section aria-label={tr("What to show")} className={`${panel} border border-slate-200 bg-white p-3`}>
          <Part title={tr("What is drawn")}>
            {SHOWN.filter((x) => x.id !== "walls" || hasWalls).map((x) => <Tick key={x.id} on={on.has(x.id)} set={() => setOn(toggle(on, x.id))} label={x.label} />)}
          </Part>
          <Part title={tr("What is said about it")}>
            {openTickets > 0 && <Tick on={ticketsOn} set={() => setTicketsOn(!ticketsOn)} label={tr("Open tickets")} n={openTickets} />}
            <Tick on={near} set={() => setNear(!near)} label={tr("Names of what is near")} />
            {states.restricted.size > 0 && <Tick on={restrictedOn} label={tr("Restricted areas")} n={states.restricted.size} hint={tr("Tints the rooms and zones that are not entered freely.")}
              set={() => { if (!restrictedOn) setOn(new Set([...on, "places", "zones"])); setRestrictedOn(!restrictedOn); }} />}
            {unsure.size > 0 && <Tick on={unsureOn} set={() => setUnsureOn(!unsureOn)} label={tr("Approximate positions")} n={unsure.size}
              hint={tr("Thins what is not known to stand within half a metre of where it is drawn.")} />}
            <Tick on={relationsOn} set={() => setRelationsOn(!relationsOn)} label={tr("Connections")} n={model.relations.length} />
            {relationsOn && (
              <div className="ml-5 border-l border-slate-200 pl-2" role="group" aria-label={tr("Kinds of connection")}>
                <Tick on={onlySelected} set={() => setOnlySelected(!onlySelected)} label={tr("only those of the record selected")} />
                {allTypes.map((t) => <Tick key={t} on={chosen.has(t)} set={() => setTypes(toggle(chosen, t))} label={builtIn(t)} colour={model.relations.find((r) => r.type === t)?.colour} />)}
                {allTypes.length === 0 && <p className="text-xs text-slate-500">{tr("No connections between what this plan shows.")}</p>}
              </div>
            )}
          </Part>
          {(doc?.representations.includes("detailed") || (hasWalls && on.has("walls"))) && (
            <Part title={tr("How it is drawn")}>
              {doc?.representations.includes("detailed") && <Tick on={detailed} set={() => setDetailed(!detailed)} label={tr("Detailed shapes")} hint={tr("Things as such ones are usually built, or as plain blocks")} />}
              {hasWalls && on.has("walls") && <Tick on={lowWalls} set={() => setLowWalls(!lowWalls)} label={tr("Low walls")} />}
            </Part>
          )}
        </section>
      )}
      {!tourUid && <div className={`${panel} ${open === "tours" ? "" : "hidden"}`}>
        <TourList planUid={uid} mayEdit={rights.can_modify} onPlay={(t) => { setOpen(null); goStop(t, 0); }} onShow={show} onEditing={setEditing} viewNow={viewNow} /></div>}
      <div className={`${panel} ${open === "ask" && !editing ? "" : "hidden"}`}>
        <GuidePanel touring={!!tourUid} mayEdit={rights.can_modify} onView={guided}
          now={() => ({ plan_uid: uid, mode, camera: viewNow()?.camera ?? null, record_uid: picked?.uid ?? null, tour_uid: tourUid, stop: tourUid ? at + 1 : null })} /></div>
      {open === "help" && (
        <section aria-label={tr("How to move")} className={`${panel} space-y-2 border border-slate-200 bg-white p-3 text-sm text-slate-700 sm:left-1/2 sm:-translate-x-1/2`}>
          <p>{how}</p>
          <p>{tr("Click a rack, a unit, a room or a device to see what it is and how it is related.")}</p>
          {hasWalls && <p>{tr("Walls, doors and windows are read from the drawing; their heights are usual ones unless the floor or the drawing says its own.")}</p>}
        </section>
      )}

      {tour.data && !open && <TourPlayer tour={tour.data} at={at} onStop={(k) => goStop(tour.data, k)}
                                away={!!shown} onReturn={() => { setShown(null); if (here && here.plan_uid === uid) show(here); else goStop(tour.data, at); }}
                                onLeave={() => { setShown(null); navigate(`/plans/${uid}/3d`, { replace: true }); }} />}
      {tour.isError && <p role="alert" className="absolute inset-x-3 bottom-16 z-10 rounded bg-white p-2 text-xs text-red-700">{tr("This tour is not there, or is not for you to see.")}</p>}

      <div className="pointer-events-none absolute inset-x-2 bottom-2 z-20 flex items-center justify-between gap-2 sm:inset-x-3 sm:bottom-3 [&>*]:pointer-events-auto">
        <div className="flex gap-1.5 sm:gap-2">
          {([["show", "☰", tr("Show"), true], ["tours", "▶", tr("Tours"), hasTours && !tourUid], ["ask", "✦", tr("Ask"), canAsk && !editing]] as const).filter((b) => b[3]).map(([id, sign, label]) => (
            <button key={id} type="button" aria-expanded={open === id} aria-label={label} onClick={() => press(id)}
                    className={`${bar} ${open === id ? "ring-2 ring-slate-900" : ""}`}><span aria-hidden="true">{sign}</span><span className="hidden md:inline"> {label}</span></button>
          ))}
        </div>
        <div className={`${onTop} flex overflow-hidden text-xs sm:text-sm`} role="group" aria-label={tr("How to go through it")}>
          {modes.map(([m, label]) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => enter(m)}
                    className={`whitespace-nowrap px-2 py-2 sm:px-3 ${mode === m ? "bg-slate-900 text-white" : "text-slate-800 hover:bg-slate-50"}`}>{label}</button>
          ))}
          <button type="button" onClick={() => world.current?.reset()} aria-label={tr("Reset view")} title={tr("Reset view")} className="border-l border-slate-200 px-2.5 py-2 text-slate-800 hover:bg-slate-50 sm:px-3">⟲</button>
          <button type="button" aria-expanded={open === "help"} onClick={() => press("help")} aria-label={tr("How to move")} title={tr("How to move")} className="border-l border-slate-200 px-2.5 py-2 text-slate-800 hover:bg-slate-50 sm:px-3">?</button>
        </div>
        <span className="hidden w-40 lg:block" />
      </div>
    </div>
  );
}
