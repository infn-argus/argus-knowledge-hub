/** A beamline on a floor plan: where the beam goes through the elements placed on it, and the symbol each is drawn
 *  with. Plain geometry in the plan's pixels (y down), shared by the plan and its 3D view. */
import type { PlanLayerItem } from "../api/client";
import { tr } from "../i18n";

export type Pt = [number, number];
type Element = Pick<PlanLayerItem, "x" | "y" | "rotation" | "turned" | "floor_m" | "element">;

/** How far apart two consecutive elements may be, in metres, and still be joined by the pipe. */
const REACH_M = 4;

/** The kinds drawn, as the legend names them. `across`: how wide the symbol is across the beam, in metres, larger than
 *  the real thing so that it is seen on a plan of the whole hall; `usual`: its length when its record gives none. */
export const BEAM_KINDS: Record<string, { label: string; colour: string; across: number; usual: number }> = {
  gun: { label: tr("Gun"), colour: "#b45309", across: 0.7, usual: 0.3 },
  cavity: { label: tr("Accelerating structure"), colour: "#ea580c", across: 0.5, usual: 1 },
  solenoid: { label: tr("Solenoid"), colour: "#ca8a04", across: 0.95, usual: 0.2 },
  quadrupole: { label: tr("Quadrupole"), colour: "#dc2626", across: 1.1, usual: 0.15 },
  corrector: { label: tr("Corrector"), colour: "#2563eb", across: 0.8, usual: 0.08 },
  dipole: { label: tr("Dipole"), colour: "#0f766e", across: 1.3, usual: 0.4 },
  bpm: { label: tr("Beam position monitor"), colour: "#facc15", across: 0.34, usual: 0.06 },
  charge: { label: tr("Charge monitor"), colour: "#9333ea", across: 0.6, usual: 0.08 },
  screen: { label: tr("Screen"), colour: "#65a30d", across: 0.45, usual: 0.14 },
  monitor: { label: tr("Other monitor"), colour: "#84cc16", across: 0.4, usual: 0.1 },
  dump: { label: tr("Beam dump"), colour: "#475569", across: 0.9, usual: 0.8 },
  element: { label: tr("Other element"), colour: "#64748b", across: 0.5, usual: 0.2 },
};
export const kindOf = (kind: string) => BEAM_KINDS[kind] ?? BEAM_KINDS.element;

/** The beam's axis: the elements that say their position `s`, in its order, broken where two are too far apart to be
 *  one line or on different floors. Correctors are left out: drawings put the two planes' beside the beam. */
export function beamAxis(items: Element[], metresPerPx: number): Pt[][] {
  const on = items.filter((i) => i.element?.s != null && i.element.kind !== "corrector")
    .sort((a, b) => a.element!.s! - b.element!.s!);
  const lines: Pt[][] = [];
  let before: Element | null = null;
  for (const i of on) {
    const far = !before || (before.floor_m ?? 0) !== (i.floor_m ?? 0) ||
      Math.hypot(i.x - before.x, i.y - before.y) * metresPerPx > REACH_M;
    if (far) lines.push([]);
    lines[lines.length - 1].push([i.x, i.y]);
    before = i;
  }
  return lines.filter((l) => l.length > 1);
}

/** Where an element stands and the way it faces (degrees clockwise from the plan's up). One whose facing was said keeps
 *  its point and its facing; one without is turned along the beam, and put on it when it was drawn just beside it. */
export function onBeam(i: Element, axis: Pt[][], metresPerPx: number): { x: number; y: number; rotation: number } {
  const said = { x: i.x, y: i.y, rotation: i.rotation ?? 0 };
  if (i.turned !== false || !i.element) return said;
  let best: { d: number; x: number; y: number; rotation: number } | null = null;
  for (const line of axis) {
    for (let k = 0; k + 1 < line.length; k++) {
      const [x0, y0] = line[k], [x1, y1] = line[k + 1];
      const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
      if (len2 < 1e-6) continue;
      const t = Math.min(1, Math.max(0, ((i.x - x0) * dx + (i.y - y0) * dy) / len2));
      const x = x0 + t * dx, y = y0 + t * dy, d = Math.hypot(i.x - x, i.y - y);
      // The first of two equally near: at a bend, the way the beam comes in.
      if (!best || d < best.d - 1e-6) best = { d, x, y, rotation: ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360 };
    }
  }
  if (!best || best.d * metresPerPx > 0.6) return said;
  return { x: best.x, y: best.y, rotation: best.rotation };
}

/** An element's symbol: the outline of its kind, `along` the beam its real length, turned the way it faces. Never
 *  thinner than `least` pixels, or a corrector would not be seen on the plan of a hall. */
export function symbolOf(kind: string, length: number | null | undefined, at: { x: number; y: number; rotation: number },
                         metresPerPx: number, least = 3): Pt[] {
  const k = kindOf(kind);
  const a = Math.max(least, (length && length > 0 ? length : k.usual) / metresPerPx) / 2;
  const c = Math.max(least * 1.5, k.across / metresPerPx) / 2;
  const round = (n: number): Pt[] => Array.from({ length: n }, (_, j) => {
    const w = (2 * Math.PI * j) / n;
    return [a * Math.cos(w), c * Math.sin(w)];
  });
  // In the element's own frame: first along the beam (forwards), then across it.
  const own: Pt[] = (() => {
    switch (kind) {
      case "gun": return [[-a, -c], [a * 0.2, -c], [a, -c * 0.35], [a, c * 0.35], [a * 0.2, c], [-a, c]];
      case "bpm": case "monitor": { const r = Math.max(a, c); return [[r, 0], [0, r], [-r, 0], [0, -r]]; }
      case "charge": return round(20);
      // Pinched at the beam, as a corrector or a focusing lens is drawn.
      case "corrector": return [[-a, -c], [a, -c], [a * 0.35, 0], [a, c], [-a, c], [-a * 0.35, 0]];
      case "quadrupole": return [[0, -c], [a, -c * 0.6], [a, c * 0.6], [0, c], [-a, c * 0.6], [-a, -c * 0.6]];
      case "dipole": return [[-a, -c], [a, -c * 0.75], [a, c * 0.75], [-a, c]];
      case "screen": return [[-a, -c * 0.5], [a, -c * 0.5], [a, c * 0.5], [a * 0.3, c * 0.5], [a * 0.3, c * 1.6], [-a * 0.3, c * 1.6], [-a * 0.3, c * 0.5], [-a, c * 0.5]];
      default: return [[-a, -c], [a, -c], [a, c], [-a, c]];
    }
  })();
  const t = (at.rotation * Math.PI) / 180, fx = Math.sin(t), fy = -Math.cos(t);
  return own.map(([u, v]) => [at.x + u * fx - v * fy, at.y + u * fy + v * fx]);
}
