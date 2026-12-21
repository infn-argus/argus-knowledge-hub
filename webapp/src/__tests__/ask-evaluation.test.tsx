import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askEvalApi, type AskEvalRun, type AskEvalSettings } from "../api/client";
import { AskEvaluationPage } from "../pages/admin/AskEvaluation";
import { renderWith } from "../test/render";

afterEach(() => vi.restoreAllMocks());

const run: AskEvalRun = {
  id: "r1", kind: "benchmark", release: "1.35.94", commit: "abc", status: "finished", source: "upload",
  requested_by: null, models: ["m-a", "m-b"], progress: null, report_sha256: "f".repeat(64), public_sha256: null,
  error: null, created_at: "", started_at: null, finished_at: null,
  summary: [{ model: "m-a", runs: 24, pass_rate: 0.75, factual_pass_rate: 0.8, evidence_retrieval: 0.9,
              citation_support: 1, correct_abstention: 0.5, critical_failures: 1, completion_failures: 0,
              latency_p50_s: 4.2, latency_p95_s: 9.9, tokens_mean: 5100 },
            { model: "m-b", status: "unavailable", reason: "the server does not list this model" }],
  report: { cases: [{ id: "linac-moxa-4003-cables", language: "en", domain: "accelerator", severity: "critical",
                      role: "reader", question: "Which power supplies share Moxa port 4003?",
                      results: { "m-a": [{ attempt: 0, seconds: 3.1, answer: "PS-Q1, PS-Q2, PS-Q3; cables not recorded.",
                                           steps: [{ tool: "get_object", arguments: {}, result: "{}" }],
                                           scores: { passed: false, critical: [], reasons: ["required fact missing: x"] } }] } }] },
};

describe("Administration › Ask evaluation", () => {
  it("says not run for a release without a run, and drills down to a case's answer and reasons", async () => {
    vi.spyOn(askEvalApi, "settings").mockResolvedValue({ base_url: "https://ai.example/v1", api_key_set: true,
      models: ["m-a", "m-b"], release_model: "m-a", embedding_model: null, rerank_model: null, judge_model: null,
      judge_base_url: null, judge_api_key_set: false, approved_hosts: [], repeats: 3, case_timeout_s: 300,
      max_output_tokens: null, updated_by: null, updated_at: null, database_configured: false });
    vi.spyOn(askEvalApi, "releases").mockResolvedValue({ current: "1.35.95", releases: [
      { release: "1.35.95", current: true, runs: 0, release_quality: { status: "not run" }, benchmark: { status: "not run" } },
      { release: "1.35.94", current: false, runs: 1, release_quality: { status: "not run" }, benchmark: run }] });
    vi.spyOn(askEvalApi, "runs").mockResolvedValue([run]);
    vi.spyOn(askEvalApi, "run").mockResolvedValue(run);
    vi.spyOn(askEvalApi, "available").mockResolvedValue({ endpoints: [] });
    renderWith(<AskEvaluationPage />);

    await screen.findByText("1.35.95");
    // This release's four columns, 1.35.94's release-quality, vision and unified columns (and the page's sentence).
    expect(screen.getAllByText("not run")).toHaveLength(8);
    expect(screen.getByText(/No evaluation database is configured/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "finished" })[0]);
    await waitFor(() => expect(screen.getByText("75%")).toBeInTheDocument());
    expect(screen.getByText(/the server does not list this model/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("linac-moxa-4003-cables"));
    expect(screen.getByText("required fact missing: x")).toBeInTheDocument();
    expect(screen.getByText(/cables not recorded/)).toBeInTheDocument();
  });
});


