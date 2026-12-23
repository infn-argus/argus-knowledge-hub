import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawRelations, LABELLED } from "../scene/renderers/three/relations";

const one = { a: [[0, 0, 0], [1, 2, 0], [2, 0, 0]] as [number, number, number][], type: "powers", colour: "#16a34a", says: "PS-1 powers QM-1" };
const kinds = (g: THREE.Group) => [g.children.filter((o) => o instanceof THREE.Mesh).length, g.children.filter((o) => o instanceof THREE.Sprite).length];

describe("the relations drawn", () => {
  beforeEach(() => {
    const x = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 100 }) : () => undefined), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(x as never);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("says on each arc what it is, at its top, and what it joins when pointed at", () => {
    const g = new THREE.Group();
    drawRelations(g, [one]);
    expect(kinds(g)).toEqual([1, 1]);
    expect(g.children.every((o) => o.userData.says === "PS-1 powers QM-1")).toBe(true);
    expect(g.children[1].position.y).toBeCloseTo(2);
    drawRelations(g, []);
    expect(g.children).toHaveLength(0);
  });

  it("leaves the labels out when there are too many to read", () => {
    const g = new THREE.Group();
    drawRelations(g, Array.from({ length: LABELLED + 1 }, () => one));
    expect(kinds(g)).toEqual([LABELLED + 1, 0]);
  });
});
