import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indoorApi, placesApi, racksApi, type IndoorView } from "../api/client";
import { WhereCard } from "../components/WhereCard";
import { renderWith } from "../test/render";

vi.mock("react-leaflet", () => {
  const box = ({ children }: { children?: React.ReactNode }) => <div data-testid="map">{children}</div>;
  const none = () => null;
  return { MapContainer: box, TileLayer: none, CircleMarker: none, Polygon: none, Polyline: none, Tooltip: none, GeoJSON: none,
           useMap: () => ({}), useMapEvents: () => null };
});
vi.mock("../lib/geo", async (load) => ({ ...(await load<typeof import("../lib/geo")>()), FitTo: () => null }));
vi.mock("../components/PlanView", () => ({ PlanView: () => <div data-testid="plan" />, usePlanImage: () => ({ data: null }), NorthArrow: () => null }));
afterEach(() => vi.restoreAllMocks());

const nothing: IndoorView = { uid: "p", placement: null, in: [], contents: [], history: [], spot: null };
const onMap = { uid: "p", locatable: true, hidden: false, map_layer: null, location: null, route: null, outline: null, derived: null,
                observations: [], history: [] };
function mocks(view: Partial<IndoorView>, map: object = {}, rack: object | null = null) {
  vi.spyOn(indoorApi, "indoors").mockResolvedValue({ ...nothing, ...view });
  vi.spyOn(indoorApi, "levels").mockResolvedValue({ levels: [], plans: [] });
  vi.spyOn(placesApi, "location").mockResolvedValue({ ...onMap, ...map } as never);
  vi.spyOn(racksApi, "of").mockResolvedValue(rack as never);
}

describe("where it is, in one box", () => {
  it("says the place its “Located in” names, and never that it is placed nowhere", async () => {
    mocks({ said_in: { uid: "hall", key: "H-1", name: "Accelerator Hall", type: "Room" } });
    renderWith(<WhereCard uid="p" type="Ion Pump" editable />);
    expect(await screen.findByRole("link", { name: "Accelerator Hall" })).toHaveAttribute("href", "/assets/hall");
    expect(screen.queryByText(/Nobody has said where it is/)).toBeNull();
    expect(screen.getByRole("button", { name: "Move it" })).toBeInTheDocument();
    expect(screen.queryByTestId("map")).toBeNull();          // no empty map of the whole site
  });
  it("with nothing known, says so once and offers to say it", async () => {
    mocks({});
    renderWith(<WhereCard uid="p" type="Ion Pump" editable />);
    expect(await screen.findByText("Nobody has said where it is yet.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Say where it is" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set its position on the map" })).toBeInTheDocument();
    expect(screen.queryByTestId("map")).toBeNull();
  });
  it("says its rack and units once, not again as a place", async () => {
    mocks({ said_in: { uid: "r", key: "R-1", name: "Rack B12", type: "Rack" } }, {},
      { rack: { uid: "r", name: "Rack B12" }, kind: "rack", start_u: 5, height_u: 2, face: "front", shelf_uid: null });
    renderWith(<WhereCard uid="p" type="Switch" editable={false} />);
    expect(await screen.findByText(/U5–U6/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("link", { name: "Rack B12" })).toHaveLength(1));
  });
  it("is not asked of a vendor, which is nowhere", async () => {
    mocks({}, { locatable: false });
    const { container } = renderWith(<WhereCard uid="p" type="Vendor" editable />);
    await waitFor(() => expect(placesApi.location).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
