import { describe, expect, it, vi } from "vitest";
import type { PlanLayerItem, PlanLayersView } from "../api/client";
import { beamAxis, onBeam, symbolOf } from "../lib/beamSymbols";
import { drawn } from "../pages/map/PlanLayersPage";

const el = (uid: string, kind: string, s: number | null, x: number, y: number, more: Partial<PlanLayerItem> = {}) =>
  ({ uid, key: uid, name: uid, type: kind, layer: "beamline", tickets: 0, activities: 0, x, y, turned: false, rotation: 0,
     element: { kind, length: 0.2, s }, ...more }) as PlanLayerItem;
// A line to the right, then bent down at the dipole; the correctors drawn beside the beam.
const line = [el("GUN", "gun", 0, 0, 100), el("HCOR", "corrector", 0.5, 50, 82), el("VCOR", "corrector", 0.5, 50, 118),
              el("BPM", "bpm", 1, 100, 100), el("DIP", "dipole", 2, 200, 100), el("SCN", "screen", 3, 200, 200)];
const M = 0.01;

describe("the beam on a plan", () => {
  it("goes through the elements in the order of s, not through correctors drawn beside it", () => {
    expect(beamAxis([...line].reverse(), M)).toEqual([[[0, 100], [100, 100], [200, 100], [200, 200]]]);
  });

  it("is broken where two elements are too far apart, or on different floors", () => {
    expect(beamAxis([...line, el("FAR", "bpm", 30, 2000, 100)], M)).toHaveLength(1);
    expect(beamAxis([el("A", "bpm", 0, 0, 0), el("B", "bpm", 1, 10, 0, { floor_m: 4 })], M)).toEqual([]);
  });

  it("turns an element along it and sets it on it, unless its facing was said or it stands well away", () => {
    const axis = beamAxis(line, M);
    expect(onBeam(line[1], axis, M)).toEqual({ x: 50, y: 100, rotation: 90 });
    expect(onBeam(line[5], axis, M)).toEqual({ x: 200, y: 200, rotation: 180 });
    expect(onBeam({ ...line[1], turned: true, rotation: 30 }, axis, M)).toEqual({ x: 50, y: 82, rotation: 30 });
    expect(onBeam({ ...line[1], y: 400 }, axis, M).y).toBe(400);
  });

  it("draws a symbol as long as the element along the beam, and never too thin to see", () => {
    const xs = symbolOf("cavity", 2, { x: 100, y: 100, rotation: 90 }, M).map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0);
    expect(Math.max(...xs)).toBeCloseTo(200);
    const thin = symbolOf("corrector", 0.06, { x: 0, y: 0, rotation: 90 }, 0.1).map((p) => p[0]);
    expect(Math.max(...thin) - Math.min(...thin)).toBeCloseTo(3);
  });

  it("replaces the points: symbols on a pipe that open their record, a point only for one looked for", () => {
    const v = { items: line, outlines: [], routes: [], held: {}, width_px: 300, height_px: 300, metres_per_px: M } as unknown as PlanLayersView;
    const open = vi.fn();
    const { pins, shapes } = drawn(v, new Set(["beamline"]), new Set(["BPM"]), open, () => {});
    expect(pins.map((p) => p.id)).toEqual(["BPM"]);
    expect(shapes[0].id).toBe("beam-pipe-0");
    expect(shapes.filter((s) => s.solid)).toHaveLength(6);
    shapes.find((s) => s.id === "GUN")!.onClick!();
    expect(open).toHaveBeenCalledWith(line[0]);
    expect(drawn(v, new Set(), new Set(), open, () => {}).shapes).toEqual([]);
  });
});
