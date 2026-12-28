import { describe, expect, it } from "vitest";
import type { BeamModelV2 } from "../api/types";
import { inFormulas, renameVariable } from "../pages/beam/KnobsBox";

const model = (): BeamModelV2 => ({
  schema_version: "argus.beam-model/2", model: { id: "m" }, systems: [], beams: [], paths: [], connections: [],
  variables: [{ id: "kq", value: 1 }, { id: "half", expression: "kq / 2" }],
  controllers: [{ id: "ps", variables: [{ id: "amp", value: 1 }], controls: [{ component: "Q1", parameter: "k1", expression: "amp * kq + kq>k1" }] }],
  components: [{ id: "Q1", expressions: { k2: "kq2 + kq" } }],
  datasets: [{ id: "d", values: { Q1: { physics: { k1: 1 }, expressions: { k1: '-kq + "a kq">k1' } } } }],
});

describe("renaming a variable", () => {
  it("rewrites every formula that uses it, and nothing that only looks like it", () => {
    const d = model();
    renameVariable(d, "kq", "kf");
    expect(d.variables!.map((v) => v.id)).toEqual(["kf", "half"]);
    expect(d.variables![1].expression).toBe("kf / 2");
    expect(d.controllers![0].controls![0].expression).toBe("amp * kf + kq>k1");      // a component called kq
    expect(d.components[0].expressions).toEqual({ k2: "kq2 + kf" });
    expect(d.datasets![0].values!.Q1.expressions).toEqual({ k1: '-kf + "a kq">k1' });
  });
  it("reaches every formula there is", () => {
    const seen: string[] = [];
    inFormulas(model(), (f) => { seen.push(f); return f; });
    expect(seen).toHaveLength(4);
  });
});
