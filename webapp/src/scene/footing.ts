/**
 * Where one can stand in a scene: never inside a cabinet, a machine or a wall. Worked out from the document alone, as
 * mobile/app/lib/scene/footing.dart does it, with the same numbers; both are held to
 * docs/scene/fixtures/footing.kept.json. Metres, in the plan's frame.
 */
import { Matrix4, Quaternion, Vector3 } from "three";
import type { SceneDocument, SceneEntity, ScenePart } from "./types";

type At = [x: number, z: number];
/** What stands in the way of a body, seen from above: a rectangle turned as the thing is. `tall`: up to the eyes. */
export interface Block { at: At; along: At; half: At; tall: boolean; wall: boolean }

const BODY_M = 0.35;                 // half the room a person takes
const FROM_M = 0.3, TO_M = 1.9;      // what is lower is stepped over, what is higher hangs above
const EYES_M = 1.45;
const WHOLE_M2 = 12;                 // a larger thing (a hall's crane, a shield) stands where its parts do, not in all between them
const AHEAD_M = 1.2;                 // with less than this before the eyes, all one sees is a panel
const REACH_M = 8;

/** The box a part fills, from a cube one across to its entity's frame. */
function boxOf(p: ScenePart): Matrix4 | null {
  const at = new Vector3(...(p.at ?? [0, 0, 0])), turn = new Matrix4().makeRotationY(p.yaw ?? 0);
  const sized = (s: number[]) => new Matrix4().makeTranslation(at).multiply(turn).multiply(new Matrix4().makeScale(s[0], s[1], s[2]));
  switch (p.prim) {
    case "box": case "cylinder": return p.size ? sized(p.size) : null;
    case "gltf": turn.identity(); return p.size ? sized(p.size) : null;      // its size is as it stands, already turned
    case "tube": {
      const a = new Vector3(...(p.from ?? [0, 0, 0])), b = new Vector3(...(p.to ?? [0, 0, 0])), d = b.clone().sub(a), r = 2 * (p.radius ?? 0.025);
      at.copy(a).add(b).multiplyScalar(0.5);
      if (Math.abs(d.y) > 0.01) return sized([Math.abs(d.x) + r, Math.abs(d.y), Math.abs(d.z) + r]);
      turn.makeRotationY(Math.atan2(d.x, d.z));
      return sized([r, r, d.length()]);
    }
    case "extrusion": {
      const xs = (p.points ?? []).map((q) => q[0]), zs = (p.points ?? []).map((q) => q[1]);
      if (xs.length < 3) return null;
      const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], h = p.height ?? 0;
      return new Matrix4().makeTranslation((x0 + x1) / 2, (p.base ?? 0) + h / 2, (z0 + z1) / 2).multiply(new Matrix4().makeScale(x1 - x0, h, z1 - z0));
    }
    default: return null;
  }
}

function boundsOf(boxes: Matrix4[]): Matrix4 {
  const min = new Vector3(Infinity, Infinity, Infinity), max = min.clone().negate();
  for (const m of boxes) for (let c = 0; c < 8; c++) {
    const v = new Vector3(c & 1 ? 0.5 : -0.5, c & 2 ? 0.5 : -0.5, c & 4 ? 0.5 : -0.5).applyMatrix4(m);
    min.min(v);
    max.max(v);
  }
  return new Matrix4().makeTranslation(min.clone().add(max).multiplyScalar(0.5)).multiply(new Matrix4().makeScale(...max.sub(min).toArray()));
}

