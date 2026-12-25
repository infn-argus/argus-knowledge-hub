/** Where one stands on foot (scene/footing.ts). The cases are shared with the phone app's footing_test.dart. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blocksOf, isFree, placeToStand } from "../scene/footing";
import type { SceneDocument } from "../scene/types";

const kept = JSON.parse(readFileSync(join(__dirname, "../../../docs/scene/fixtures/footing.kept.json"), "utf8")) as {
  scene: SceneDocument; cases: { name: string; wanted: [number, number]; at: [number, number]; stands: [number, number] }[] };
const blocks = blocksOf(kept.scene, 0, "detailed"), { w, d } = kept.scene.frame.extent;

describe("where one stands on foot", () => {
  it.each(kept.cases)("$name", ({ wanted, at, stands }) => {
    const [x, z] = placeToStand(blocks, wanted, at, { w, d });
    expect(isFree(blocks, [x, z])).toBe(true);
    expect(x).toBeCloseTo(stands[0], 2);
    expect(z).toBeCloseTo(stands[1], 2);
  });

  it("stays where it was asked when there is nowhere to stand", () => {
    const all = [{ at: [0, 0] as [number, number], along: [1, 0] as [number, number], half: [50, 50] as [number, number], tall: true, wall: false }];
    expect(placeToStand(all, [1, 2], [3, 4])).toEqual([1, 2]);
  });
});
