import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tour } from "../api/client";

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), change: vi.fn(), remove: vi.fn(), get: vi.fn() }));
vi.mock("../api/client", async (original) => ({ ...(await original<typeof import("../api/client")>()), toursApi: api }));
import { TourList, TourPlayer } from "../components/TourPanel";

const stop = (id: string, title: string, plan = "p1") => ({ id, title, text: `About ${title}`, plan_uid: plan, record_uid: null, mode: "walk" as const,
  camera: { t: [0, 1.65, 0] as [number, number, number], target: [1, 1, 1] as [number, number, number] }, dwell_s: 5, record: null, plan_name: "Hall" });
const tour: Tour = { uid: "t1", name: "Linac", description: null, published: true, version: 3, stops: [stop("a", "Gun"), stop("b", "Dump", "p2")],
  left_out: 0, may_edit: true };
const list = (props: Partial<Parameters<typeof TourList>[0]> = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>
    <TourList planUid="p1" mayEdit onPlay={vi.fn()} onShow={vi.fn()}
              viewNow={() => ({ mode: "fly", camera: { t: [1, 2, 3], target: [4, 5, 6] }, record: { uid: "k1", name: "Klystron" } })} {...props} />
  </MemoryRouter></QueryClientProvider>);

beforeEach(() => { vi.clearAllMocks(); api.list.mockResolvedValue([tour]); api.change.mockResolvedValue(tour); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("the tours of a workspace", () => {
  it("adds the view shown as a stop about what is selected, reorders, and saves over the version it read", async () => {
    list();
    fireEvent.click(await screen.findByText("Edit"));
    fireEvent.click(screen.getByText("+ Add the view shown now as a stop"));
    fireEvent.click(screen.getByLabelText("Move Klystron earlier"));
    fireEvent.click(screen.getByText("Save the tour"));
    await waitFor(() => expect(api.change).toHaveBeenCalled());
    const [uid, body] = api.change.mock.calls[0];
    expect(uid).toBe("t1");
    expect(body.version).toBe(3);
    expect(body.stops.map((s: { title: string }) => s.title)).toEqual(["Gun", "Klystron", "Dump"]);
    expect(body.stops[1]).toMatchObject({ plan_uid: "p1", record_uid: "k1", mode: "fly", camera: { t: [1, 2, 3], target: [4, 5, 6] } });
    expect(body.stops[0]).not.toHaveProperty("plan_name");
  });

  it("publishes what Ask ARGUS wrote only once somebody has read it", async () => {
    api.list.mockResolvedValue([{ ...tour, published: false, stops: [{ ...tour.stops[0], origin: "ask", basis: ["PROC-1"] }] }]);
    list();
    fireEvent.click(await screen.findByText("Edit"));
    const publish = screen.getByLabelText(/Shown to everyone/) as HTMLInputElement;
    expect(publish.disabled).toBe(true);
    fireEvent.click(screen.getByText(/1\. Gun/));
    expect(screen.getByText(/From PROC-1/)).toBeTruthy();
    fireEvent.click(screen.getByText("I have read it"));
    fireEvent.click(publish);
    fireEvent.click(screen.getByText("Save the tour"));
    await waitFor(() => expect(api.change).toHaveBeenCalled());
    expect(api.change.mock.calls[0][1]).toMatchObject({ published: true, stops: [{ origin: "ask_read" }] });
  });

  it("is only followed by who may not change it, and not shown when there is none", async () => {
    api.list.mockResolvedValue([{ ...tour, may_edit: false }]);
    const onPlay = vi.fn();
    list({ mayEdit: false, onPlay });
    fireEvent.click(await screen.findByText("▶ Linac"));
    expect(onPlay).toHaveBeenCalled();
    expect(screen.queryByText("Edit")).toBeNull();
    expect(screen.queryByText("New tour")).toBeNull();
  });

  it("deletes only when asked twice", async () => {
    api.remove.mockResolvedValue(undefined);
    list();
    fireEvent.click(await screen.findByText("Edit"));
    fireEvent.click(screen.getByText("Delete…"));
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Delete it for good"));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith("t1"));
  });
});

describe("a tour being followed", () => {
  it("goes on by itself after the time of its stop, and stops at the last", () => {
    vi.useFakeTimers();
    const onStop = vi.fn();
    const at = (k: number) => <MemoryRouter><TourPlayer tour={tour} at={k} onStop={onStop} onLeave={vi.fn()} /></MemoryRouter>;
    const { rerender } = render(at(0));
    fireEvent.click(screen.getByText("Play"));
    act(() => { vi.advanceTimersByTime(4900); });
    expect(onStop).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(200); });
    expect(onStop).toHaveBeenCalledWith(1);
    rerender(at(1));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Play")).toBeTruthy();
  });
});