const base: AskEvalSettings = {
  base_url: "https://gw68.example/v1", api_key_set: true, models: ["DeepSeek"], vision_models: [], release_model: null,
  run_models: ["default/DeepSeek"], run_vision_models: [], run_unified_models: [],
  endpoints: [{ name: "gw90", base_url: "https://gw90.example/v1", api_key_set: true, models: [], vision_models: [] }],
  embedding_model: null, rerank_model: null, judge_model: null, judge_base_url: null, judge_api_key_set: false,
  approved_hosts: [], repeats: 3, case_timeout_s: 300, max_output_tokens: null, updated_by: null, updated_at: null,
  database_configured: true,
};
const listing = { endpoints: [
  { name: "default", base_url: "https://gw68.example/v1", host: "gw68.example", error: null, same_as: null,
    models: [{ id: "dsv41-flash", role: "chat" as const }, { id: "qwen3-8b", role: "chat" as const }], not_listed: ["DeepSeek"] },
  { name: "gw90", base_url: "https://gw90.example/v1", host: "gw90.example", error: null, same_as: null,
    models: [{ id: "gemma-4-31b", role: "chat" as const }, { id: "qwen3-embedding-8b", role: "embedding" as const }], not_listed: [] }] };

function mockPage(settings = base) {
  vi.spyOn(askEvalApi, "settings").mockResolvedValue(settings);
  vi.spyOn(askEvalApi, "available").mockResolvedValue(listing);
  vi.spyOn(askEvalApi, "releases").mockResolvedValue({ current: "1.35.209", releases: [] });
  vi.spyOn(askEvalApi, "runs").mockResolvedValue([]);
}

