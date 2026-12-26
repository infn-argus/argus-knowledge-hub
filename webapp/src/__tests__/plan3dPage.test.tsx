/** The 3D page around its drawing: finding a record and going to it, positions that are approximate, a plan that does
 *  not load. The drawing itself has no WebGL here: the renderer is a stand-in. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneDocument } from "../scene/types";

const drawn = vi.hoisted(() => ({ camera: null as null | { position: { x: number; y: number; z: number } } }));
vi.mock("three", async (original) => ({
  ...(await original<typeof import("three")>()),
  WebGLRenderer: class {
    domElement = document.createElement("canvas");
    capabilities = { getMaxAnisotropy: () => 1 };
    setPixelRatio() {} setSize() {} dispose() {}
    render(_: unknown, camera: typeof drawn.camera) { drawn.camera = camera; }
  },
}));
vi.mock("../components/PlanView", () => ({ usePlanImage: () => ({ data: undefined }) }));
vi.mock("../lib/permissions", () => ({ useRights: () => ({ can_modify: true }) }));
const { scene3d, plans } = vi.hoisted(() => ({ scene3d: vi.fn(), plans: vi.fn() }));
vi.mock("../api/client", async (original) => {
  const m = await original<typeof import("../api/client")>();
  return { ...m, indoorApi: { ...m.indoorApi, scene3d, plans } };
});
import Plan3DPage from "../pages/map/Plan3DPage";

const doc = JSON.parse(readFileSync(join(__dirname, "../../../docs/scene/fixtures/rack-room.scene.json"), "utf8")) as SceneDocument;
const rack = doc.entities.find((e) => e.kind === "rack")!.record!;

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={["/plans/p/3d"]}><Routes><Route path="/plans/:uid/3d" element={<Plan3DPage />} /></Routes></MemoryRouter>
  </QueryClientProvider>);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  scene3d.mockReset();
  plans.mockReset().mockResolvedValue([]);
});
/** The list of what is drawn, opened. */
const show = () => fireEvent.click(screen.getByRole("button", { name: "Show" }));
const ticked = (name: string | RegExp) => (screen.getByRole("checkbox", { name }) as HTMLInputElement).checked;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the 3D page", () => {
  it("finds a record by what is typed, and Enter selects it, showing its layer again", async () => {
    scene3d.mockResolvedValue(doc);
    open();
    const box = await screen.findByLabelText("Find on this plan");
    show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Racks and units" }));
    expect(ticked("Racks and units")).toBe(false);
    fireEvent.change(box, { target: { value: rack.key ?? rack.name } });
    expect(within(screen.getByLabelText("Found")).getAllByRole("button")[0].textContent).toBe(rack.key || rack.name);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(within(await screen.findByLabelText("Selected")).getByRole("link").getAttribute("href")).toBe(`/assets/${rack.uid}`);
    expect(ticked("Racks and units")).toBe(true);
    fireEvent.change(box, { target: { value: "nothing is called this" } });
    expect(screen.getByRole("status").textContent).toBe("Nothing on this plan matches.");
  });

  it("offers the approximate positions only when there are some, and says how far off the selected one may be", async () => {
    scene3d.mockResolvedValue({ ...doc, entities: doc.entities.map((e) => ({ ...e, pose: { ...e.pose, uncertainty: { ...e.pose.uncertainty, h_m: 2.04 } } })) });
    open();
    const box = await screen.findByLabelText("Find on this plan");
    show();
    expect(ticked(/Approximate positions/)).toBe(false);
    fireEvent.change(box, { target: { value: rack.key ?? rack.name } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText(/known to about 2 m/)).toBeTruthy();
  });

  it("a plan that does not load can be tried again, and the previous drawing is no longer offered", async () => {
    scene3d.mockRejectedValueOnce(new Error("no")).mockResolvedValue(doc);
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Find on this plan")).toBeTruthy();
    expect(screen.queryByText(/previous drawing/i)).toBeNull();
  });

  it("lists the open tickets of what is selected, a rack's units' too, and says why an area is restricted", async () => {
    const unit = doc.entities.find((e) => e.kind === "rack_unit" && e.parent === `asset:${rack.uid}`)!;
    const t = { uid: "t1", key: "T-1", title: "Fan is loud", state: "open", priority: "high" };
    scene3d.mockResolvedValue({ ...doc,
      entities: doc.entities.map((e) => (e.id === `asset:${rack.uid}` ? { ...e, state: { ...e.state, restricted: "Entry is interlocked", empty: true } } : e)),
      overlays: { ...doc.overlays, incidents: { items: [{ ...t, entity: unit.id, at: `asset:${rack.uid}` }] } } });
    open();
    const box = await screen.findByLabelText("Find on this plan");
    show();
    expect(ticked(/Open tickets/)).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Restricted areas/ }));
    expect(ticked("Zones")).toBe(true);
    fireEvent.change(box, { target: { value: rack.key ?? rack.name } });
    fireEvent.keyDown(box, { key: "Enter" });
    const panel = within(await screen.findByLabelText("Selected"));
    expect(panel.getByRole("link", { name: "T-1" }).getAttribute("href")).toBe("/tickets/t1");
    expect(panel.getByText("Entry is interlocked.")).toBeTruthy();
    expect(panel.getByText("Nothing is installed here now.")).toBeTruthy();
  });

  it("coming down where a cabinet stands, one is beside it", async () => {
    // The view from above looks at the middle of the plan, from the south: one comes down 5 m south of it.
    const { w, d } = doc.frame.extent, at = [w / 2, d / 2 + 5], first = doc.entities.find((e) => e.kind === "rack")!;
    const other = { ...first, id: "asset:other", record: { ...first.record!, uid: "other" }, pose: { ...first.pose, t: [at[0], 0, at[1]] } };
    const size = [vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900), vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600)];
    scene3d.mockResolvedValue({ ...doc, entities: [...doc.entities, other] });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Walk" }));
    await waitFor(() => expect(drawn.camera!.position.y).toBeCloseTo(1.65, 2), { timeout: 4000 });
    const { x, z } = drawn.camera!.position, gone = Math.hypot(x - at[0], z - at[1]);
    expect(gone).toBeGreaterThan(0.6);
    expect(gone).toBeLessThan(4);
    size.forEach((x) => x.mockRestore());
  });

  it("the view reset on foot turns about the middle of the plan: walking again starts there", async () => {
    const size = [vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900), vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600)];
    const { w, d } = doc.frame.extent;
    scene3d.mockResolvedValue(doc);
    open();
    const walk = await screen.findByRole("button", { name: "Walk" });
    const down = () => waitFor(() => expect(drawn.camera!.position.y).toBeCloseTo(1.65, 2), { timeout: 4000 });
    fireEvent.click(walk);
    await down();
    fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
    await waitFor(() => expect(drawn.camera!.position.y).toBeGreaterThan(20));
    fireEvent.click(walk);
    await down();
    expect(Math.hypot(drawn.camera!.position.x - w / 2, drawn.camera!.position.z - (d / 2 + 5))).toBeLessThan(1);
    size.forEach((x) => x.mockRestore());
  });

  it("Escape closes what lies on the drawing, the last opened first; the way back and the other floors are at the top", async () => {
    const place = { uid: "b", key: "B", name: "Main building" }, floor = (uid: string, name: string) => ({ uid, name, on_map: true, place, level: { uid, name } });
    plans.mockResolvedValue([floor("p", "Ground floor"), floor("q", "First floor"), { ...floor("z", "Elsewhere"), place: { ...place, uid: "c" } }]);
    scene3d.mockResolvedValue(doc);
    open();
    const box = await screen.findByLabelText("Find on this plan");
    expect(screen.getByRole("link", { name: "Back to the plan" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Other floors" }));
    expect(within(screen.getByRole("list", { name: "Floors" })).getAllByRole("link").map((a) => a.textContent)).toEqual(["Ground floor", "First floor"]);
    fireEvent.change(box, { target: { value: rack.key ?? rack.name } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByLabelText("Selected");
    show();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("What to show")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("Selected")).toBeNull();
  });
});
