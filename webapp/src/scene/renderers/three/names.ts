/**
 * Names over what is near, and over what is selected: a plain label each, laid over the drawing so that it stays sharp.
 * From afar nothing is named but the selection: the plan's own drawing says the rooms. What stands behind a wall is not
 * named.
 */
import * as THREE from "three";
import { namesShown, short, widthOf, type Named } from "../../near";
import type { Picked } from "./adapter";

export interface Names {
  /** Which things are named, now and then; where their names are, on every frame. */
  step: (now: number, w: number, h: number) => void;
  /** `near`: name what is near too, not only what is selected. */
  set: (selected: string | null, near: boolean) => void;
  dispose: () => void;
}

const MOST = 8, EVERY_MS = 200;
/** How near a thing is named: walking one looks along the floor, from above down on it. */
const NEAR = { above: 14, floor: 9 };

export function namesOf(host: HTMLElement, camera: THREE.Camera, byUid: Map<string, THREE.Object3D>, walls: THREE.Object3D | undefined,
                        onFoot: () => boolean,
                        /** Something else stands over it (a badge): its name goes under that. */
                        crowned: (uid: string) => boolean = () => false): Names {
  const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));
  const labels: HTMLElement[] = [];
  let selected: string | null = null, near = true, last = -Infinity, seen = "";
  let now_: { uid: string; at: THREE.Vector3; el: HTMLElement; under: boolean }[] = [];
  const ray = new THREE.Raycaster(), v = new THREE.Vector3();
  const top = (o: THREE.Object3D) => {
    const box = new THREE.Box3().setFromObject(o), c = box.getCenter(new THREE.Vector3());
    return box.isEmpty() ? null : new THREE.Vector3(c.x, box.max.y + 0.08, c.z);
  };
  const onScreen = (at: THREE.Vector3, w: number, h: number) => {
    v.copy(at).project(camera);
    return v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1 ? { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h } : null;
  };
  const hidden = (at: THREE.Vector3) => {
    if (!walls || !shown(walls)) return false;
    const way = at.clone().sub(camera.position), far = way.length();
    ray.set(camera.position, way.normalize());
    ray.far = far;
    return ray.intersectObject(walls, true).length > 0;
  };
  const choose = (w: number, h: number) => {
    const reach = onFoot() ? NEAR.floor : NEAR.above;
    const all: (Named & { at: THREE.Vector3 })[] = [];
    for (const [uid, o] of byUid) {
      const is = o.userData as Picked;
      if (uid !== selected && (!near || is.area || is.inRack)) continue;
      const far = o.getWorldPosition(v).distanceTo(camera.position);
      if (uid !== selected && far > reach) continue;
      if (!shown(o)) continue;
      const at = is.area ? null : top(o), p = at && onScreen(at, w, h);
      const text = short(is.name || is.key || ""), half = widthOf(text) / 2;
      // Whole or not at all: half a name at the edge says nothing.
      if (at && p && text && p.x > half && p.x < w - half && p.y > 24) all.push({ uid, text, far, at, ...p });
    }
    const picked = namesShown(all, MOST, selected, (n) => hidden(n.at));
    while (labels.length < picked.length) {
      const el = document.createElement("div");
      el.className = "pointer-events-none absolute left-0 top-0 whitespace-nowrap rounded px-1.5 py-0.5 text-xs text-white";
      host.appendChild(el);
      labels.push(el);
    }
    labels.forEach((el, k) => {
      const n = picked[k];
      el.style.display = n ? "" : "none";
      if (!n) return;
      if (el.textContent !== n.text) el.textContent = n.text;
      el.style.background = n.uid === selected ? "#c2410c" : "rgba(15,23,42,.8)";
    });
    now_ = picked.map((n, k) => ({ uid: n.uid, at: n.at, el: labels[k], under: crowned(n.uid) }));
  };
  return {
    set: (s, n) => { selected = s; near = n; last = -Infinity; seen = ""; },
    step: (now, w, h) => {
      if (now - last > EVERY_MS) {
        last = now;
        const view = [...camera.matrixWorld.elements, w, h].map((x) => x.toFixed(2)).join();
        if (view !== seen) { seen = view; choose(w, h); }
      }
      for (const { at, el, under } of now_) {
        const p = onScreen(at, w, h);
        el.style.visibility = p ? "" : "hidden";
        if (p) el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, ${under ? "3px" : "-100%"})`;
      }
    },
    dispose: () => { labels.forEach((el) => el.remove()); now_ = []; },
  };
}
