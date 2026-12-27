import { describe, expect, it } from "vitest";
import type { BeamNode, BeamPathGraph } from "../api/types";
import { elements3d, pipeLine, shapeOfKind, turnOfYaw } from "../lib/lattice3d";
import { BEAM_Y } from "../lib/scene3d";
import { place } from "../pages/beam/LatticeViews";

const node = (uid: string, kind: string, s: number, length: number, angle = 0): BeamNode =>
  ({ uid, key: uid, name: uid, type: kind, element_kind: kind, index: 0, s, length, angle }) as BeamNode;
const graph = (nodes: BeamNode[]): BeamPathGraph =>
  ({ path: { uid: "p", key: "p", name: "p", type: "Beam Path" }, topology: "open", length: null, reference: null,
     dataset_uid: null, nodes, edges: [], branches_out: [], branches_in: [] }) as BeamPathGraph;

describe("a beam path in 3D from the beam model", () => {
  it("lays a straight linac along one heading at each element's s", () => {
    const placed = place(graph([node("gun", "source", 0, 0.3), node("acc", "rf_cavity", 1, 2), node("q", "quadrupole", 4, 0.2)]))!;
    expect(placed.map((p) => [p.x, p.y])).toEqual([[0, 0], [1, 0], [4, 0]]);
    const els = elements3d(placed);
    expect(els.find((e) => e.uid === "acc")!.at).toEqual([2, BEAM_Y, -0]);      // the middle of its 2 m
    expect(els.map((e) => e.shape)).toEqual(["gun", "cavity", "quadrupole"]);
  });

  it("turns the line through a dipole and puts what follows on the new heading", () => {
    const bend = Math.PI / 10;                                   // 18°
    const placed = place(graph([node("q", "quadrupole", 0, 0.2), node("d", "dipole", 1, 0.4, bend),
                                node("scr", "screen", 2.4, 0.1)]))!;
    const [, d, scr] = elements3d(placed);
    expect(d.yaw).toBeCloseTo(-bend / 2, 3);                     // the arc's middle heads half way round
    expect(scr.yaw).toBeCloseTo(-bend, 6);
    expect(scr.at[2]).toBeGreaterThan(0);                         // bent to the right of the beam: +z in the view
    expect(pipeLine(placed).length).toBeGreaterThan(12);          // the arc is drawn in steps
  });

  it("points an element's beam axis along the survey heading, and draws drifts only as pipe", () => {
    const [x, , z] = [Math.cos(0.3), 0, -Math.sin(0.3)];
    const t = turnOfYaw(0.3);
    expect(-Math.sin(t)).toBeCloseTo(x);                          // local -z turned by t
    expect(-Math.cos(t)).toBeCloseTo(z);
    const placed = place(graph([node("a", "quadrupole", 0, 0.2), node("dr", "drift", 0.2, 1), node("b", "bpm", 1.2, 0)]))!;
    expect(elements3d(placed).map((e) => e.uid)).toEqual(["a", "b"]);
    expect(shapeOfKind("unknown")).toBe("element");
    expect([shapeOfKind("generic_source"), shapeOfKind("beam_dump"), shapeOfKind("wall_current_monitor")])
      .toEqual(["gun", "dump", "monitor"]);
  });

  it("climbs through a vertical dogleg, and a septum bends too", () => {
    const up = { ...node("up", "dipole", 1, 1, 0.2), tilt: -Math.PI / 2 }, down = { ...node("down", "dipole", 4, 1, 0.2), tilt: Math.PI / 2 };
    const placed = place(graph([node("q", "quadrupole", 0, 0.2), up, down, node("s", "septum", 6, 1, 0.1), node("end", "bpm", 8, 0)]))!;
    const end = placed[4];
    expect(end.z).toBeCloseTo(2 * 5 * (1 - Math.cos(0.2)) + 2 * Math.sin(0.2), 9);
    expect(end.pitch).toBeCloseTo(0, 9);
    expect(end.yaw).toBeCloseTo(-0.1, 9);
    expect(elements3d(placed).find((e) => e.uid === "up")!.pitch).toBeCloseTo(0.1, 6);
    expect(Math.max(...pipeLine(placed).map((p) => p[1]))).toBeCloseTo(BEAM_Y + end.z, 6);
  });

  it("draws a bend the way the model's own positions go, whichever convention they were made with", () => {
    const at = (n: BeamNode, x: number, y: number, yaw: number) => ({ ...n, geometry: { x, y, yaw } });
    const line = (yaw: number) => place(graph([at(node("q", "quadrupole", 0, 0.2), 0, 0, 0), at(node("d", "dipole", 1, 1, 0.3), 1, 0, 0),
      at(node("m", "marker", 1.5, 0), 1.5, 0, yaw / 2), at(node("b", "bpm", 3, 0), 2.9, yaw, yaw)]))![1].angle;
    expect(line(-0.3)).toBe(0.3);        // MAD-X's and PALS's: to the right
    expect(line(0.3)).toBe(-0.3);        // laid out before: to the left
    expect(line(0)).toBe(0);             // the line goes straight on
  });

  it("puts a ring with no angles on a circle that turns to the right", () => {
    const g = { ...graph([node("a", "quadrupole", 0, 0), node("b", "quadrupole", 1, 0), node("c", "quadrupole", 2, 0)]), topology: "closed", length: 4 } as BeamPathGraph;
    const b = place(g)![1];
    expect([b.y < 0, b.yaw]).toEqual([true, -Math.PI / 2]);
  });
});
