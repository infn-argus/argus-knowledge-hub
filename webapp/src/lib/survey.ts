/** The reference trajectory from lengths and bends, as the server's (beam_model_core/survey.py), MAD-X's and PALS's:
 *  the beam's axes are x to its left, y up, z along it; the facility's X along the start, Y to the left, Z up. A
 *  positive angle turns right (yaw decreases); `tilt` turns the bend about the beam, a quarter turn bends down. */
export type V3 = [number, number, number];
export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number; roll: number }
export interface Frame { at: V3; x: V3; y: V3; z: V3; yaw: number }

const sum = (...parts: [number, V3][]): V3 =>
  [0, 1, 2].map((i) => parts.reduce((t, [k, v]) => t + k * v[i], 0)) as V3;

export function frameOf(p: Partial<Pose>): Frame {
  const { x = 0, y = 0, z = 0, yaw = 0, pitch = 0, roll = 0 } = p;
  const [cy, sy, cp, sp, cr, sr] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch), Math.cos(roll), Math.sin(roll)];
  const left: V3 = [-sy, cy, 0], up: V3 = [-sp * cy, -sp * sy, cp];
  return { at: [x, y, z], x: sum([cr, left], [sr, up]), y: sum([-sr, left], [cr, up]), z: [cp * cy, cp * sy, sp], yaw };
}

export function poseOf(f: Frame): Pose {
  const flat = Math.hypot(f.z[0], f.z[1]);
  return { x: f.at[0], y: f.at[1], z: f.at[2], yaw: f.yaw, pitch: Math.atan2(f.z[2], flat),
           roll: flat > 1e-9 ? Math.atan2(f.x[2], f.y[2]) : 0 };
}

/** The frame after `length` metres, bending by `angle` in the plane `tilt` turns. */
export function go(f: Frame, length: number, angle = 0, tilt = 0): Frame {
  if (Math.abs(angle) < 1e-12) return { ...f, at: sum([1, f.at], [length, f.z]) };
  const [ct, st, ca, sa, r] = [Math.cos(tilt), Math.sin(tilt), Math.cos(angle), Math.sin(angle), length / angle];
  const out = sum([ct, f.x], [st, f.y]), side = sum([-st, f.x], [ct, f.y]);
  const z = sum([ca, f.z], [-sa, out]), turned = sum([ca, out], [sa, f.z]);
  let yaw = f.yaw;
  if (Math.hypot(z[0], z[1]) > 1e-9) {
    const near = f.yaw - angle * ct, a = Math.atan2(z[1], z[0]);
    yaw = a + 2 * Math.PI * Math.round((near - a) / (2 * Math.PI));
  }
  return { at: sum([1, f.at], [r * (ca - 1), out], [r * sa, f.z]), x: sum([ct, turned], [-st, side]),
           y: sum([st, turned], [ct, side]), z, yaw };
}

/** Which way a bend goes when the model's own positions say: the way that brings the beam nearest to the heading
 *  of what follows. As MAD-X and PALS have it; else to the left and level, as ARGUS laid models out before; else
 *  not at all (the line goes straight on past a magnet that another line is bent by). */
export function bendOf(here: Partial<Pose>, next: Partial<Pose> | null, angle: number, tilt: number): { angle: number; tilt: number } {
  const ways = [{ angle, tilt }, { angle: -angle, tilt: 0 }, { angle: 0, tilt: 0 }];
  if (!next) return ways[0];
  const f = frameOf(here), to = frameOf(next).z;
  const off = ways.map((w) => { const z = go(f, 1, w.angle, w.tilt).z; return Math.hypot(z[0] - to[0], z[1] - to[1], z[2] - to[2]); });
  let best = 0;
  off.forEach((d, i) => { if (d < off[best] - 1e-4) best = i; });
  return ways[best];
}
