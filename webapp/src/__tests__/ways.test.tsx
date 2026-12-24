import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanLayersView } from "../api/client";
import type { PlanShape } from "../components/PlanView";
import { along, drawRoute, tourWay } from "../scene/renderers/three/route";
import { draw, pieces, removeNode, setEdge, type Net } from "../lib/ways";

const api = vi.hoisted(() => ({ get: vi.fn(), proposal: vi.fn(), save: vi.fn(), route: vi.fn(), search: vi.fn(), mapPlans: vi.fn(), shapes: [] as unknown[], click: null as ((x: number, y: number) => void) | null }));
vi.mock("../api/client", async (original) => {
  const m = await original<typeof import("../api/client")>();
  return { ...m, waysApi: { get: api.get, proposal: api.proposal, save: api.save, route: api.route }, indoorApi: { ...m.indoorApi, searchRecords: api.search, mapPlans: api.mapPlans } };
});
vi.mock("../components/PlanView", () => ({ PlanView: (p: { shapes: PlanShape[]; onPick?: (x: number, y: number) => void }) => { api.shapes = p.shapes; api.click = p.onPick ?? null; return <div />; } }));
import { RoutePanel, useRoute } from "../components/RoutePanel";
import { WaysEditor } from "../components/WaysEditor";

const j = (id: string, x: number, y: number) => ({ id, kind: "junction" as const, x, y });
const line: Net = { nodes: [j("a", 0, 0), j("b", 100, 0)], edges: [{ a: "a", b: "b", step_free: true }] };
const wrap = (ui: React.ReactNode, at = "/plans/p") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[at]}>{ui}</MemoryRouter></QueryClientProvider>);
beforeEach(() => { vi.clearAllMocks(); api.mapPlans.mockResolvedValue([]); });
afterEach(cleanup);

describe("editing the ways", () => {
  it("a click on a way joins it there, splitting it with what was said of it", () => {
    let d = draw(line, null, { x: 50, y: 40 }, 6);
    d = draw(d.net, d.id, { x: 50, y: 2 }, 6);
    expect(d.net.nodes.find((n) => n.id === d.id)).toMatchObject({ x: 50, y: 0 });
    expect(d.net.edges).toHaveLength(3);
    expect(d.net.edges.filter((e) => e.step_free)).toHaveLength(2);
    expect(pieces(d.net)).toHaveLength(1);
    // The same two points are not joined twice, and a point clicked is that point.
    expect(draw(d.net, "a", { x: 51, y: 1 }, 6).net.edges).toHaveLength(3);
    expect(draw(line, "a", { x: 1, y: 1 }, 6)).toEqual({ net: line, id: "a" });
  });
  it("what is removed takes its ways with it, and points nothing comes to", () => {
    expect(removeNode(line, "a")).toEqual({ nodes: [], edges: [] });
    expect(setEdge(line, 0, { closed: true }).edges[0]).toMatchObject({ closed: true, step_free: true });
  });

  const plan = { uid: "p", name: "Hall", width_px: 1000, height_px: 500, north_deg: null, place: { uid: "h", name: "H" } } as unknown as PlanLayersView;
  const none = { plan_uid: "p", version: 0, nodes: [], edges: [], metres_per_px: 0.1, confirmed_by: null, confirmed_at: null, may_edit: true, can_propose: true };
  it("what the drawing proposes is kept only when a person confirms it", async () => {
    api.get.mockResolvedValue(none);
    api.proposal.mockResolvedValue({ ...line, schematic: false });
    api.save.mockImplementation(async (_: string, w: object) => ({ ...none, ...w, version: 1, confirmed_by: "me" }));
    wrap(<WaysEditor plan={plan} onClose={vi.fn()} />);
    expect(await screen.findByText(/no route goes over this plan/)).toBeTruthy();
    fireEvent.click(screen.getByText("Propose them from the drawing"));
    expect(await screen.findByText(/check it against the place/)).toBeTruthy();
    expect(api.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Confirm these ways"));
    expect(await screen.findByText(/Confirmed by me/)).toBeTruthy();
    expect(api.save.mock.calls[0]).toEqual(["p", { ...line, version: 0 }]);
  });
  it("a proposal asked for the moment the button appears can be confirmed too", async () => {
    api.get.mockResolvedValue(none);
    api.proposal.mockResolvedValue({ ...line, schematic: false });
    // A slow machine: React stops after every piece of work to let others go first.
    let t = 0, clicked = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (t += 20));
    const watch = new MutationObserver(() => {
      const b = screen.queryByText("Propose them from the drawing");
      if (b && !clicked++) b.click();
    });
    try {
      watch.observe(document.body, { childList: true, subtree: true });
      wrap(<WaysEditor plan={plan} onClose={vi.fn()} />);
      await screen.findByText(/check it against the place/);
      expect(clicked).toBeGreaterThan(0);
      expect((screen.getByText("Confirm these ways") as HTMLButtonElement).disabled).toBe(false);
    } finally { watch.disconnect(); clock.mockRestore(); }
  });
  it("draws, says what is not joined, undoes, and warns before losing it", async () => {
    api.get.mockResolvedValue({ ...none, ...line, version: 3 });
    const close = vi.fn();
    wrap(<WaysEditor plan={plan} onClose={close} />);
    fireEvent.click(await screen.findByText("Draw"));
    await waitFor(() => expect(api.click).toBeTruthy());
    fireEvent.click(screen.getByText("Draw"));
    const at = (x: number, y: number) => waitFor(() => api.click!(x, y));
    await at(300, 300); await screen.findByText("End the line");
    await at(400, 300);
    expect(await screen.findByText(/1 part is not joined/)).toBeTruthy();
    fireEvent.click(screen.getByText("Close"));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByText(/is not saved/)).toBeTruthy();
    fireEvent.click(screen.getByText("Undo"));
    fireEvent.click(screen.getByText("Undo"));
    expect(screen.queryByText(/not joined/)).toBeNull();
    fireEvent.click(screen.getByText("Close"));
    expect(close).toHaveBeenCalled();
  });
  it("only shows them to who may not change them", async () => {
    api.get.mockResolvedValue({ ...none, ...line, version: 1, may_edit: false });
    wrap(<WaysEditor plan={plan} onClose={vi.fn()} />);
    await screen.findByText(/Only those who may change/);
    expect(api.click).toBeNull();
    expect(screen.queryByText("Confirm these ways")).toBeNull();
  });
});

