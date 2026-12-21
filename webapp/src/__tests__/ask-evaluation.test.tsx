import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askEvalApi, type AskEvalRun } from "../api/client";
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

describe("Administration › Ask evaluation: endpoints and vision", () => {
  it("offers every endpoint's models, saves an endpoint without showing its key, and shows a vision run", async () => {
    const settings = { base_url: "https://ai.example/v1", api_key_set: true, models: ["llama"], release_model: null,
      vision_models: ["qwen-vl"], run_models: ["default/llama", "cloud/llama"], run_vision_models: ["default/qwen-vl", "cloud/gpt-v"],
      endpoints: [{ name: "cloud", base_url: "https://cloud.example/v1", api_key_set: true, models: ["llama"], vision_models: ["gpt-v"] }],
      embedding_model: null, rerank_model: null, judge_model: null, judge_base_url: null, judge_api_key_set: false,
      approved_hosts: [], repeats: 3, case_timeout_s: 300, max_output_tokens: null, updated_by: null, updated_at: null,
      database_configured: true };
    vi.spyOn(askEvalApi, "settings").mockResolvedValue(settings);
    const vrun: AskEvalRun = { ...run, id: "v1", kind: "vision", models: ["cloud/gpt-v"],
      summary: [{ model: "cloud/gpt-v", runs: 31, pass_rate: 0.6, pass_rate_clean: 0.81, pass_rate_degraded: 0.42,
                  field_accuracy: 0.9, text_recall: 0.93, required_found: 0.88, correct_abstention: 1, unsupported_claims: 2,
                  critical_failures: 0, completion_failures: 0, latency_p50_s: 2, latency_p95_s: 5,
                  by_task: { transcribe: 0.7, rack_units: 0.5 } }],
      report: { cases: [{ id: "ocr-nameplate@blurred", task: "transcribe", variant: "blurred", question: "A nameplate",
                          results: { "cloud/gpt-v": [{ attempt: 0, seconds: 2, answer: "VACUTRON",
                                                       scores: { passed: false, critical: [], reasons: ["text recall 0.61 below 0.85"] } }] } }] } };
    vi.spyOn(askEvalApi, "releases").mockResolvedValue({ current: "1.35.95", releases: [
      { release: "1.35.95", current: true, runs: 1, release_quality: { status: "not run" }, benchmark: { status: "not run" }, vision: vrun }] });
    vi.spyOn(askEvalApi, "runs").mockResolvedValue([vrun]);
    vi.spyOn(askEvalApi, "run").mockResolvedValue(vrun);
    Object.assign(URL, { revokeObjectURL: vi.fn() });                  // not in jsdom
    const picture = vi.spyOn(askEvalApi, "picture").mockResolvedValue("blob:picture");
    const start = vi.spyOn(askEvalApi, "start").mockResolvedValue(vrun);
    const save = vi.spyOn(askEvalApi, "saveSettings").mockResolvedValue(settings);
    renderWith(<AskEvaluationPage />);

    await screen.findByText("cloud/llama");
    expect(screen.getByText("default/llama")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("vision cloud/gpt-v"));
    fireEvent.click(screen.getByRole("button", { name: "Vision benchmark" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ kind: "vision", models: ["cloud/gpt-v"] }));

    await screen.findByText("81%");                                     // clean vs degraded
    expect(screen.getByText("42%")).toBeInTheDocument();
    expect(screen.getByText(/transcribe 70%/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("ocr-nameplate@blurred"));
    expect(screen.getByText("text recall 0.61 below 0.85")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the picture" }));
    expect(await screen.findByAltText("The picture of ocr-nameplate@blurred")).toHaveAttribute("src", "blob:picture");
    expect(picture).toHaveBeenCalledWith("ocr-nameplate@blurred");

    expect(screen.getByDisplayValue("https://cloud.example/v1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save the endpoints" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ endpoints: [
      { name: "cloud", base_url: "https://cloud.example/v1", models: ["llama"], vision_models: ["gpt-v"] }] }));
  });
});

describe("Administration › Ask evaluation: unified", () => {
  it("offers the models that are both, starts a unified run and shows both parts side by side", async () => {
    vi.spyOn(askEvalApi, "settings").mockResolvedValue({ base_url: "https://ai.example/v1", api_key_set: true,
      models: ["qwen-vl", "llama"], vision_models: ["qwen-vl"], release_model: null, run_models: ["qwen-vl", "llama"],
      run_vision_models: ["qwen-vl"], run_unified_models: ["qwen-vl"], endpoints: [], embedding_model: null,
      rerank_model: null, judge_model: null, judge_base_url: null, judge_api_key_set: false, approved_hosts: [],
      repeats: 3, case_timeout_s: 300, max_output_tokens: null, updated_by: null, updated_at: null, database_configured: true });
    const urun: AskEvalRun = { ...run, id: "u1", kind: "unified", models: ["qwen-vl"],
      summary: [{ model: "qwen-vl", runs: 55, overall: 0.66, ask_pass_rate: 0.71, ask_factual_pass_rate: 0.8,
                  ask_citation_support: 0.95, vision_pass_rate: 0.61, vision_pass_rate_clean: 0.77,
                  vision_pass_rate_degraded: 0.49, critical_failures: 1, completion_failures: 0,
                  ask_latency_p50_s: 6, vision_latency_p50_s: 3 }],
      report: { cases: [
        { id: "core-asset-owner", part: "ask", language: "en", domain: "core", severity: "high", role: "reader",
          question: "Who owns it?", results: { "qwen-vl": [{ attempt: 0, seconds: 5, answer: "Alice", steps: [],
          scores: { passed: true, critical: [], reasons: [] } }] } },
        { id: "rack-numbered@phone", part: "vision", task: "rack_units", variant: "phone", question: "A rack",
          results: { "qwen-vl": [{ attempt: 0, seconds: 3, answer: "{}", scores: { passed: false, critical: [],
          reasons: ["unit 3 gap_above_u: 0, expected 2"] } }] } }] } };
    vi.spyOn(askEvalApi, "releases").mockResolvedValue({ current: "1.35.95", releases: [
      { release: "1.35.95", current: true, runs: 1, release_quality: { status: "not run" }, benchmark: { status: "not run" },
        vision: { status: "not run" }, unified: urun }] });
    vi.spyOn(askEvalApi, "runs").mockResolvedValue([urun]);
    vi.spyOn(askEvalApi, "run").mockResolvedValue(urun);
    const start = vi.spyOn(askEvalApi, "start").mockResolvedValue(urun);
    renderWith(<AskEvaluationPage />);

    fireEvent.click(await screen.findByLabelText("unified qwen-vl"));
    expect(screen.queryByLabelText("unified llama")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Unified benchmark" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ kind: "unified", models: ["qwen-vl"] }));
    await screen.findByText("66%");
    expect(screen.getByText("71%")).toBeInTheDocument();
    expect(screen.getByText("49%")).toBeInTheDocument();
    expect(screen.getByText(/vision · rack_units · phone/)).toBeInTheDocument();
    expect(screen.getByText(/ask · en · core/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("rack-numbered@phone"));
    expect(screen.getByRole("button", { name: "Show the picture" })).toBeInTheDocument();
  });
});
