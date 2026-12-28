/** A beam path in 3D, from the beam model's survey (LatticeViews.place): where each element is, which way the beam
 *  goes through it, and the simplified shape of its kind (lib/scene3d.elementParts). Without WebGL, for tests. */
import type { Placed } from "../pages/beam/LatticeViews";
import { centreFrames } from "../pages/beam/LatticeViews";
import { BEAM_Y, type P3 } from "./scene3d";

/** The beam model's kinds as the 3D view's shapes. */
const SHAPE: Record<string, string> = {
  source: "gun", rf_gun: "gun", rf_cavity: "cavity", crab_cavity: "cavity", cavity: "cavity", solenoid: "solenoid",
  quadrupole: "quadrupole", sextupole: "quadrupole", corrector: "corrector", hkicker: "corrector", vkicker: "corrector",
  kicker: "corrector", dipole: "dipole", septum: "dipole", bpm: "bpm", screen: "screen", profile_monitor: "screen",
  generic_monitor: "monitor", dump: "dump", beam_dump: "dump", collimator: "element", undulator: "cavity",
};
/** Its shape: by kind; any other source (generic, electron, laser…) a gun, any other monitor a monitor. */
export const shapeOfKind = (kind?: string | null) => {
  const k = kind ?? "";
  return SHAPE[k] ?? (k.endsWith("_source") ? "gun" : k.endsWith("_monitor") ? "monitor" : "element");
};

/** The survey's frame (x along, y to the left, z up, metres) in the 3D view's: x, up, z = -y. */
export const toWorld = (x: number, y: number, z = 0): P3 => [x, BEAM_Y + z, -y];

export interface Element3D { uid: string; name: string; key: string; kind: string; shape: string; length: number | null;
  /** The middle of the element on its centre line, and the beam's heading there (radians, survey frame). */
  at: P3; yaw: number; pitch: number }

/** Each element at the middle of its centre line (a dipole's arc too), heading the way the beam goes there; drifts
 *  and markers are left out (the pipe is drawn along the line). */
export function elements3d(placed: Placed[]): Element3D[] {
  return placed
    .filter((p) => !["drift", "marker"].includes(p.node.element_kind ?? ""))
    .map((p) => {
      const line = centreFrames(p, 0.001, 2);          // entry, middle, exit; straight: entry and exit
      const [a, b] = line.length > 2 ? [line[1], line[1]] : [line[0], line[line.length - 1]];
      return { uid: p.node.uid, name: p.node.name, key: p.node.key, kind: p.node.element_kind ?? "generic",
               shape: shapeOfKind(p.node.element_kind), length: p.length > 0 ? p.length : null,
               at: toWorld((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), yaw: a.yaw, pitch: a.pitch };
    });
}

/** The beam pipe: the centre line through every element and drift, in order, as points in the 3D frame. */
export function pipeLine(placed: Placed[]): P3[] {
  const out: P3[] = [];
  for (const p of placed) {
    for (const q of centreFrames(p, 0, 12)) out.push(toWorld(q.x, q.y, q.z));
  }
  return out;
}

/** An element's turn about the vertical, so that its shape's beam axis (local -z) lies along the survey heading. */
export const turnOfYaw = (yaw: number) => yaw - Math.PI / 2;
