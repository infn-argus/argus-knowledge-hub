/** The 3D view's geometry, without WebGL: where each record stands in metres, and the arcs between related ones.
 *  x is the plan's x, z its y (down the drawing), y is up. */
import type { PlanLayerItem, PlanSceneUnit, PlanSceneView } from "../api/client";

export const U_M = 0.04445;              // one rack unit
export const RACK = { w: 0.6, d: 1.0, h: 2.0, base: 0.1 };
export type P3 = [number, number, number];

/** How tall a record stands and where its middle is, by layer. */
export function bodyOf(i: Pick<PlanLayerItem, "layer">): { w: number; h: number; d: number; y: number } {
  switch (i.layer) {
    case "racks": return { w: RACK.w, h: RACK.h, d: RACK.d, y: RACK.h / 2 };
    case "beamline": return { w: 0.35, h: 0.35, d: 0.35, y: 1.2 };
    case "fixed": return { w: 1.0, h: 1.6, d: 1.0, y: 0.8 };
    case "places": return { w: 0.9, h: 2.1, d: 0.1, y: 1.05 };
    default: return { w: 0.3, h: 0.3, d: 0.3, y: 1.0 };
  }
}

export function floorOf(v: Pick<PlanSceneView, "metres_per_px">, x: number, y: number): [number, number] {
  return [x * v.metres_per_px, y * v.metres_per_px];
}

/** A unit inside its rack: its middle, its height, and which face it is on. 0U and shelf units stand at mid-rack. */
export function unitBox(u: PlanSceneUnit): { y: number; h: number; dz: number } {
  const face = u.face === "rear" ? 1 : u.face === "front" ? -1 : 0;
  if (u.start_u == null || !u.height_u) return { y: RACK.base + RACK.h / 2, h: 0.6, dz: face * (RACK.d / 2 - 0.05) };
  const h = u.height_u * U_M;
  return { y: RACK.base + (u.start_u - 1) * U_M + h / 2, h, dz: face * 0.15 };
}

/** Where a relation ends on each record: the middle of its body, or of its units in its rack. */
export function anchors(v: PlanSceneView): Map<string, P3> {
  const out = new Map<string, P3>();
  for (const i of v.items) {
    const [x, z] = floorOf(v, i.x, i.y);
    out.set(i.uid, [x, bodyOf(i).y + (i.floor_m ?? 0), z]);
  }
  for (const u of v.units) {
    const rack = out.get(u.rack_uid);
    if (!rack) continue;
    const b = unitBox(u);
    const floor = v.items.find((i) => i.uid === u.rack_uid)?.floor_m ?? 0;
    out.set(u.uid, [rack[0], b.y + floor, rack[2] + b.dz]);
  }
  for (const s of [...v.outlines, ...v.routes, ...(v.drawn_rooms ?? [])]) {
    if (!s.uid || out.has(s.uid) || s.points.length === 0) continue;
    const cx = s.points.reduce((a, p) => a + p[0], 0) / s.points.length;
    const cz = s.points.reduce((a, p) => a + p[1], 0) / s.points.length;
    const [x, z] = floorOf(v, cx, cz);
    out.set(s.uid, [x, 0.2, z]);
  }
  return out;
}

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

const PALETTE = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777", "#4f46e5", "#0f766e"];

/** One colour per relation type, the same every time. */
export function relationColour(type: string): string {
  let h = 0;
  for (const c of type) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/** The relations to draw: of the types chosen, and — with a record selected and `onlySelected` — only its own. */
export function drawnRelations(v: Pick<PlanSceneView, "relations">, types: Set<string>, selected: string | null,
                               onlySelected: boolean) {
  return v.relations.filter((r) => types.has(r.type) &&
    (!onlySelected || !selected || r.from === selected || r.to === selected));
}

/** A box of a composed body, in the body's own frame: x across, y up from the floor, z towards the person using it
 *  (whose back is to +z: they look towards -z, the way a placement's rotation says). `uid`: the record it stands for,
 *  when it is one of its own (a monitor) rather than part of the body (the desk top). */
export interface Part { part: string; w: number; h: number; d: number; x: number; y: number; z: number; colour: string;
  uid?: string; name?: string; key?: string | null; type?: string }

export const DESK = { w: 1.6, d: 0.8, top: 0.74 };
const SCREEN = { w: 0.6, h: 0.36, d: 0.04, gap: 0.02 };

/** A workstation as the desk it is used at: the top, its legs, the computer under it, a keyboard, and its screens at
 *  the back facing the person — two to a row, so four make the usual two-by-two wall. Its other peripherals (a
 *  printer) stand at the desk's left end. With no monitor said, one screen, standing for the workstation itself. */
export function deskParts(item: Pick<PlanLayerItem, "uid" | "name" | "key" | "type" | "peripherals">): Part[] {
  const own = { uid: item.uid, name: item.name, key: item.key, type: item.type };
  const parts: Part[] = [
    { part: "top", w: DESK.w, h: 0.04, d: DESK.d, x: 0, y: DESK.top - 0.02, z: 0, colour: "#d6b98c" },
    ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => ({ part: "leg", w: 0.05, h: DESK.top - 0.04, d: 0.05,
      x: sx * (DESK.w / 2 - 0.06), y: (DESK.top - 0.04) / 2, z: sz * (DESK.d / 2 - 0.06), colour: "#64748b" }))),
    { part: "computer", w: 0.2, h: 0.45, d: 0.45, x: DESK.w / 2 - 0.2, y: 0.225, z: 0, colour: "#1e293b", ...own },
    { part: "keyboard", w: 0.45, h: 0.02, d: 0.15, x: 0, y: DESK.top + 0.01, z: DESK.d / 2 - 0.18, colour: "#334155", ...own },
  ];
  const peripherals = item.peripherals ?? [];
  const monitors = peripherals.filter((p) => p.kind === "monitor");
  const screens = monitors.length ? monitors.map((m) => ({ uid: m.uid, name: m.name, key: m.key, type: m.type })) : [own];
  const cols = screens.length <= 4 ? Math.min(screens.length, 2) : Math.ceil(screens.length / 2);
  screens.forEach((s, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    const across = (col - (cols - 1) / 2) * (SCREEN.w + SCREEN.gap);
    parts.push({ part: "screen", w: SCREEN.w, h: SCREEN.h, d: SCREEN.d, x: across,
                 y: DESK.top + 0.14 + SCREEN.h / 2 + row * (SCREEN.h + SCREEN.gap), z: -DESK.d / 2 + 0.12,
                 colour: "#0f172a", ...s });
  });
  if (screens.length) {
    const rows = Math.ceil(screens.length / cols);
    parts.push({ part: "stand", w: 0.05, h: 0.14 + rows * (SCREEN.h + SCREEN.gap), d: 0.05, x: 0,
                 y: DESK.top + (0.14 + rows * (SCREEN.h + SCREEN.gap)) / 2, z: -DESK.d / 2 + 0.07, colour: "#475569" });
  }
  peripherals.filter((p) => p.kind !== "monitor").forEach((p, i) => {
    parts.push({ part: p.kind, w: 0.45, h: 0.3, d: 0.4, x: -DESK.w / 2 + 0.25, y: DESK.top + 0.15, z: -0.1 + i * 0.05,
                 colour: "#e2e8f0", uid: p.uid, name: p.name, key: p.key, type: p.type });
  });
  return parts;
}

/** A placement's rotation (degrees clockwise from the plan's up, seen from above) as a turn about the vertical. */
export function turnOf(rotation: number | undefined | null): number {
  return -((rotation ?? 0) * Math.PI) / 180;
}
