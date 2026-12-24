import L from "leaflet";
import type { FloorPlanView } from "../api/client";

/** The widths a plan's picture is also kept at (backend services/indoor.PICTURE_WIDTHS). */
const WIDTHS = [512, 1024, 2048];

/** How wide the plan is on the screen now, in its pixels (a dense screen has more than the map counts). */
export function widthOnMap(map: L.Map, plan: Pick<FloorPlanView, "corners">): number {
  if (!plan.corners) return 0;
  const [a, b] = [plan.corners[0], plan.corners[1]].map((c) => map.project([c[1], c[0]], map.getZoom()));
  return a.distanceTo(b) * (window.devicePixelRatio || 1);
}

/** Whether some of the plan is on the screen. */
export function inView(map: L.Map, plan: Pick<FloorPlanView, "corners">): boolean {
  return !!plan.corners && map.getBounds().intersects(L.latLngBounds(plan.corners.map((c) => [c[1], c[0]] as [number, number])));
}

/** The picture to ask for where the plan is that wide: the smallest that is sharp there; undefined: the whole one. */
export function planPictureWidth(plan: Pick<FloorPlanView, "width_px">, onScreen: number): number | undefined {
  const w = WIDTHS.find((x) => x >= onScreen);
  return w !== undefined && w < plan.width_px ? w : undefined;
}

/** Once a sharper picture is there, zooming out does not go back to a smaller one. */
export function widerOf(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? undefined : Math.max(a, b);
}
