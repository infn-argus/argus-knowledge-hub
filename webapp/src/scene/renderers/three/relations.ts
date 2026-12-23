/** The relations drawn between records: an arc in the colour of its type, with what it says on it. An arc joins two
 *  records and is not the way a cable goes. */
import * as THREE from "three";

/** With more than these the labels would cover the scene: each is then told when pointed at. */
export const LABELLED = 12;
const HEIGHT = 0.032;   // of the view's height

export interface Drawn { a: [number, number, number][]; type: string; colour: string; says: string }

/** The word on a plate of the relation's colour; none where no canvas can be drawn on. */
function label(text: string, colour: string): THREE.Sprite | null {
  const c = document.createElement("canvas"), x = c.getContext("2d");
  if (!x) return null;
  const font = "600 34px sans-serif";
  x.font = font;
  c.width = Math.ceil(x.measureText(text).width) + 36;
  c.height = 56;
  x.font = font;                                    // a canvas given a size forgets it
  x.fillStyle = "#ffffff";
  x.strokeStyle = colour;
  x.lineWidth = 5;
  x.beginPath();
  x.roundRect(3, 3, c.width - 6, c.height - 6, 14);
  x.fill();
  x.stroke();
  x.fillStyle = "#0f172a";
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillText(text, c.width / 2, c.height / 2 + 2);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, sizeAttenuation: false, depthTest: false, transparent: true }));
  s.scale.set((HEIGHT * c.width) / c.height, HEIGHT, 1);
  s.renderOrder = 9;                                // under the ticket badges
  return s;
}

/** Draws these in place of what the group held. */
export function drawRelations(group: THREE.Group, relations: Drawn[]): void {
  for (const o of group.children) {
    if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose(); }
  }
  group.clear();
  for (const r of relations) {
    const curve = new THREE.CatmullRomCurve3(r.a.map((p) => new THREE.Vector3(...p)));
    const line = new THREE.Mesh(new THREE.TubeGeometry(curve, 32, 0.05, 6, false), new THREE.MeshBasicMaterial({ color: r.colour }));
    line.userData = { says: r.says };
    group.add(line);
    const text = relations.length <= LABELLED ? label(r.type, r.colour) : null;
    if (!text) continue;
    text.position.copy(curve.getPoint(0.5));
    text.userData = { says: r.says };
    group.add(text);
  }
}
