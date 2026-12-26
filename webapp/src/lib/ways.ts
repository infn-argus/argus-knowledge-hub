import type { WayEdge, WayNode } from "../api/client";
import { tr } from "../i18n";

/** Editing the ways to walk on a plan: what a click does, without anything drawn. All in the plan's pixels. */
export interface Net { nodes: WayNode[]; edges: WayEdge[] }
type P = { x: number; y: number };

export const KIND_NAMES: Record<WayNode["kind"], string> = {
  junction: tr("Point of the way"), door: tr("Door"), stairs: tr("Stairs"), lift: tr("Lift"), ramp: tr("Ramp"), exit: tr("Exit"), assembly: tr("Assembly point"), access: tr("Work place"),
};
/** What can lead to another plan. */
export const LEADS: WayNode["kind"][] = ["stairs", "lift", "ramp", "door", "exit"];

const far = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
const r1 = (v: number) => Math.round(v * 10) / 10;

export function nearestNode(net: Net, p: P, within: number): WayNode | null {
  let best: WayNode | null = null;
  for (const n of net.nodes) if (far(n, p) <= within && (!best || far(n, p) < far(best, p))) best = n;
  return best;
}

/** The way closest to a point, and the point of it. */
export function nearestEdge(net: Net, p: P, within: number): { edge: number; at: P } | null {
  const by = new Map(net.nodes.map((n) => [n.id, n]));
  let best: { edge: number; at: P; d: number } | null = null;
  net.edges.forEach((e, edge) => {
    const a = by.get(e.a), b = by.get(e.b);
    if (!a || !b) return;
    const dx = b.x - a.x, dy = b.y - a.y, size = dx * dx + dy * dy;
    const t = size ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / size)) : 0;
    const at = { x: r1(a.x + t * dx), y: r1(a.y + t * dy) }, d = far(p, at);
    if (d <= within && (!best || d < best.d)) best = { edge, at, d };
  });
  return best;
}

const fresh = (net: Net) => {
  const used = new Set(net.nodes.map((n) => n.id));
  let k = net.nodes.length + 1;
  while (used.has(`n${k}`)) k++;
  return `n${k}`;
};

/** The point a click stands for: one already there, a new one that splits the way clicked, or a new one. */
export function pointAt(net: Net, p: P, within: number): { net: Net; id: string } {
  const there = nearestNode(net, p, within);
  if (there) return { net, id: there.id };
  const id = fresh(net), on = nearestEdge(net, p, within * 0.7);
  if (!on) return { net: { ...net, nodes: [...net.nodes, { id, kind: "junction", x: r1(p.x), y: r1(p.y) }] }, id };
  const e = net.edges[on.edge];
  return { id, net: { nodes: [...net.nodes, { id, kind: "junction", ...on.at }],
                      edges: [...net.edges.filter((_, k) => k !== on.edge), { ...e, b: id }, { ...e, a: id }] } };
}

/** Drawing: the click's point, joined to the one before. */
export function draw(net: Net, last: string | null, p: P, within: number): { net: Net; id: string } {
  const at = pointAt(net, p, within);
  if (!last || last === at.id) return at;
  if (at.net.edges.some((e) => (e.a === last && e.b === at.id) || (e.b === last && e.a === at.id))) return at;
  return { id: at.id, net: { ...at.net, edges: [...at.net.edges, { a: last, b: at.id }] } };
}

export const setNode = (net: Net, id: string, change: Partial<WayNode>): Net =>
  ({ ...net, nodes: net.nodes.map((n) => (n.id === id ? { ...n, ...change } : n)) });
export const setEdge = (net: Net, k: number, change: Partial<WayEdge>): Net =>
  ({ ...net, edges: net.edges.map((e, i) => (i === k ? { ...e, ...change } : e)) });
export const removeEdge = (net: Net, k: number): Net => tidy({ ...net, edges: net.edges.filter((_, i) => i !== k) });
export const removeNode = (net: Net, id: string): Net =>
  tidy({ nodes: net.nodes.filter((n) => n.id !== id), edges: net.edges.filter((e) => e.a !== id && e.b !== id) });

/** Plain points that no way comes to say nothing. */
export function tidy(net: Net): Net {
  const used = new Set(net.edges.flatMap((e) => [e.a, e.b]));
  return { ...net, nodes: net.nodes.filter((n) => n.kind !== "junction" || used.has(n.id)) };
}

/** The pieces the ways are in, largest first: from one there is no way to another on this plan. */
export function pieces(net: Net): string[][] {
  const next = new Map<string, string[]>(net.nodes.map((n) => [n.id, []]));
  for (const e of net.edges) { next.get(e.a)?.push(e.b); next.get(e.b)?.push(e.a); }
  const seen = new Set<string>(), out: string[][] = [];
  for (const n of net.nodes) {
    if (seen.has(n.id)) continue;
    const piece = [n.id];
    seen.add(n.id);
    for (const id of piece) for (const o of next.get(id) ?? []) if (!seen.has(o)) { seen.add(o); piece.push(o); }
    out.push(piece);
  }
  return out.sort((a, b) => b.length - a.length);
}

/** How it is reached, for the page's address: kept from one plan to the next. */
export const routeQuery = (p: URLSearchParams): string => {
  const out = new URLSearchParams();
  for (const k of ["from", "at", "to", "steps"]) if (p.get(k)) out.set(k, p.get(k)!);
  return out.toString();
};

export const metres = (m: number) => (m < 100 ? `${Math.round(m)} m` : `${Math.round(m / 10) * 10} m`);
