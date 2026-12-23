/**
 * How records stand out in a three.js scene (docs/3d-architecture.md §7.2): the scene names the styles, this draws
 * them. A marked record's parts are tinted, a room's or a zone's floor takes the style's colour, and what is hovered,
 * related or found is outlined, all of a style in one draw call. A part under two marks shows the stronger one
 * (`ORDER`). An empty position is faint, in a dashed outline. `uncertain` only thins what it is on, whatever else marks it. The selection's own box, glow and pin are
 * the page's.
 */
import * as THREE from "three";
import type { SceneStyle } from "../../types";

/** The marks that tint, the weakest first. */
const ORDER = ["restricted_area", "position_empty", "search_hit", "related", "hovered", "selected"] as const;
export type Mark = (typeof ORDER)[number] | "uncertain";
export type Marked = Partial<Record<Mark, Iterable<string>>>;

interface Look { mark?: (typeof ORDER)[number]; area?: boolean; thin?: boolean; level?: number }

/** The twelve edges of a box, as pairs of its corners (bit 0: x, bit 1: y, bit 2: z). */
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

export interface Marks {
  /** Marks these records, and takes the marks off all others. */
  set: (marked: Marked, levels?: ReadonlyMap<string, number>) => void;
  /** Puts the outlines where things stand now, after one was moved. */
  follow: () => void;
  dispose: () => void;
}

export function marksOf(scene: THREE.Object3D, byUid: Map<string, THREE.Object3D>, styles: Record<string, SceneStyle>,
                        sync: () => void): Marks {
  const own = new Map<THREE.Mesh, THREE.Material>();       // the material of its own of each part that is marked
  const looks = new Map<string, THREE.Material>();         // a material and a look: made once
  const outlines = new Map<Mark, { lines: THREE.LineSegments; of: THREE.Object3D[] }>();

  const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));

  const dressed = (mesh: THREE.Mesh, base: THREE.MeshLambertMaterial, look: Look): THREE.Material => {
    const floor = mesh.userData.part === "floor";
    const key = [base.uuid, look.mark, look.area && (floor ? "floor" : "glass"), look.thin, look.level].join("|");
    let m = looks.get(key) as THREE.MeshLambertMaterial | undefined;
    if (m) return m;
    m = base.clone();
    const style = look.mark && styles[look.mark];
    if (style?.colour) {
      m.emissive = new THREE.Color(style.colour);
      m.emissiveIntensity = style.emissive ?? 0.2;
      if (look.area) {
        // What stands in it is still seen.
        const strong = look.mark === "selected";
        m.color = new THREE.Color(style.colour);
        m.opacity = floor ? (strong ? 0.6 : 0.4) : strong ? 0.25 : 0.12;
        if (look.level) {
          // Where areas lie over one another only the strictest is tinted: it is drawn first and marks its pixels,
          // and the weaker ones, fainter too, leave those alone. The renderer needs a stencil for it.
          m.opacity *= [0.35, 0.6, 1, 1.4][Math.min(4, look.level) - 1];
          m.stencilWrite = true;
          m.stencilRef = look.level;
          m.stencilFunc = THREE.GreaterEqualStencilFunc;
          m.stencilZPass = THREE.ReplaceStencilOp;
        }
      }
      if (look.mark === "position_empty") {
        m.color = new THREE.Color(style.colour);
        m.opacity = Math.min(m.opacity, style.opacity ?? 0.4);
        m.transparent = true;
      }
    }
    if (look.thin) {
      m.opacity = Math.min(m.opacity, styles.uncertain?.opacity ?? 0.5);
      m.transparent = true;
    }
    looks.set(key, m);
    return m;
  };

  const outline = (entry: { lines: THREE.LineSegments; of: THREE.Object3D[] }) => {
    const at: number[] = [];
    for (const o of entry.of) {
      const { min, max } = new THREE.Box3().setFromObject(o);
      if (min.x > max.x) continue;
      for (const c of EDGES) {
        at.push(c & 1 ? max.x + 0.03 : min.x - 0.03, c & 2 ? max.y + 0.03 : min.y - 0.03, c & 4 ? max.z + 0.03 : min.z - 0.03);
      }
    }
    entry.lines.geometry.dispose();
    entry.lines.geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
    entry.lines.visible = at.length > 0;
    if (entry.lines.material instanceof THREE.LineDashedMaterial) entry.lines.computeLineDistances();
  };

  const undress = () => {
    for (const [mesh, mat] of own) {
      mesh.material = mat;
      mesh.renderOrder = 0;
    }
  };

  const set = (marked: Marked, levels?: ReadonlyMap<string, number>) => {
    scene.updateMatrixWorld(true);
    undress();
    own.clear();
    const next = new Map<THREE.Mesh, Look>();
    const on = (uids: Iterable<string> | undefined, look: (o: THREE.Object3D, uid: string) => Look) => {
      for (const uid of uids ?? []) {
        const o = byUid.get(uid);
        o?.traverse((x) => {
          const mesh = x as THREE.Mesh;
          if (mesh.isMesh && mesh.material instanceof THREE.MeshLambertMaterial) next.set(mesh, { ...next.get(mesh), ...look(o, uid) });
        });
      }
    };
    on(marked.uncertain, () => ({ thin: true }));
    for (const mark of ORDER) on(marked[mark], (o, uid) => ({
      mark, area: !!o.userData.area, level: mark === "restricted_area" && o.userData.area ? levels?.get(uid) : undefined }));
    for (const [mesh, look] of next) {
      const base = mesh.material as THREE.MeshLambertMaterial;
      own.set(mesh, base);
      mesh.material = dressed(mesh, base, look);
      if (look.level) mesh.renderOrder = -look.level;
    }
    const taken = new Set(marked.selected ?? []);            // each outlined once, by its strongest mark
    for (const mark of [...ORDER].reverse()) {
      if (mark === "selected") continue;
      const of: THREE.Object3D[] = [];
      for (const uid of styles[mark]?.outline || styles[mark]?.dashed ? marked[mark] ?? [] : []) {
        const o = byUid.get(uid);
        // A room is seen by its floor: a box around it would cross its neighbours'.
        if (!o || taken.has(uid) || o.userData.area || !shown(o)) continue;
        taken.add(uid);
        of.push(o);
      }
      let entry = outlines.get(mark);
      if (!entry) {
        if (!of.length) continue;
        entry = { lines: new THREE.LineSegments(new THREE.BufferGeometry(), styles[mark].dashed
          ? new THREE.LineDashedMaterial({ color: styles[mark].colour, dashSize: 0.12, gapSize: 0.08 })
          : new THREE.LineBasicMaterial({ color: styles[mark].colour })), of };
        entry.lines.name = `outline:${mark}`;
        entry.lines.frustumCulled = false;
        outlines.set(mark, entry);
        scene.add(entry.lines);
      }
      entry.of = of;
      outline(entry);
    }
    sync();
  };

  return {
    set,
    follow: () => { scene.updateMatrixWorld(true); outlines.forEach(outline); },
    dispose: () => {
      undress();
      own.clear();
      looks.forEach((m) => m.dispose());
      for (const { lines } of outlines.values()) {
        scene.remove(lines);
        lines.geometry.dispose();
        (lines.material as THREE.Material).dispose();
      }
    },
  };
}