describe("the way there", () => {
  function Page() { const r = useRoute(); return <><RoutePanel route={r} planUid="p" view="/3d" here={() => "p,1.00,2.00"} onWalk={vi.fn()} /><output>{useLocation().search}</output></>; }
  const end = { uid: "g", key: "GUN", name: "Gun" };
  const found = { from: null, to: end, found: true, m: 82, minutes: 1, step_free: false, unsure: ["Nobody knows."],
    restricted: [{ uid: null, key: null, name: "A restricted area", plan: "Hall", why: "Restricted", level: 3 }],
    legs: [{ plan: { uid: "p", name: "Hall", level: null, floor_m: 0 }, m: 40, points: [[0, 0], [4, 0]], by: [{ kind: "door", name: "East door", key: null, at: [4, 0] }], then: { kind: "stairs", to_plan: "First", m: 7, rise_m: 4 } },
           { plan: { uid: "q", name: "First", level: null, floor_m: 4 }, m: 42, points: [[0, 0], [4, 0]], by: [] }] };
  it("starts from where the view is, tells what it goes through, and carries on over the next plan", async () => {
    api.route.mockResolvedValue(found);
    wrap(<Page />, "/plans/p/3d?to=g");
    fireEvent.click(screen.getByText("From where the view is"));
    expect(await screen.findByText("82 m")).toBeTruthy();
    expect(api.route).toHaveBeenCalledWith({ plan: "p", x: 1, z: 2 }, "g", false);
    expect(screen.getByRole("alert").textContent).toMatch(/A restricted area.*does not know whether you may enter/);
    expect(screen.getByText("First").getAttribute("href")).toBe("/plans/q/3d?at=p%2C1.00%2C2.00&to=g");
    expect(screen.getByText(/East door/).textContent).toContain("Then the stairs to First");
    fireEvent.click(screen.getByLabelText("without steps"));
    await waitFor(() => expect(api.route).toHaveBeenLastCalledWith({ plan: "p", x: 1, z: 2 }, "g", true));
    fireEvent.click(screen.getByText("Close"));
    expect(screen.queryByText(/The way to/)).toBeNull();
  });
  it("says why there is none", async () => {
    api.route.mockResolvedValue({ from: end, to: end, found: false, reason: "The ways are not drawn yet." });
    wrap(<Page />, "/plans/p?to=g&from=h");
    expect((await screen.findByRole("alert")).textContent).toBe("The ways are not drawn yet.");
    expect(screen.queryByText("Walk it")).toBeNull();
  });
  it("is walked at its own pace, and drawn on its floor", () => {
    const way: [number, number][] = [[0, 0], [4, 0], [4, 3]];
    expect(along(way, 5)).toEqual({ at: [4, 1], done: false });
    expect(along(way, 9)).toEqual({ at: [4, 3], done: true });
    const g = drawRoute(way, 4);
    expect(g.children).toHaveLength(5);
    expect(g.children.every((c) => Math.abs(c.position.y - 4.04) < 1e-9)).toBe(true);
  });
  it("between two stops of a tour goes from where one stands to where one stands", () => {
    expect(tourWay([1, 1], [[0, 0], [4, 0], [4, 3]], [3, 2])).toEqual([[1, 1], [4, 0], [3, 2]]);
  });
});
