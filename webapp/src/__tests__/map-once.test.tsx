import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indoorApi, placesApi, schemasApi, workspacesApi, type MapFeature } from "../api/client";
import { boxOf, MapPage, meets, statusAfter } from "../pages/map/MapPage";
import { renderWith } from "../test/render";

// jsdom has no SVG for Leaflet to draw shapes in; what matters here is which are asked for and which are shown.
vi.mock("../lib/geo", async (real) => ({ ...(await real<typeof import("../lib/geo")>()), GeoShape: () => null }));

const point = (uid: string, lon: number, lat: number): MapFeature => ({
  type: "Feature", id: uid, geometry: { type: "Point", coordinates: [lon, lat] } as never,
  properties: { uid, key: uid, name: uid, type: "Rack", workspace_id: "w", status: "Active", map_layer: null, role: "position",
                base_m: null, top_m: null, accuracy_m: null, source: "manual" },
});
const near = point("near", 5.001, 50.001), far = point("far", 5.009, 50.009);
const answer = (features: MapFeature[], truncated = false) => ({ type: "FeatureCollection" as const, features, truncated });

describe("the map asks once for what is located", () => {
  beforeEach(() => {
    // Leaflet asks the page how large the map is, and jsdom lays nothing out.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(schemasApi, "list").mockResolvedValue([]);
    vi.spyOn(workspacesApi, "listMine").mockResolvedValue([]);
    vi.spyOn(placesApi, "layers").mockResolvedValue([]);
    vi.spyOn(placesApi, "reviews").mockResolvedValue([]);
    vi.spyOn(placesApi, "extent").mockResolvedValue({ bbox: [5, 50, 5.01, 50.01] });
  });
  afterEach(() => vi.restoreAllMocks());

  const zoomIn = async (times: number) => {
    for (let i = 0; i < times; i++) await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Zoom in" })); });
  };

  it("opens and moves with one request, and counts what is in view", async () => {
    const features = vi.spyOn(placesApi, "features").mockResolvedValue(answer([near, far]));
    const plans = vi.spyOn(indoorApi, "mapPlans").mockResolvedValue([]);
    renderWith(<MapPage />);
    await screen.findByText(/2 in view/);
    await waitFor(() => expect(plans).toHaveBeenCalledTimes(1));
    // The plans asked for are those of where the records are, not of where the map starts.
    expect(meets(plans.mock.calls[0][0], [5, 50, 5.01, 50.01])).toBe(true);
    await zoomIn(3);
    await screen.findByText(/0 in view/);
    expect(features).toHaveBeenCalledTimes(1);
    // One out of view is still found.
    fireEvent.change(screen.getByLabelText("Find on the map"), { target: { value: "far" } });
    fireEvent.click(await screen.findByRole("button", { name: /far/ }));
    await screen.findByText(/1 in view/);
    expect(features).toHaveBeenCalledTimes(1);
  });

  it("asks view by view where there is more than one answer holds", async () => {
    const features = vi.spyOn(placesApi, "features").mockImplementation(async (b) =>
      b[0] === -180 ? answer([near], true) : answer([near, far]));
    vi.spyOn(indoorApi, "mapPlans").mockResolvedValue([]);
    renderWith(<MapPage />);
    await screen.findByText(/2 in view/);
    expect(features).toHaveBeenCalledTimes(2);
    await zoomIn(1);
    await waitFor(() => expect(features).toHaveBeenCalledTimes(3));
  });

  it("still shows what is in view when asking for everything fails", async () => {
    vi.spyOn(placesApi, "features").mockImplementation(async (b) => {
      if (b[0] === -180) throw new Error("no");
      return answer([near]);
    });
    vi.spyOn(indoorApi, "mapPlans").mockResolvedValue([]);
    renderWith(<MapPage />);
    await screen.findByText(/1 in view/);
  });

  it("shows what is in use at first; a box cleared hides its records, and one ticked adds them", async () => {
    const features = vi.spyOn(placesApi, "features").mockResolvedValue(answer([near]));
    vi.spyOn(indoorApi, "mapPlans").mockResolvedValue([]);
    renderWith(<MapPage />);
    await screen.findByText(/1 in view/);
    const box = (name: string) => screen.getByRole("checkbox", { name });
    expect([box("Active"), box("Planned"), box("Provisional"), box("Retired")].map((b) => (b as HTMLInputElement).checked)).toEqual([true, true, true, false]);
    const asked = () => features.mock.calls[features.mock.calls.length - 1][1].status;
    expect(asked()).toBeUndefined();
    fireEvent.click(box("Active"));
    await waitFor(() => expect(asked()).toEqual(["Planned", "Provisional"]));
    fireEvent.click(box("Planned"));
    await waitFor(() => expect(asked()).toEqual(["Provisional"]));
    expect(box("Active")).not.toBeChecked();
    // The last one stays: an empty choice would show everything again.
    expect(box("Provisional")).toBeDisabled();
    fireEvent.click(box("Retired"));
    await waitFor(() => expect(asked()).toEqual(["Provisional", "Retired"]));
    expect(box("Provisional")).toBeEnabled();
    expect(statusAfter(["Planned", "Provisional", "Retired"], "Active")).toEqual(["Active", "Planned", "Provisional", "Retired"]);
    expect(statusAfter(["Active", "Planned", "Provisional", "Retired"], "Retired")).toBeUndefined();
  });

  it("knows the box of a point, a line and an area with a hole", () => {
    expect(boxOf(near)).toEqual([5.001, 50.001, 5.001, 50.001]);
    expect(boxOf({ geometry: { type: "LineString", coordinates: [[1, 2], [3, -1]] } as never })).toEqual([1, -1, 3, 2]);
    expect(boxOf({ geometry: { type: "Polygon", coordinates: [[[0, 0], [4, 0], [4, 5], [0, 0]], [[1, 1], [2, 1], [2, 2], [1, 1]]] } as never }))
      .toEqual([0, 0, 4, 5]);
    expect(meets([0, 0, 4, 5], [4, 5, 6, 6])).toBe(true);
    expect(meets([0, 0, 4, 5], [4.1, 0, 6, 6])).toBe(false);
  });
});
