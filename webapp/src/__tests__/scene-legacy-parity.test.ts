/**
 * The 3D view's geometry as the web draws it today, for the scene compiler to match (docs/3d-architecture.md §13).
 *
 * For each input scene in docs/scene/fixtures/*.view.json this composes, in world space, what Plan3DPage puts in
 * its scene: bodies (boxes, cylinders, screen faces), room and zone extrusions, routes, floor slabs, the beam pipe,
 * and the anchors relations are drawn between. The result must equal the committed *.legacy.json: the backend's
 * parity test (backend/tests/test_scene_compiler.py) compares the compiler's output with the same files, so the two
 * sides cannot drift apart. Regenerate after an intended change with SCENE_FIXTURES_WRITE=1.
 *
 * This mirrors the page's composition on purpose; it goes away with the page's own geometry (roadmap P2).
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlanSceneView } from "../api/client";
import { beamAxis, onBeam } from "../lib/beamSymbols";
import { RACK, anchors, bodyOf, deskParts, elementParts, floorOf, floorSlabs, pipeSegments, turnOf, unitBox } from "../lib/scene3d";

const DIR = join(__dirname, "../../../docs/scene/fixtures");
// As Plan3DPage and PlanLayersPage colour them.
const LAYER_COLOUR: Record<string, string> = {
  places: "#0f766e", beamline: "#dc2626", racks: "#4f46e5", fixed: "#ea580c", devices: "#64748b",
  paths: "#0891b2", zones: "#ca8a04", tickets: "#dc2626", activities: "#7c3aed",
};
const UNIT_COLOURS = ["#334155", "#1d4ed8", "#047857", "#7c3aed", "#b45309", "#be123c", "#0e7490"];
const colourOfType = (t: string) => {
  let h = 0;
  for (const c of t) h = (h * 17 + c.charCodeAt(0)) >>> 0;
  return UNIT_COLOURS[h % UNIT_COLOURS.length];
};

type V3 = [number, number, number];
interface Body { owner: string | null; part: string; prim: "box" | "cylinder" | "plane"; centre: V3; size: V3; yaw: number;
  colour: string; opacity: number }
interface Legacy {
  bodies: Body[];
  extrusions: { owner: string | null; kind: string; points: [number, number][]; base_y: number; height: number }[];
  polylines: { owner: string; points: V3[] }[];
  tubes: { from: V3; to: V3; radius: number }[];
  anchors: Record<string, V3>;
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6 + 0;   // + 0: no -0 in the files
const v3 = (v: number[]) => v.map(r6) as V3;

/** A point of a group's frame (at `g`, turned `yaw` about +Y) in world space — what three.js does with g.add(mesh). */
const world = (g: V3, yaw: number, p: V3): V3 => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [g[0] + c * p[0] + s * p[2], g[1] + p[1], g[2] - s * p[0] + c * p[2]];
};

