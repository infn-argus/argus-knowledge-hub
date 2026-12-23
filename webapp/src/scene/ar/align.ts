/**
 * Laying a plan's scene over the real room (docs/3d-architecture.md §8): from points of the plan and where each was
 * seen, the turn about the vertical and the move that bring one onto the other. The scale is never changed: a plan
 * that is too large or too small must show. No WebXR or three.js here.
 */
import type { SceneDocument, Vec3 } from "../types";

/** A point of the plan (metres, its floor as y) and where the phone saw it (metres, in the session's own space). */
export interface Sighting { uid: string; plan: Vec3; seen: Vec3 }
/** Turn first (about y, as three.js turns), then move. */
export interface Alignment { yaw: number; t: Vec3 }

export const toRoom = (a: Alignment, [x, y, z]: Vec3): Vec3 => {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  return [x * c + z * s + a.t[0], y + a.t[1], -x * s + z * c + a.t[2]];
};
export const toPlan = (a: Alignment, p: Vec3): Vec3 => {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw), x = p[0] - a.t[0], z = p[2] - a.t[2];
  return [x * c - z * s, p[1] - a.t[1], x * s + z * c];
};
/** How far apart two points are along the floor. */
export const apart = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Centred sums of the pairs: their covariance along and across, and the plan's own spread. */
function sums(s: Sighting[]) {
  const mid = (of: "plan" | "seen"): Vec3 => [0, 1, 2].map((k) => mean(s.map((x) => x[of][k]))) as Vec3;
  const p0 = mid("plan"), q0 = mid("seen");
  let along = 0, across = 0, spread = 0;
  for (const { plan, seen } of s) {
    const px = plan[0] - p0[0], pz = plan[2] - p0[2], qx = seen[0] - q0[0], qz = seen[2] - q0[2];
    along += qx * px + qz * pz;
    across += qx * pz - qz * px;
    spread += px * px + pz * pz;
  }
  return { p0, q0, along, across, spread };
}

/** The best fit (least squares) of two or more points; null when they do not say a direction. `at`: the first point
 *  exactly where it was seen, the others only for the direction. */
export function fit(s: Sighting[], at = false): Alignment | null {
  if (s.length < 2) return null;
  const { p0, q0, along, across, spread } = sums(s);
  if (spread < 0.01 || Math.hypot(along, across) < 1e-6) return null;
  const yaw = Math.atan2(across, along);
  const [p, q] = at ? [s[0].plan, s[0].seen] : [p0, q0];
  const turned = toRoom({ yaw, t: [0, 0, 0] }, p);
  return { yaw, t: [q[0] - turned[0], q[1] - turned[1], q[2] - turned[2]] };
}

/** How many times larger the room was measured than the plan says; null when it cannot be said. */
export function scaleOf(s: Sighting[]): number | null {
  if (s.length < 2) return null;
  const { along, across, spread } = sums(s);
  return spread < 0.01 ? null : Math.hypot(along, across) / spread;
}

/** How far the real thing stands from where it is drawn: right and down on the plan's drawing, and in all (metres). */
export interface Miss { uid: string; right: number; down: number; off: number }
export function missOf(a: Alignment, s: Sighting): Miss {
  const real = toPlan(a, s.seen);
  const right = real[0] - s.plan[0], down = real[2] - s.plan[2];
  return { uid: s.uid, right, down, off: Math.hypot(right, down) };
}
export function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

/** What can be marked on the floor: the records standing on the plan, each at its point, on the floor it is on. */
export interface Markable { uid: string; name: string; type: string; plan: Vec3 }
export function markables(doc: SceneDocument): Markable[] {
  return doc.entities.filter((e) => e.record && e.role === "equipment" && e.parent === doc.scene.id)
    .map((e) => ({ uid: e.record!.uid, name: e.record!.name || e.record!.key || "", type: e.record!.type ?? "", plan: e.pose.t }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
/** The two farthest apart on one floor: an error in marking them turns the rest the least. */
export function farthest(m: Markable[]): [Markable, Markable] | null {
  let best: [Markable, Markable] | null = null, d = 0.5;
  for (let i = 0; i < m.length; i++) {
    for (let k = i + 1; k < m.length; k++) {
      const n = apart(m[i].plan, m[k].plan);
      if (n > d && Math.abs(m[i].plan[1] - m[k].plan[1]) < 0.01) { d = n; best = [m[i], m[k]]; }
    }
  }
  return best;
}
