/**
 * Badges over records with open tickets (docs/3d-architecture.md §5.5 `incidents`, §7.2 `has_open_ticket`): a disc
 * with their number, the same size however far the view is, seen through what stands in front of it. A click on it
 * selects the record.
 */
import * as THREE from "three";

export interface Badges {
  /** What the pointer can pick: a badge carries its record's picking data. */
  sprites: THREE.Sprite[];
  /** Puts each over its record as it stands now, and hides those whose record is hidden; `on`: any at all. */
  follow: (on: boolean) => void;
  dispose: () => void;
}

const SIZE = 0.045;   // of the view's height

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
  const all: { sprite: THREE.Sprite; of: THREE.Object3D }[] = [];
  for (const [uid, n] of counts) {
    const of = byUid.get(uid);
    if (!of || n < 1) continue;
    const text = n > 99 ? "99+" : String(n);
    let m = mats.get(text);
    if (!m) {
      const map = texture(text, colour);
      m = new THREE.SpriteMaterial({ map, color: map ? "#ffffff" : colour, sizeAttenuation: false, depthTest: false, transparent: true });
      mats.set(text, m);
    }
    const sprite = new THREE.Sprite(m);
    sprite.name = `badge:${uid}`;
    sprite.center.set(0.5, 0);                    // stands on its point, over the record
    sprite.scale.setScalar(SIZE);
    sprite.renderOrder = 10;
    sprite.userData = { ...of.userData, badge: true };
    scene.add(sprite);
    all.push({ sprite, of });
  }
  return {
    sprites: all.map((b) => b.sprite),
    follow: (on) => {
      scene.updateMatrixWorld(true);
      for (const { sprite, of } of all) {
        sprite.visible = on && shown(of);
        if (!sprite.visible) continue;
        const box = new THREE.Box3().setFromObject(of), c = box.getCenter(new THREE.Vector3());
        sprite.position.set(c.x, box.max.y + 0.1, c.z);
      }
    },
    dispose: () => {
      for (const { sprite } of all) scene.remove(sprite);
      for (const m of mats.values()) { m.map?.dispose(); m.dispose(); }
    },
  };
}
