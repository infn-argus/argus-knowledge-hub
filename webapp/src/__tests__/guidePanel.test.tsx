import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tour } from "../api/client";
import type { ChatEvent } from "../api/types";

const api = vi.hoisted(() => ({ status: vi.fn(), conversationActions: vi.fn(), applyActions: vi.fn(), stream: vi.fn() }));
vi.mock("../api/client", async (original) => {
  const real = await original<typeof import("../api/client")>();
  return { ...real, aiApi: { ...real.aiApi, status: api.status, conversationActions: api.conversationActions, applyActions: api.applyActions }, streamChat: api.stream };
});
import { GuidePanel } from "../components/GuidePanel";
import { TourPlayer } from "../components/TourPanel";
import { langOf, speak, voiceFor, voicesFor } from "../lib/speech";

const now = { plan_uid: "p1", mode: "walk" as const, camera: { t: [0, 1.65, 0] as [number, number, number], target: [1, 1, 1] as [number, number, number] },
              record_uid: "k1", tour_uid: null, stop: null };
const view = { plan_uid: "p2", record_uid: "g1", also: [], mode: "walk" as const, camera: now.camera, overlay: null };
const action = { id: "a1", number: 1, turn_seq: 0, kind: "tour" as const, summary: "Tour “Hall”: 2 stops", status: "proposed" as const, result: null, error: null, reason: null };
const panel = (onView = vi.fn(), props = {}) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>
    <GuidePanel now={() => now} touring={false} mayEdit onView={onView} {...props} /></MemoryRouter></QueryClientProvider>);
  return onView;
};
const plays = (...events: ChatEvent[]) => api.stream.mockImplementation(async (_b: unknown, on: (e: ChatEvent) => void) => { events.forEach(on); });
const ask = async (q: string) => {
  fireEvent.change(await screen.findByLabelText("Ask about what you see"), { target: { value: q } });
  fireEvent.click(screen.getByText("Ask"));
};

beforeEach(() => { vi.clearAllMocks(); api.status.mockResolvedValue({ validated: true, enabled: true, has_asr: false }); api.conversationActions.mockResolvedValue([action]); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Ask ARGUS beside the 3D view", () => {
  it("says where the person is, moves the view, and keeps a tour only when it is applied", async () => {
    plays({ type: "conversation", id: "c1", title: "x" }, { type: "step_start", index: 0, tool: "show_in_3d", arguments: {} }, { type: "view", view },
      { type: "proposal", action }, { type: "text", text: "Here is the gun." }, { type: "done", answer: "Here is the gun.", steps: [], stopped: "answered", error: null, seconds: 1 });
    api.applyActions.mockResolvedValue([{ ...action, status: "applied", result: { uid: "t1", path: "/plans/p1/3d?tour=t1&stop=1" } }]);
    const onView = panel();
    await ask("Show me the gun");
    await screen.findByText("Here is the gun.");
    expect(api.stream.mock.calls[0][0]).toMatchObject({ question: "Show me the gun", scene: now, voice: false });
    expect(onView).toHaveBeenCalledWith(view);
    expect(api.applyActions).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText("Apply all"));
    expect((await screen.findByText("Follow the draft")).getAttribute("href")).toBe("/plans/p1/3d?tour=t1&stop=1");
    await ask("And the pump?");
    await waitFor(() => expect(api.stream.mock.calls[1][0].conversation_id).toBe("c1"));
  });

  it("says when an answer rests on nothing, and why there is none", async () => {
    plays({ type: "done", answer: "A guess.", steps: [], stopped: "answered", error: null, seconds: 1 });
    panel();
    await ask("What is this?");
    await screen.findByText("Nothing was looked up for this answer.");
    plays({ type: "done", answer: "", steps: [], stopped: "failed", error: "The model is not reachable", seconds: 1 });
    await ask("Again");
    expect((await screen.findByRole("alert")).textContent).toContain("not reachable");
  });

  it("is not offered without a working model, nor making a tour to who may not", async () => {
    panel(vi.fn(), { mayEdit: false });
    await screen.findByText("What am I looking at?");
    expect(screen.queryByText("Make a tour of this floor")).toBeNull();
    cleanup();
    api.status.mockResolvedValue({ validated: false, enabled: false });
    panel();
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText("Ask about what you see")).toBeNull();
  });
});

describe("a tour read aloud", () => {
  const stop = (id: string) => ({ id, title: id, text: "The pump cools the gun.", plan_uid: "p1", record_uid: null, mode: "walk" as const, camera: now.camera, dwell_s: 5 });
  const tour: Tour = { uid: "t1", name: "Hall", description: null, published: false, version: 1, stops: [stop("a"), stop("b")], left_out: 0, may_edit: true };

  it("goes on when the words are said, not before, and is quiet when left", async () => {
    vi.useFakeTimers();
    const said: { text: string; lang?: string; onend?: () => void }[] = [], cancel = vi.fn();
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
    vi.stubGlobal("speechSynthesis", { speak: (u: (typeof said)[0]) => said.push(u), cancel });
    const onStop = vi.fn();
    const { unmount } = render(<MemoryRouter><TourPlayer tour={tour} at={0} onStop={onStop} onLeave={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByText("Read aloud"));
    fireEvent.click(screen.getByText("Play"));
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(onStop).not.toHaveBeenCalled();
    expect(said[said.length - 1]).toMatchObject({ text: "a. The pump cools the gun.", lang: "en-GB" });
    await act(async () => { said[said.length - 1].onend!(); await vi.advanceTimersByTimeAsync(1500); });
    expect(onStop).toHaveBeenCalledWith(1);
    cancel.mockClear();
    unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it("knows the language it is written in", () => {
    expect(langOf("Qui la pompa raffredda il cannone, che è nel bunker.")).toBe("it");
    expect(langOf("Here the pump cools the gun.")).toBe("en");
  });

  it("reads with the best voice on the device, or the one chosen, and never sends the text online by itself", async () => {
    localStorage.clear();
    const voice = (name: string, lang: string, localService = true) => ({ name, lang, voiceURI: name, localService, default: false });
    const said: { voice?: { name: string } }[] = [];
    let has = [voice("Google italiano", "it-IT", false), voice("Eddy (Italian (Italy))", "it-IT"), voice("Alice", "it-IT"), voice("Federica (Premium)", "it-IT"),
               voice("Bells", "en-US"), voice("Daniel", "en-GB")];
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
    vi.stubGlobal("speechSynthesis", { getVoices: () => has, speak: (u: (typeof said)[0]) => said.push(u), cancel: vi.fn() });
    expect(voicesFor("it").map((v) => v.name)).toEqual(["Federica (Premium)", "Alice", "Eddy (Italian (Italy))", "Google italiano"]);
    expect(voicesFor("en").map((v) => v.name)).toEqual(["Daniel"]);
    render(<MemoryRouter><TourPlayer tour={{ ...tour, stops: [{ ...stop("a"), text: "Qui la pompa raffredda il cannone, che è nel bunker." }] }} at={0} onStop={vi.fn()} onLeave={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByText("Read aloud"));
    expect(said[0].voice?.name).toBe("Federica (Premium)");
    fireEvent.change(screen.getByLabelText("Italian voice"), { target: { value: "Alice" } });
    expect(said[said.length - 1].voice?.name).toBe("Alice");
    expect(voiceFor("it")?.name).toBe("Alice");
    localStorage.clear();
    has = [voice("Google italiano", "it-IT", false)];
    const before = said.length;
    expect(await speak("Qui la pompa raffredda il cannone, che è nel bunker.")).toBe(false);
    expect(said.length).toBe(before);
    localStorage.clear();
  });
});
