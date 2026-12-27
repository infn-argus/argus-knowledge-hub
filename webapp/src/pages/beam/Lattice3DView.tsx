import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { elements3d, pipeLine, turnOfYaw } from "../../lib/lattice3d";
import { BEAM_Y, elementParts } from "../../lib/scene3d";
import type { Placed } from "./LatticeViews";
import { tr, word } from "../../i18n";

/** The beam path in 3D, from the beam model alone: the survey of its lengths and bends (or its dataset's
 *  geometry), each element as the simple shape of its kind, as long as it is, the beam pipe along the centre line,
 *  dipoles where the line bends. Drag to turn, scroll to zoom, right-drag to move; a click selects an element. */
export default function Lattice3DView({ placed, selected, onPick }: {
  placed: Placed[]; selected: string | null; onPick: (uid: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ text: string; x: number; y: number } | null>(null);
  const world = useRef<{ byUid: Map<string, THREE.Object3D>; select: THREE.BoxHelper } | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;

  useEffect(() => {
    const el = host.current;
    if (!el || placed.length === 0) return;
    const W = el.clientWidth || 800, H = el.clientHeight || 500;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W, H);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#eef2f7");
    scene.add(new THREE.HemisphereLight("#ffffff", "#94a3b8", 1.6));
    const sun = new THREE.DirectionalLight("#ffffff", 1.3);
    sun.position.set(20, 40, 10);
    scene.add(sun);

    const items = elements3d(placed);
    const line = pipeLine(placed);
    const box = new THREE.Box3();
    line.forEach((p) => box.expandByPoint(new THREE.Vector3(...p)));
    items.forEach((i) => box.expandByPoint(new THREE.Vector3(...i.at)));
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    const span = Math.max(size.x, size.z, 4);
    const floor = new THREE.GridHelper(Math.ceil(span * 1.3), Math.ceil(span * 1.3), "#94a3b8", "#cbd5e1");
    floor.position.set(centre.x, Math.min(0, box.min.y - BEAM_Y), centre.z);     // under the lowest part of the line
    scene.add(floor);

    const byUid = new Map<string, THREE.Object3D>();
    const pickable: THREE.Object3D[] = [];
    for (const i of items) {
      const g = new THREE.Group();
      g.position.set(...i.at);
      g.rotation.set(i.pitch, turnOfYaw(i.yaw), 0, "YXZ");
      for (const pt of elementParts(i.shape, i.length)) {
        const geo = pt.round ? new THREE.CylinderGeometry(pt.w / 2, pt.w / 2, pt.d, 24) : new THREE.BoxGeometry(pt.w, pt.h, pt.d);
        if (pt.round) geo.rotateX(Math.PI / 2);
        const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: pt.colour, transparent: pt.opacity != null, opacity: pt.opacity ?? 1 }));
        m.position.set(pt.x, pt.y - BEAM_Y, pt.z);       // about the beam, where it tilts
        m.userData = { uid: i.uid, text: `${i.key || i.name} · ${word(i.kind)}` };
        pickable.push(m);
        g.add(m);
      }
      byUid.set(i.uid, g);
      scene.add(g);
    }
    // The beam pipe along the centre line, through drifts and dipole arcs.
    const path = new THREE.CurvePath<THREE.Vector3>();
    for (let k = 1; k < line.length; k++) {
      const a = new THREE.Vector3(...line[k - 1]), b = new THREE.Vector3(...line[k]);
      if (a.distanceTo(b) > 1e-4) path.add(new THREE.LineCurve3(a, b));
    }
    if (path.curves.length) {
      scene.add(new THREE.Mesh(new THREE.TubeGeometry(path, Math.max(16, path.curves.length * 2), 0.025, 8, false),
        new THREE.MeshLambertMaterial({ color: "#94a3b8" })));
    }
    const select = new THREE.BoxHelper(new THREE.Object3D(), "#f59e0b");
    select.visible = false;
    scene.add(select);
    world.current = { byUid, select };

    const camera = new THREE.PerspectiveCamera(45, W / H, 0.05, 5000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.zoomToCursor = true;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    // The whole line in view, whatever the shape of the window: the distance at which its extent fits the horizontal
    // field (and its depth the vertical one), seen from the side and a little above.
    const half = THREE.MathUtils.degToRad(camera.fov / 2);
    const across = (Math.max(size.x, size.z) / 2) / (Math.tan(half) * camera.aspect);
    const deep = (Math.min(size.x, size.z) / 2 + 1) / Math.tan(half);
    const dist = 1.1 * Math.max(across, deep, 3);
    controls.target.copy(centre).setY(1);
    const side = size.x >= size.z ? new THREE.Vector3(0, 0.45, 1) : new THREE.Vector3(1, 0.45, 0);
    camera.position.copy(controls.target).add(side.normalize().multiplyScalar(dist));
    controls.update();

    const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
    const hit = (ev: MouseEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(pointer, camera);
      return ray.intersectObjects(pickable, false)[0];
    };
    let down: [number, number] | null = null;
    const onDown = (e: PointerEvent) => { down = [e.clientX, e.clientY]; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const h = hit(e);
      if (h) pick.current(h.object.userData.uid);
    };
    const onMove = (e: PointerEvent) => {
      const h = hit(e), r = el.getBoundingClientRect();
      setHover(h ? { text: h.object.userData.text, x: e.clientX - r.left, y: e.clientY - r.top } : null);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointermove", onMove);
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    ro.observe(el);
    let alive = true;
    const loop = () => {
      if (!alive) return;
      controls.update();
      renderer.render(scene, camera);
      requestAnimationFrame(loop);
    };
    loop();
    return () => {
      alive = false;
      ro.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
      });
      renderer.dispose();
      el.removeChild(renderer.domElement);
      world.current = null;
    };
  }, [placed]);

  useEffect(() => {
    const w = world.current;
    if (!w) return;
    const o = selected ? w.byUid.get(selected) : undefined;
    w.select.visible = !!o;
    if (o) w.select.setFromObject(o);
  }, [selected, placed]);

  return (
    <div className="relative h-full min-h-[24rem] w-full" ref={host} aria-label={tr("The beam path in 3D")}>
      {hover && (
        <div className="pointer-events-none absolute rounded bg-slate-900/90 px-2 py-1 text-xs text-white"
             style={{ left: hover.x + 12, top: hover.y + 12 }}>{hover.text}</div>
      )}
      <p className="pointer-events-none absolute bottom-2 left-2 rounded bg-white/80 px-2 py-1 text-xs text-slate-500">
        {tr("Drag to turn")}{" · "}{tr("scroll to zoom")}{" · "}{tr("right-drag to move")}{" · "}{tr("click an element")}
      </p>
    </div>
  );
}
