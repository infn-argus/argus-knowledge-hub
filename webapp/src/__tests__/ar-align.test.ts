/** Laying a plan over the room: the maths, on a simulated room. */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { apart, farthest, fit, median, missOf, scaleOf, toPlan, toRoom, type Alignment, type Sighting } from "../scene/ar/align";
import type { Vec3 } from "../scene/types";

const real: Alignment = { yaw: 2.1, t: [3, -1.4, -6] };
const plan: [string, Vec3][] = [["GUN", [2.18, 0, 6.5]], ["DIP01", [15.03, 0, 6.5]], ["BPM03", [10.6, 0, 6.5]], ["SCN06", [16.5, 0, 7.0]]];
const see = (off: Record<string, [number, number]> = {}, k = 1): Sighting[] => plan.map(([uid, p]) => {
  const [r, d] = off[uid] ?? [0, 0];
  return { uid, plan: p, seen: toRoom(real, [p[0] * k + r, p[1], p[2] * k + d]) };
});

describe("laying a plan over the room", () => {
  it("turns the way three.js does, and back", () => {
    const o = new THREE.Object3D();
    o.rotation.y = real.yaw;
    o.position.set(...real.t);
    o.updateMatrixWorld();
    const p: Vec3 = [4, 0.5, -2], w = o.localToWorld(new THREE.Vector3(...p));
    toRoom(real, p).forEach((c, k) => expect(c).toBeCloseTo(w.getComponent(k), 9));
    toPlan(real, toRoom(real, p)).forEach((c, k) => expect(c).toBeCloseTo(p[k], 9));
  });

  it("finds where the plan lies from two marks, and says how far each other thing is from its drawing", () => {
    const s = see({ BPM03: [0.12, -0.05] }), a = fit(s.slice(0, 2))!;
    toRoom(a, [10, 0, 3]).forEach((c, k) => expect(c).toBeCloseTo(toRoom(real, [10, 0, 3])[k], 6));
    const m = missOf(a, s[2]);
    expect([m.right, m.down, m.off].map((x) => +x.toFixed(4))).toEqual([0.12, -0.05, 0.13]);
    expect(missOf(a, s[3]).off).toBeCloseTo(0, 6);
  });

  it("never stretches the plan: a room larger than it shows, half at each mark, and its scale is told", () => {
    const s = see({}, 1.05), a = fit(s.slice(0, 2))!;
    const half = (apart(s[0].seen, s[1].seen) - apart(s[0].plan, s[1].plan)) / 2;
    expect(missOf(a, s[0]).off).toBeCloseTo(half, 6);
    expect(missOf(a, s[1]).off).toBeCloseTo(half, 6);
    expect(scaleOf(s)).toBeCloseTo(1.05, 6);
  });

  it("tried anywhere, it starts at the first mark and goes towards the second", () => {
    const s: Sighting[] = [{ uid: "GUN", plan: plan[0][1], seen: [1, -1.3, -1] }, { uid: "DIP01", plan: plan[1][1], seen: [1, -1.3, -3] }];
    const a = fit(s, true)!;
    toRoom(a, plan[0][1]).forEach((c, k) => expect(c).toBeCloseTo([1, -1.3, -1][k], 6));
    toRoom(a, plan[1][1]).forEach((c, k) => expect(c).toBeCloseTo([1, -1.3, -1 - 12.85][k], 6));
  });

  it("stands an upper floor's things on the floor they were marked on", () => {
    const up = plan.slice(0, 2).map(([uid, p]) => ({ uid, plan: [p[0], 4, p[2]] as Vec3, seen: toRoom(real, p) }));
    expect(toRoom(fit(up)!, [5, 4, 5])[1]).toBeCloseTo(real.t[1], 6);
  });

  it("says nothing from one mark, or from two in the same place", () => {
    const s = see();
    expect(fit(s.slice(0, 1))).toBeNull();
    expect(fit([s[0], { ...s[0], uid: "x" }])).toBeNull();
    expect(scaleOf([s[0]])).toBeNull();
  });

  it("proposes the two farthest apart on one floor", () => {
    const m = plan.map(([uid, p]) => ({ uid, name: uid, type: "", plan: p }));
    expect(farthest([...m, { uid: "roof", name: "roof", type: "", plan: [90, 4, 0] }])!.map((x) => x.uid)).toEqual(["GUN", "SCN06"]);
    expect(farthest(m.slice(0, 1))).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});
