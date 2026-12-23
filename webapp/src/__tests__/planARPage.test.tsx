/** The AR trial page, with a stand-in for the phone: two marks lay the plan, a third is measured. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { farthest, markables, toRoom } from "../scene/ar/align";
import type { Aim } from "../scene/ar/session";
import type { SceneDocument, Vec3 } from "../scene/types";

const doc = JSON.parse(readFileSync(join(__dirname, "../../../docs/scene/fixtures/beamline.scene.json"), "utf8")) as SceneDocument;
const phone = vi.hoisted(() => ({ can: true, start: vi.fn(), scene3d: vi.fn() }));
vi.mock("../scene/ar/session", () => ({ arSupported: async () => phone.can, startAr: phone.start }));
vi.mock("../api/client", async (original) => {
  const m = await original<typeof import("../api/client")>();
  return { ...m, indoorApi: { ...m.indoorApi, scene3d: phone.scene3d } };
});
import PlanARPage from "../pages/map/PlanARPage";

const list = markables(doc), pair = farthest(list)!, third = list.find((m) => !pair.includes(m))!;
const real = { yaw: 0.7, t: [1, -1.4, 2] as Vec3 };
const at = (p: Vec3, right = 0) => toRoom(real, [p[0] + right, p[1], p[2]]);
let on: { aim: (a: Aim) => void; ended: () => void }, spot: Vec3 | null;
const view = { mark: () => spot, lay: vi.fn(), show: vi.fn(), walls: vi.fn(), stop: vi.fn() };

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={["/plans/p/ar"]}><Routes><Route path="/plans/:uid/ar" element={<PlanARPage />} /></Routes></MemoryRouter>
  </QueryClientProvider>);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const aim = (uid?: string) => act(() => on.aim({ tracking: true, floor: true, over: uid ? { uid, name: "", key: null, type: "" } : null }));

beforeEach(() => {
  localStorage.clear();
  phone.can = true;
  phone.scene3d.mockResolvedValue(doc);
  phone.start.mockReset().mockImplementation(async (_d, _o, cb) => { on = cb; return view; });
});
afterEach(cleanup);

describe("the AR trial", () => {
  it("lays the plan from two marks, measures a third, and keeps what it found", async () => {
    open();
    const start = await screen.findByRole("button", { name: "Start AR" });
    await vi.waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(start); });
    aim();
    spot = null;
    press("Mark");
    expect(screen.getByRole("status").textContent).toMatch(/Hold the phone still/);
    spot = at(pair[0].plan);
    press("Mark");
    press("Mark");                                          // the same spot again says no direction
    expect(screen.getByRole("status").textContent).toMatch(/too near/);
    spot = at(pair[1].plan);
    press("Mark");
    const laid = view.lay.mock.lastCall![0];
    toRoom(laid, third.plan).forEach((c, k) => expect(c).toBeCloseTo(at(third.plan)[k], 5));

    aim(third.uid);
    press(`Check ${third.name}`);
    expect(view.show.mock.lastCall![0]).toBe(true);         // nothing drawn over the real one
    spot = at(third.plan, 0.12);
    press("Mark");
    aim(pair[0].uid);
    press(`Mark ${pair[0].name} again`);
    spot = at(pair[0].plan, 0.03);
    press("Mark");
    act(() => on.ended());
    const said = screen.getByLabelText("Last trial").textContent!;
    expect(said).toContain(`${third.name}: 12 cm off (12 cm right, 0 cm down on the plan)`);
    expect(said).toContain(`${pair[0].name} (marked again: the phone's drift): 3 cm off`);
    expect(said).toContain("Middle 12 cm, worst 12 cm");
    cleanup();
    open();
    expect((await screen.findByLabelText("Last trial")).textContent).toBe(said);
  });

  it("choosing for one mark what the other has makes them change places", async () => {
    open();
    const [a, b] = await screen.findAllByRole("combobox") as HTMLSelectElement[];
    const was = [a.value, b.value];
    fireEvent.change(a, { target: { value: was[1] } });
    expect([a.value, b.value]).toEqual([was[1], was[0]]);
  });

  it("does not start where the browser cannot, and says what to use", async () => {
    phone.can = false;
    open();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Chrome on an Android phone/);
    expect((screen.getByRole("button", { name: "Start AR" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says when the camera was not allowed", async () => {
    phone.start.mockReset().mockRejectedValue(Object.assign(new Error("no"), { name: "NotAllowedError" }));
    open();
    const start = await screen.findByRole("button", { name: "Start AR" });
    await vi.waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(start); });
    expect(screen.getByRole("alert").textContent).toMatch(/camera was not allowed/);
  });
});