export function blocksOf(doc: SceneDocument, floorY: number, representation = "schematic"): Block[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e])), poses = new Map<string, Matrix4>();
  const poseOf = (e: SceneEntity): Matrix4 => {
    let m = poses.get(e.id);
    if (!m) {
      const q = e.pose.q ? new Quaternion(...e.pose.q) : new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), e.pose.yaw ?? 0);
      m = new Matrix4().compose(new Vector3(...e.pose.t), q, new Vector3(1, 1, 1));
      const parent = byId.get(e.parent);
      if (parent && parent !== e) m.premultiply(poseOf(parent));
      poses.set(e.id, m);
    }
    return m;
  };
  const out: Block[] = [];
  for (const e of doc.entities) {
    if (e.flags?.area || byId.get(e.parent)?.record) continue;        // a room; a unit, which is where its rack is
    const parts = doc.geometries[e.geometry[representation] ?? Object.values(e.geometry)[0]]?.parts ?? [];
    let boxes = parts.flatMap((p) => boxOf(p) ?? []);
    if (e.record && boxes.length) {
      const whole = boundsOf(boxes), s = new Vector3().setFromMatrixScale(whole);
      if (s.x * s.z <= WHOLE_M2) boxes = [whole];                     // an open frame is not stood in either
    }
    for (const box of boxes) {
      const m = poseOf(e).clone().multiply(box), at = new Vector3().setFromMatrixPosition(m);
      const [a, b, c] = [0, 1, 2].map((k) => new Vector3().setFromMatrixColumn(m, k).multiplyScalar(0.5));
      const up = Math.abs(a.y) + Math.abs(b.y) + Math.abs(c.y), low = at.y - up - floorY, high = at.y + up - floorY;
      if (high < FROM_M || low > TO_M) continue;
      const upright = Math.abs(a.y) + Math.abs(c.y) + Math.hypot(b.x, b.z) < 0.01, wide = Math.hypot(a.x, a.z);
      out.push({ at: [at.x, at.z], tall: high >= EYES_M && low <= EYES_M, wall: e.kind === "wall",
                 along: upright && wide > 1e-9 ? [a.x / wide, a.z / wide] : [1, 0],
                 half: upright ? [wide, Math.hypot(c.x, c.z)]
                   : [Math.abs(a.x) + Math.abs(b.x) + Math.abs(c.x), Math.abs(a.z) + Math.abs(b.z) + Math.abs(c.z)] });
    }
  }
  return out;
}

/** A point in a block's own frame: along it, and across. */
const inIts = (b: Block, p: At): At => {
  const x = p[0] - b.at[0], z = p[1] - b.at[1];
  return [x * b.along[0] + z * b.along[1], z * b.along[0] - x * b.along[1]];
};

export const isFree = (blocks: Block[], p: At) => blocks.every((b) => {
  const [u, v] = inIts(b, p);
  return Math.hypot(Math.max(0, Math.abs(u) - b.half[0]), Math.max(0, Math.abs(v) - b.half[1])) >= BODY_M;
});

const crosses = (b: Block, from: At, to: At) => {
  const p = inIts(b, from), q = inIts(b, to);
  let lo = 0, hi = 1;
  for (const k of [0, 1]) {
    const d = q[k] - p[k];
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(p[k]) > b.half[k]) return false;
      continue;
    }
    const t = [(-b.half[k] - p[k]) / d, (b.half[k] - p[k]) / d].sort((x, y) => x - y);
    lo = Math.max(lo, t[0]);
    hi = Math.min(hi, t[1]);
  }
  return lo <= hi;
};

/** The place nearest to `wanted` where one can stand and see something of `at`: not in a thing, not right against one,
 *  and with no wall in between if it can be helped. `wanted` itself when it is so, or when nowhere is. */
export function placeToStand(blocks: Block[], wanted: At, at: At, extent?: { w: number; d: number }): At {
  const far = REACH_M + 6, near = blocks.filter((b) => Math.hypot(b.at[0] - wanted[0], b.at[1] - wanted[1]) < far + Math.hypot(...b.half));
  const tall = near.filter((b) => b.tall), walls = tall.filter((b) => b.wall);
  const outside = (p: At) => !!extent && (p[0] < 0 || p[1] < 0 || p[0] > extent.w || p[1] > extent.d);
  const cost = (p: At, gone: number) => {
    const d: At = [at[0] - p[0], at[1] - p[1]], long = Math.hypot(...d);
    const to = (m: number): At => (long < 1e-6 || m <= 0 ? p : [p[0] + (d[0] / long) * m, p[1] + (d[1] / long) * m]);
    return gone + (outside(p) && !outside(at) ? 4 : 0) + (tall.some((b) => crosses(b, p, to(Math.min(AHEAD_M, long)))) ? 2 : 0)
      + (walls.some((b) => crosses(b, p, to(long - 0.6))) ? 4 : 0);
  };
  let best: { p: At; cost: number } | null = isFree(near, wanted) ? { p: wanted, cost: cost(wanted, 0) } : null;
  const back = Math.atan2(wanted[1] - at[1], wanted[0] - at[0]);      // farther back first
  for (let r = 0.25; r <= REACH_M && (!best || r < best.cost); r += 0.25) {
    for (let k = 0; k < 24; k++) {
      const turn = back + Math.ceil(k / 2) * (k % 2 ? 1 : -1) * (Math.PI / 12);
      const p: At = [wanted[0] + Math.cos(turn) * r, wanted[1] + Math.sin(turn) * r];
      if (!isFree(near, p)) continue;
      const c = cost(p, r);
      if (!best || c < best.cost - 1e-3) best = { p, cost: c };
    }
  }
  return best?.p ?? wanted;
}