describe("Administration › Ask evaluation: endpoints and models", () => {
  it("offers each server's own models, drops a saved name the server does not serve, and saves the choice", async () => {
    mockPage();
    const save = vi.spyOn(askEvalApi, "saveSettings").mockResolvedValue(base);
    renderWith(<AskEvaluationPage />);

    expect(await screen.findByText(/Saved but not served by this server/)).toBeInTheDocument();
    expect(screen.getByText("DeepSeek")).toBeInTheDocument();
    // Embedding models are listed apart, not offered as models to compare.
    expect(screen.getByText(/Also listed \(search index, not compared\): qwen3-embedding-8b/)).toBeInTheDocument();
    expect(screen.queryByLabelText("gw90 qwen3-embedding-8b chat")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("default dsv41-flash chat"));
    fireEvent.click(screen.getByLabelText("gw90 gemma-4-31b chat"));
    fireEvent.click(screen.getByLabelText("gw90 gemma-4-31b vision"));
    fireEvent.change(screen.getByLabelText(/Production candidate/), { target: { value: "default/dsv41-flash" } });
    fireEvent.click(screen.getByLabelText("gw68.example"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({
      base_url: "https://gw68.example/v1", models: ["dsv41-flash"], vision_models: [],
      endpoints: [{ name: "gw90", base_url: "https://gw90.example/v1", models: ["gemma-4-31b"], vision_models: ["gemma-4-31b"] }],
      release_model: "default/dsv41-flash", judge_model: null, judge_base_url: null, approved_hosts: ["gw68.example"], repeats: 3 }));
  });

  it("says why a server could not be listed, and that two endpoints are the same server", async () => {
    mockPage();
    vi.spyOn(askEvalApi, "available").mockResolvedValue({ endpoints: [
      { ...listing.endpoints[0], error: "The endpoint rejected the API key.", models: [], not_listed: [] },
      { ...listing.endpoints[1], base_url: "https://gw68.example/v1", same_as: "default" }] });
    renderWith(<AskEvaluationPage />);
    expect(await screen.findByText(/Could not list the models: The endpoint rejected the API key/)).toBeInTheDocument();
    expect(screen.getByText(/would be compared twice/)).toBeInTheDocument();
  });

  it("runs one kind at a time with the models that kind may ask", async () => {
    mockPage({ ...base, run_models: ["default/dsv41-flash", "gw90/gemma-4-31b"], run_vision_models: ["gw90/gemma-4-31b"],
               run_unified_models: ["gw90/gemma-4-31b"] });
    const start = vi.spyOn(askEvalApi, "start").mockResolvedValue({ ...run, id: "n1" });
    vi.spyOn(askEvalApi, "run").mockResolvedValue({ ...run, id: "n1" });
    renderWith(<AskEvaluationPage />);
    await screen.findByText("default/dsv41-flash");                      // the production candidate shown
    fireEvent.click(screen.getByRole("radio", { name: "Questions" }));
    const go = screen.getByRole("button", { name: "Start" });
    fireEvent.click(screen.getByLabelText("run default/dsv41-flash"));
    expect(go).toBeDisabled();                                         // a comparison needs two
    fireEvent.click(screen.getByLabelText("run gw90/gemma-4-31b"));
    fireEvent.click(go);
    await waitFor(() => expect(start).toHaveBeenCalledWith({ kind: "benchmark", models: ["default/dsv41-flash", "gw90/gemma-4-31b"] }));
    fireEvent.click(screen.getByRole("radio", { name: "Vision" }));
    expect(screen.queryByLabelText("run default/dsv41-flash")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("run gw90/gemma-4-31b"));
    fireEvent.click(go);
    await waitFor(() => expect(start).toHaveBeenLastCalledWith({ kind: "vision", models: ["gw90/gemma-4-31b"] }));
  });
});

describe("Administration › Ask evaluation: vision and unified reports", () => {
  it("shows a vision run's clean and degraded rates and a case's picture, and a unified run's two parts", async () => {
    Object.assign(URL, { revokeObjectURL: vi.fn() });                  // not in jsdom
    const vrun: AskEvalRun = { ...run, id: "v1", kind: "vision", models: ["gw90/gemma"],
      summary: [{ model: "gw90/gemma", runs: 31, pass_rate: 0.6, pass_rate_clean: 0.81, pass_rate_degraded: 0.42,
                  field_accuracy: 0.9, text_recall: 0.93, required_found: 0.88, correct_abstention: 1, unsupported_claims: 2,
                  critical_failures: 0, completion_failures: 0, latency_p50_s: 2, latency_p95_s: 5, by_task: { transcribe: 0.7 } }],
      report: { cases: [{ id: "ocr-nameplate@blurred", task: "transcribe", variant: "blurred", question: "A nameplate",
                          results: { "gw90/gemma": [{ attempt: 0, seconds: 2, answer: "VACUTRON",
                                                      scores: { passed: false, critical: [], reasons: ["text recall 0.61 below 0.85"] } }] } }] } };
    const urun: AskEvalRun = { ...run, id: "u1", kind: "unified", models: ["gw90/gemma"],
      summary: [{ model: "gw90/gemma", runs: 55, overall: 0.66, ask_pass_rate: 0.71, vision_pass_rate: 0.61,
                  vision_pass_rate_clean: 0.77, vision_pass_rate_degraded: 0.49, critical_failures: 1, completion_failures: 0 }],
      report: { cases: [] } };
    mockPage();
    vi.spyOn(askEvalApi, "releases").mockResolvedValue({ current: "1.35.209", releases: [
      { release: "1.35.209", current: true, runs: 2, release_quality: { status: "not run" }, benchmark: { status: "not run" },
        vision: vrun, unified: urun }] });
    vi.spyOn(askEvalApi, "run").mockImplementation(async (id) => (id === "v1" ? vrun : urun));
    const picture = vi.spyOn(askEvalApi, "picture").mockResolvedValue("blob:picture");
    renderWith(<AskEvaluationPage />);

    const finished = await screen.findAllByRole("button", { name: "finished" });
    fireEvent.click(finished[0]);
    await screen.findByText("81%");
    expect(screen.getByText("42%")).toBeInTheDocument();
    fireEvent.click(screen.getByText("ocr-nameplate@blurred"));
    expect(screen.getByText("text recall 0.61 below 0.85")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the picture" }));
    expect(await screen.findByAltText("The picture of ocr-nameplate@blurred")).toHaveAttribute("src", "blob:picture");
    expect(picture).toHaveBeenCalledWith("ocr-nameplate@blurred");
    fireEvent.click(finished[1]);
    await screen.findByText("66%");
    expect(screen.getByText("49%")).toBeInTheDocument();
  });
});
