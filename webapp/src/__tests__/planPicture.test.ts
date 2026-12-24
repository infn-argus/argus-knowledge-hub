import { describe, expect, it, vi } from "vitest";
import L from "leaflet";
import { inView, planPictureWidth, widerOf, widthOnMap } from "../lib/planPicture";

describe("the plan's picture on the map", () => {
  it("is asked as small as is sharp where it is shown, and whole when none is enough", () => {
    expect(planPictureWidth({ width_px: 3000 }, 90)).toBe(512);
    expect(planPictureWidth({ width_px: 3000 }, 513)).toBe(1024);
    expect(planPictureWidth({ width_px: 3000 }, 2048)).toBe(2048);
    expect(planPictureWidth({ width_px: 3000 }, 2100)).toBeUndefined();
    expect(planPictureWidth({ width_px: 700 }, 600)).toBeUndefined();
  });
  it("does not go back to a smaller one", () => {
    expect(widerOf(1024, 512)).toBe(1024);
    expect(widerOf(512, 1024)).toBe(1024);
    expect(widerOf(undefined, 512)).toBeUndefined();
    expect(widerOf(512, undefined)).toBeUndefined();
  });
  it("is made sharper only where it is in view", () => {
    const map = { getBounds: () => L.latLngBounds([0, 0], [10, 10]) } as never;
    expect(inView(map, { corners: [[9, 12], [12, 12], [12, 9], [9, 9]] })).toBe(true);
    expect(inView(map, { corners: [[11, 12], [12, 12], [12, 9], [11, 9]] })).toBe(false);
    expect(inView(map, { corners: null })).toBe(false);
  });
  it("counts the screen's own pixels", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const map = { getZoom: () => 18, project: ([lat, lon]: [number, number]) => ({ lat, lon, distanceTo: (b: { lon: number }) => Math.abs(b.lon - lon) }) };
    expect(widthOnMap(map as never, { corners: [[0, 0], [300, 0], [300, 9], [0, 9]] })).toBe(600);
    expect(widthOnMap(map as never, { corners: null })).toBe(0);
    vi.unstubAllGlobals();
  });
});