export function legacyOf(v: PlanSceneView): Legacy {
  const out: Legacy = { bodies: [], extrusions: [], polylines: [], tubes: [], anchors: {} };
  const body = (owner: string | null, part: string, prim: Body["prim"], g: V3, yaw: number, at: V3, size: V3,
                colour: string, opacity = 1) =>
    out.bodies.push({ owner, part, prim, centre: v3(world(g, yaw, at)), size: v3(size), yaw: r6(yaw), colour, opacity });

  for (const s of [...v.outlines, ...(v.drawn_rooms ?? [])]) {
    const room = s.layer === "places";
    const pts = s.points.map(([x, y]) => floorOf(v, x, y).map(r6) as [number, number]);
    const floorY = s.floor_m ?? 0;
    const base = floorY > 0 ? floorY : 0;
    out.extrusions.push({ owner: s.uid ?? null, kind: room ? "room" : "zone", points: pts, base_y: r6(base), height: room ? 2.8 : 0.03 });
    if (floorY > 0) out.extrusions.push({ owner: s.uid ?? null, kind: "room_slab", points: pts, base_y: r6(base - 0.2), height: 0.2 });
  }
  for (const r of v.routes) {
    out.polylines.push({ owner: r.uid, points: r.points.map(([x, y]) => { const [wx, wz] = floorOf(v, x, y); return v3([wx, 0.08, wz]); }) });
  }

  const unitsOf = new Map<string, PlanSceneView["units"]>();
  for (const u of v.units) unitsOf.set(u.rack_uid, [...(unitsOf.get(u.rack_uid) ?? []), u]);
  const axis = beamAxis(v.items, v.metres_per_px);
  const pipePoints: { s: number; at: V3 }[] = [];
  for (const i of v.items) {
    const stands = onBeam(i, axis, v.metres_per_px);
    const [x, z] = floorOf(v, stands.x, stands.y);
    const g: V3 = [x, i.floor_m ?? 0, z];
    const yaw = turnOf(stands.rotation);
    if (i.shape === "desk") {
      for (const pt of deskParts(i)) {
        const owner = pt.uid && pt.uid !== i.uid ? pt.uid : i.uid;
        body(owner, pt.part, "box", g, yaw, [pt.x, pt.y, pt.z], [pt.w, pt.h, pt.d], pt.colour);
        if (pt.part === "screen") {
          body(owner, "screen_face", "plane", g, yaw, [pt.x, pt.y, pt.z + pt.d / 2 + 0.002], [pt.w - 0.03, pt.h - 0.03, 0], "#38bdf8", 0.55);
        }
      }
      continue;
    }
    if (i.element) {
      for (const pt of elementParts(i.element.kind, i.element.length)) {
        body(i.uid, pt.part, pt.round ? "cylinder" : "box", g, yaw, [pt.x, pt.y, pt.z],
             pt.round ? [pt.w, pt.w, pt.d] : [pt.w, pt.h, pt.d], pt.colour, pt.opacity ?? 1);
      }
      if (i.element.s != null) pipePoints.push({ s: i.element.s, at: [x, 1.2 + (i.floor_m ?? 0), z] });
      continue;
    }
    const b = bodyOf(i);
    const rack = i.layer === "racks";
    body(i.uid, rack ? "cabinet" : "body", "box", g, yaw, [0, rack ? RACK.base + b.h / 2 : b.y, 0], [b.w, b.h, b.d],
         rack ? "#1e293b" : LAYER_COLOUR[i.layer], rack ? 0.25 : 1);
    if (rack) {
      for (const u of unitsOf.get(i.uid) ?? []) {
        const ub = unitBox(u, b.h);
        const zero = u.kind === "zero_u" || u.start_u == null;
        body(u.uid, "unit", "box", g, yaw, [zero ? RACK.w / 2 - 0.06 : 0, ub.y, ub.dz],
             [zero ? 0.05 : RACK.w - 0.08, ub.h - 0.004, zero ? 0.05 : 0.3], colourOfType(u.type));
      }
    }
  }
  const slabs = floorSlabs(v.items.map((i) => ({ at: floorOf(v, i.x, i.y) as [number, number], floor: i.floor_m ?? 0 })),
    [...v.outlines, ...(v.drawn_rooms ?? [])].map((o) => o.floor_m ?? 0));
  for (const sl of slabs) {
    const w = sl.x1 - sl.x0, d = sl.z1 - sl.z0;
    out.bodies.push({ owner: null, part: "floor_slab", prim: "box", centre: v3([sl.x0 + w / 2, sl.floor - 0.1, sl.z0 + d / 2]),
                      size: v3([w, 0.2, d]), yaw: 0, colour: "#cbd5e1", opacity: 0.55 });
  }
  for (const [a, b] of pipeSegments(pipePoints)) out.tubes.push({ from: v3(a), to: v3(b), radius: 0.025 });
  for (const [uid, p] of anchors(v)) out.anchors[uid] = v3(p);
  return out;
}

const fixtures = readdirSync(DIR).filter((f) => f.endsWith(".view.json")).sort();

describe("the 3D view's geometry today (the scene compiler's parity reference)", () => {
  it("has fixtures", () => expect(fixtures.length).toBeGreaterThan(0));
  for (const f of fixtures) {
    it(f, () => {
      const v = JSON.parse(readFileSync(join(DIR, f), "utf8")) as PlanSceneView;
      const got = legacyOf(v);
      const file = join(DIR, f.replace(".view.json", ".legacy.json"));
      if (process.env.SCENE_FIXTURES_WRITE) writeFileSync(file, JSON.stringify(got, null, 1) + "\n");
      expect(got).toEqual(JSON.parse(readFileSync(file, "utf8")));
    });
  }
});
