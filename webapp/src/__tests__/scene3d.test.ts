import { describe, expect, it } from "vitest";
import { BEAM_Y, arc, drawnRelations, elementParts, planPointOf, turnOf, turned } from "../lib/scene3d";

const v = {
  relations: [{ from: "ups", to: "srv", type: "powers" }, { from: "srv", to: "ups", type: "monitors" }, { from: "ups", to: "rk", type: "powers" }],
};

describe("the 3D view's geometry", () => {
  it("draws an arc between the ends, higher when they are farther apart", () => {
    const near = arc([0, 1, 0], [1, 1, 0]);
    const far = arc([0, 1, 0], [20, 1, 0]);
    expect(near[0]).toEqual([0, 1, 0]);
    expect(far[far.length - 1]).toEqual([20, 1, 0]);
    expect(Math.max(...far.map((p) => p[1]))).toBeGreaterThan(Math.max(...near.map((p) => p[1])));
  });

  it("keeps the relation types chosen, and with a record selected only its own", () => {
    expect(drawnRelations(v, new Set(["powers"]), null, true)).toHaveLength(2);
    expect(drawnRelations(v, new Set(["powers", "monitors"]), "srv", true)).toHaveLength(2);
    expect(drawnRelations(v, new Set(["powers", "monitors"]), "srv", false)).toHaveLength(3);
  });
});

describe("a facing", () => {
  it("turns clockwise on the plan as seen from above", () => {
    expect(turnOf(90)).toBeCloseTo(-Math.PI / 2);
    expect(turnOf(undefined)).toBeCloseTo(0);
  });
});

describe("the beamline in 3D", () => {
  it("draws each kind as its simple shape, its own length along the beam, at the beam's height", () => {
    const cavity = elementParts("cavity", 2.8)[0];
    expect(cavity.round && cavity.d === 2.8 && cavity.y === BEAM_Y).toBe(true);
    expect(elementParts("quadrupole", null)[0].d).toBe(0.15);           // a usual length when none is said
    expect(elementParts("screen", null).map((p) => p.part)).toEqual(["screen", "actuator"]);
    expect(elementParts("something", 0.5)[0].part).toBe("element");
  });
});

describe("moving a record in 3D", () => {
  it("takes the point of the plan under the floor, kept on the plan, and turns by steps", () => {
    const v = { metres_per_px: 0.05, width_px: 400, height_px: 200 };
    expect(planPointOf(v, 5, 2.5)).toEqual({ x: 100, y: 50 });
    expect(planPointOf(v, -3, 50)).toEqual({ x: 0, y: 200 });
    expect(turned(350, 15)).toBe(5);
    expect(turned(undefined, -15)).toBe(345);
    expect(turned(90, 180)).toBe(270);
  });
});
