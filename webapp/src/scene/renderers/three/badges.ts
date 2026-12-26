/**
 * Badges over records with open tickets (docs/3d-architecture.md §5.5 `incidents`, §7.2 `has_open_ticket`): a disc
 * with their number, the same size however far the view is, seen through what stands in front of it. A click on it
 * selects the record. Badges that would lie over one another are one, with the sum of their numbers, which comes apart
 * as one goes nearer.
 */
import * as THREE from "three";
import { together } from "../../near";

export interface Badges {
  /** What the pointer can pick: a badge carries its record's picking data. */
  sprites: THREE.Sprite[];
  /** Whether a badge stands over this record now. */
  over: (uid: string) => boolean;
  /** Those over one another as one, for this view, `h` pixels high; its `userData.together` says whose they are. */
  group: (camera: THREE.PerspectiveCamera, w: number, h: number) => void;
  /** Puts each over its record as it stands now, and hides those whose record is hidden; `on`: any at all. */
  follow: (on: boolean) => void;
  dispose: () => void;
}

const SIZE = 0.045;   // of the view's height, until it is known
const ACROSS = 32;     // pixels, once it is

/** A disc with a number, drawn once per number; plain where no canvas can be drawn on. */
function texture(text: string, colour: string): THREE.Texture | null {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d");
  if (!x) return null;
  x.beginPath();
  x.arc(32, 32, 28, 0, 2 * Math.PI);
  x.fillStyle = colour;
  x.fill();
  x.lineWidth = 5;
  x.strokeStyle = "#ffffff";
  x.stroke();
  x.fillStyle = "#ffffff";
  x.font = `bold ${text.length > 2 ? 24 : 34}px sans-serif`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillText(text, 32, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function badgesOf(scene: THREE.Object3D, byUid: Map<string, THREE.Object3D>, counts: Map<string, number>,
                         colour = "#dc2626"): Badges {
  const mats = new Map<string, THREE.SpriteMaterial>();
  const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));
  const all: { sprite: THREE.Sprite; of: THREE.Object3D; uid: string; n: number; on: boolean; at: THREE.Vector3 }[] = [];
  const material = (n: number) => {
    const text = n > 99 ? "99+" : String(n);
    let m = mats.get(text);
    if (!m) {
      const map = texture(text, colour);
      m = new THREE.SpriteMaterial({ map, color: map ? "#ffffff" : colour, sizeAttenuation: false, depthTest: false, transparent: true });
      mats.set(text, m);
    }
    return m;
  };
  let seen = "";      // the view the badges were last grouped for
  for (const [uid, n] of counts) {
    const of = byUid.get(uid);
    if (!of || n < 1) continue;
    const sprite = new THREE.Sprite(material(n));
    sprite.name = `badge:${uid}`;
    sprite.center.set(0.5, 0);                    // stands on its point, over the record
    sprite.scale.setScalar(SIZE);
    sprite.renderOrder = 10;
    sprite.userData = { ...of.userData, badge: true };
    scene.add(sprite);
    all.push({ sprite, of, uid, n, on: false, at: new THREE.Vector3() });
  }
  const byRecord = new Map(all.map((b) => [b.uid, b]));
  return {
    sprites: all.map((b) => b.sprite),
    over: (uid) => !!byRecord.get(uid)?.sprite.visible,
    follow: (on) => {
      scene.updateMatrixWorld(true);
      seen = "";
      for (const b of all) {
        b.sprite.visible = b.on = on && shown(b.of);
        delete b.sprite.userData.together;
        b.sprite.material = material(b.n);
        if (!b.on) continue;
        const box = new THREE.Box3().setFromObject(b.of), c = box.getCenter(new THREE.Vector3());
        b.at.set(c.x, box.max.y + 0.1, c.z);
        b.sprite.position.copy(b.at);
      }
    },
    group: (camera, w, h) => {
      const view = [...camera.matrixWorld.elements, camera.aspect, w, h].map((x) => x.toFixed(3)).join();
      if (view === seen) return;
      seen = view;
      const on = all.filter((b) => b.on), v = new THREE.Vector3();
      const at = on.map((b) => {
        v.copy(b.at).project(camera);
        // Behind the eye: apart from all others, where it is not seen.
        return v.z > 1 ? { x: Infinity, y: Infinity } : { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
      });
      const size = (2 * ACROSS * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / h;
      for (const b of on) b.sprite.scale.setScalar(size);
      for (const group of together(at, ACROSS * 0.9)) {
        const first = on[group[0]], n = group.reduce((m, k) => m + on[k].n, 0);
        group.slice(1).forEach((k) => { on[k].sprite.visible = false; });
        first.sprite.visible = true;
        first.sprite.material = material(n);
        first.sprite.position.set(0, 0, 0);
        group.forEach((k) => first.sprite.position.addScaledVector(on[k].at, 1 / group.length));
        if (group.length > 1) first.sprite.userData.together = group.map((k) => on[k].uid);
        else delete first.sprite.userData.together;
      }
    },
    dispose: () => {
      for (const { sprite } of all) scene.remove(sprite);
      for (const m of mats.values()) { m.map?.dispose(); m.dispose(); }
    },
  };
}
