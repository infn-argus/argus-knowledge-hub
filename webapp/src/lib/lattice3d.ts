/** A beam path in 3D, from the beam model's survey (LatticeViews.place): where each element is, which way the beam
 *  goes through it, and the simplified shape of its kind (lib/scene3d.elementParts). Without WebGL, for tests. */
import type { Placed } from "../pages/beam/LatticeViews";
import { centreLine } from "../pages/beam/LatticeViews";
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

/** The survey's plane (x along, y to the left, metres) in the 3D view's frame: x, up, z = -y. */
export const toWorld = (x: number, y: number, up = BEAM_Y): P3 => [x, up, -y];

export interface Element3D { uid: string; name: string; key: string; kind: string; shape: string; length: number | null;
  /** The middle of the element on its centre line, and the beam's heading there (radians, survey frame). */
  at: P3; yaw: number }

/** Each element at the middle of its centre line (a dipole's arc too), heading the way the beam goes there; drifts
 *  and markers are left out (the pipe is drawn along the line). */
export function elements3d(placed: Placed[]): Element3D[] {
  return placed
    .filter((p) => !["drift", "marker"].includes(p.node.element_kind ?? ""))
    .map((p) => {
      const line = centreLine(p, 0.001);
      const [x, y, yaw] = line[Math.floor(line.length / 2)];
      const [cx, cy] = line.length > 2 ? [x, y] : [(line[0][0] + line[line.length - 1][0]) / 2, (line[0][1] + line[line.length - 1][1]) / 2];
      return { uid: p.node.uid, name: p.node.name, key: p.node.key, kind: p.node.element_kind ?? "generic",
               shape: shapeOfKind(p.node.element_kind), length: p.length > 0 ? p.length : null,
               at: toWorld(cx, cy), yaw: line.length > 2 ? yaw : p.yaw };
    });
}

/** The beam pipe: the centre line through every element and drift, in order, as points in the 3D frame. */
export function pipeLine(placed: Placed[]): P3[] {
  const out: P3[] = [];
  for (const p of placed) {
    for (const [x, y] of centreLine(p, 0, Math.abs(p.angle) > 1e-9 ? 12 : 1)) out.push(toWorld(x, y));
  }
  return out;
}

/** An element's turn about the vertical, so that its shape's beam axis (local -z) lies along the survey heading. */
export const turnOfYaw = (yaw: number) => yaw - Math.PI / 2;
