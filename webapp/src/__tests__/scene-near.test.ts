/** What is close together on the screen, and whose names are shown. */
import { describe, expect, it } from "vitest";
import { namesShown, short, together, type Named } from "../scene/near";

const name = (uid: string, x: number, y: number, far: number): Named => ({ uid, text: `Pump ${uid}`, x, y, far });

describe("close together", () => {
  it("points near one another are one group, one behind the eye is with nobody", () => {
    expect(together([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 10, y: 5 }, { x: Infinity, y: Infinity }, { x: Infinity, y: Infinity }], 20))
      .toEqual([[0, 2], [1], [3], [4]]);
  });
});

describe("names", () => {
  it("the selection first, then the nearest, none over another, and only so many", () => {
    const all = [name("far", 300, 0, 9), name("near", 0, 0, 1), name("under", 5, 5, 2), name("picked", 600, 0, 50)];
    expect(namesShown(all, 8, "picked").map((n) => n.uid)).toEqual(["picked", "near", "far"]);
    expect(namesShown(all, 2, "picked").map((n) => n.uid)).toEqual(["picked", "near"]);
  });
  it("what is behind a wall is not named, the selection is; looking behind walls stops somewhere", () => {
    let asked = 0;
    const all = Array.from({ length: 40 }, (_, k) => name(`n${k}`, k * 200, 0, k));
    expect(namesShown(all, 8, "n5", () => { asked += 1; return true; }, 10).map((n) => n.uid)).toEqual(["n5"]);
    expect(asked).toBe(10);
  });
  it("a long one is cut", () => expect(short("Alimentatore del quadrupolo PS-Q1", 14)).toBe("Alimentatore\u2026"));
});
