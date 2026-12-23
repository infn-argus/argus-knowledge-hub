/** What the 3D views work out themselves, without WebGL: the arcs between related records, turns and points of a plan
 *  being moved on, and the simplified shapes of beam elements (the beam model's own 3D; a plan's come from the server).
 *  x is the plan's x, z its y (down the drawing), y is up. */
export type P3 = [number, number, number];

/** A relation as an arc over the floor: higher the farther apart its ends are, so lines between neighbours stay
 *  readable. `n` points from one end to the other. */
export function arc(a: P3, b: P3, n = 24): P3[] {
  const dist = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const lift = Math.max(0.4, Math.min(6, dist * 0.35));
  const mid: P3 = [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + lift, (a[2] + b[2]) / 2];
  return Array.from({ length: n + 1 }, (_, k) => {
    const t = k / n, s = 1 - t;
    return [0, 1, 2].map((i) => s * s * a[i] + 2 * s * t * mid[i] + t * t * b[i]) as P3;
  });
}

/** The relations to draw: of the types chosen, and — with a record selected and `onlySelected` — only its own. */
export function drawnRelations<R extends { from: string; to: string; type: string }>(v: { relations: R[] }, types: Set<string>,
                                                                                    selected: string | null, onlySelected: boolean): R[] {
  return v.relations.filter((r) => types.has(r.type) &&
    (!onlySelected || !selected || r.from === selected || r.to === selected));
}

/** A part of a composed body, in the body's own frame: x across, y up from the floor, z along the beam. */
export interface Part { part: string; w: number; h: number; d: number; x: number; y: number; z: number; colour: string;
  /** A cylinder along z (the beam), `w` across, instead of a box. */
  round?: boolean; opacity?: number }

/** A placement's rotation (degrees clockwise from the plan's up, seen from above) as a turn about the vertical. */
export function turnOf(rotation: number | undefined | null): number {
  return -((rotation ?? 0) * Math.PI) / 180;
}

/** The height of the beam above the floor. */
export const BEAM_Y = 1.2;

/** A beam element as the beamline draws it, very simplified: in its own frame the beam runs along z, from +z to -z
 *  (the way its placement faces), at the beam's height; its length along the beam is its record's, else a usual
 *  one for its kind. */
export function elementParts(kind: string, length: number | null | undefined): Part[] {
  const L = (usual: number) => (length && length > 0 ? length : usual);
  const at = { x: 0, y: BEAM_Y, z: 0 };
  switch (kind) {
    case "gun": return [{ part: "gun", round: true, w: 0.3, h: 0.3, d: L(0.3), ...at, colour: "#b45309" }];
    case "cavity": return [{ part: "cavity", round: true, w: 0.2, h: 0.2, d: L(1.0), ...at, colour: "#c2410c" }];
    case "solenoid": return [{ part: "solenoid", round: true, w: 0.45, h: 0.45, d: L(0.2), ...at, colour: "#eab308", opacity: 0.85 }];
    case "quadrupole": return [{ part: "quadrupole", w: 0.4, h: 0.4, d: L(0.15), ...at, colour: "#dc2626" }];
    case "corrector": return [{ part: "corrector", w: 0.3, h: 0.3, d: L(0.08), ...at, colour: "#2563eb" }];
    case "dipole": return [{ part: "dipole", w: 0.6, h: 0.45, d: L(0.4), ...at, colour: "#0f766e" }];
    case "bpm": return [{ part: "bpm", round: true, w: 0.12, h: 0.12, d: L(0.06), ...at, colour: "#facc15" }];
    // A current transformer: a toroid around the pipe, with its connector on top.
    case "charge": return [
      { part: "charge", round: true, w: 0.24, h: 0.24, d: L(0.08), ...at, colour: "#9333ea" },
      { part: "connector", w: 0.04, h: 0.06, d: 0.04, x: 0, y: BEAM_Y + 0.15, z: 0, colour: "#581c87" },
    ];
    case "screen": return [
      { part: "screen", round: true, w: 0.14, h: 0.14, d: L(0.14), ...at, colour: "#65a30d" },
      { part: "actuator", w: 0.07, h: 0.55, d: 0.07, x: 0, y: BEAM_Y + 0.07 + 0.275, z: 0, colour: "#4d7c0f" },
    ];
    case "dump": return [{ part: "dump", w: 0.5, h: 0.5, d: L(0.8), ...at, colour: "#475569" }];
    case "monitor": return [{ part: "monitor", round: true, w: 0.14, h: 0.14, d: L(0.1), ...at, colour: "#a3e635" }];
    default: return [{ part: "element", w: 0.2, h: 0.2, d: L(0.2), ...at, colour: "#64748b" }];
  }
}

/** The point of the plan under a point of the floor (metres), kept on the plan: where a record moved in 3D goes. */
export function planPointOf(v: { metres_per_px: number; width_px: number; height_px: number }, wx: number, wz: number):
  { x: number; y: number } {
  const clamp = (n: number, hi: number) => Math.round(Math.min(hi, Math.max(0, n)) * 10) / 10;
  return { x: clamp(wx / v.metres_per_px, v.width_px), y: clamp(wz / v.metres_per_px, v.height_px) };
}

/** A facing turned by some degrees (clockwise), kept in 0–359. */
export function turned(rotation: number | null | undefined, by: number): number {
  return ((((rotation ?? 0) + by) % 360) + 360) % 360;
}
