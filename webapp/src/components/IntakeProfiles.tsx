import { askText } from "../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, intakeApi, type IntakeKind, type IntakeProfileView } from "../api/client";
import { tr, word } from "../i18n";

/** Model profiles for guided entry (asset-model-revision §23.8, §23.12): a candidate model is evaluated on
 * the golden dataset and becomes the one used only once it passes the gate, or with a stated exception. */
export function IntakeProfiles() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["intake-profiles"], queryFn: intakeApi.profiles });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["intake-profiles"] });
    queryClient.invalidateQueries({ queryKey: ["intake-status"] });
  };
  const [kind, setKind] = useState<IntakeKind>("asset");
  const [model, setModel] = useState("");
  const [vision, setVision] = useState("");
  const create = useMutation({
    mutationFn: () => intakeApi.createProfile({ kind, model, vision_model: vision || undefined }),
    onSuccess: () => { setModel(""); setVision(""); refresh(); },
  });
  const evaluate = useMutation({ mutationFn: intakeApi.evaluateProfile, onSuccess: refresh });
  const activate = useMutation({
    mutationFn: (v: { id: string; reason: string; exception?: string }) => intakeApi.activateProfile(v.id, v.reason, v.exception),
    onSuccess: refresh,
  });
  const retire = useMutation({ mutationFn: (v: { id: string; reason: string }) => intakeApi.retireProfile(v.id, v.reason), onSuccess: refresh });
  const error = [create, evaluate, activate, retire].find((m) => m.isError)?.error;
  if (!q.data) return null;

  const onActivate = async (p: IntakeProfileView) => {
    const reason = await askText(tr("Why use {model} for {kind} entry?", { model: p.model, kind: tr(p.kind) }));
    if (!reason) return;
    const exception = p.evaluation?.passed ? undefined
      : await askText(tr("The evaluation did not pass:\n{value}\n\nState the exception, or cancel:", { value: (p.evaluation?.failures ?? []).join("\n") })) ?? undefined;
    if (!p.evaluation?.passed && !exception) return;
    activate.mutate({ id: p.id, reason, exception });
  };

  return (
    <section className="mt-8 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-lg font-semibold text-slate-900">{tr("Models for guided entry")}</h2>
      <p className="mt-1 text-sm text-slate-500">
        {tr("A model is used for describing assets, tickets or documents once it has been evaluated on the golden dataset (accuracy per field and language, injected instructions, secrets) and activated. Without an active profile the endpoint's default model is used, and every suggestion is marked as unevaluated.")}
      </p>
      <p className="mt-1 text-xs text-slate-400">
        {tr("Prompt version {prompt_version}", { prompt_version: q.data.prompt_version })}{" · "}{tr("datasets: {value}", { value: Object.entries(q.data.datasets).map(([k, d]) => tr("{k} {cases} cases ({version})", { k, cases: d.cases, version: d.version })).join(", ") })}
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-2 text-sm">
        <select value={kind} onChange={(e) => setKind(e.target.value as IntakeKind)} className="rounded border border-slate-300 px-2 py-1.5">
          <option value="asset">{tr("assets")}</option>
          <option value="ticket">{tr("tickets")}</option>
          <option value="document">{tr("documents")}</option>
        </select>
        <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={tr("model name")} className="rounded border border-slate-300 px-2 py-1.5" />
        {kind === "asset" && (
          <input value={vision} onChange={(e) => setVision(e.target.value)} placeholder={tr("vision model (optional)")} className="rounded border border-slate-300 px-2 py-1.5" />
        )}
        <button disabled={!model.trim() || create.isPending} onClick={() => create.mutate()}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">{tr("Add candidate")}</button>
      </div>
      {error && <p className="mt-2 text-xs text-red-600">{(error instanceof ApiError && (error.detail ?? JSON.stringify(error.body))) || (error as Error).message}</p>}

      <ul className="mt-3 divide-y divide-slate-100 text-sm">
        {q.data.profiles.map((p) => {
          const ev = p.evaluation;
          const stale = ev && ev.dataset_version !== p.current_dataset;
          return (
            <li key={p.id} className="py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{p.model}</span>
                <span className="text-xs text-slate-500">{word(p.kind ?? "")}{p.vision_model ? " · " + tr("vision {vision_model}", { vision_model: p.vision_model }) : ""}</span>
                <span className={`rounded px-1.5 text-[11px] ${p.status === "active" ? "bg-emerald-50 text-emerald-700" : p.status === "retired" ? "bg-slate-100 text-slate-500" : "bg-sky-50 text-sky-800"}`}>{p.status}</span>
                {ev && (
                  <span className={`rounded px-1.5 text-[11px] ${ev.passed && !stale ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
                    {stale ? tr("evaluated on an older dataset") : ev.passed ? tr("passed · {Math}%", { Math: Math.round((ev.overall ?? 0) * 100) }) : tr("did not pass · {Math}%", { Math: Math.round((ev.overall ?? 0) * 100) })}
                  </span>
                )}
                <span className="flex-1" />
                {p.status !== "retired" && (
                  <button onClick={() => evaluate.mutate(p.id)} disabled={evaluate.isPending}
                          className="rounded border border-slate-300 px-2 py-0.5 text-xs disabled:opacity-40">
                    {evaluate.isPending && evaluate.variables === p.id ? tr("Evaluating…") : tr("Evaluate")}
                  </button>
                )}
                {p.status === "candidate" && ev && !stale && (
                  <button onClick={() => onActivate(p)} className="rounded border border-slate-300 px-2 py-0.5 text-xs">{tr("Activate")}</button>
                )}
                {p.status === "active" && (
                  <button onClick={async () => { const r = await askText(tr("Why suspend it?")); if (r) retire.mutate({ id: p.id, reason: r }); }}
                          className="rounded border border-slate-300 px-2 py-0.5 text-xs">{tr("Suspend")}</button>
                )}
              </div>
              {ev && (
                <div className="mt-1 text-xs text-slate-600">
                  {Object.entries(ev.fields).map(([f, r]) => `${f.replace(/^attributes\./, "")} ${r.accuracy === null ? "–" : Math.round(r.accuracy * 100) + "%"}`).join(" · ")}
                  {Object.keys(ev.by_tag).length > 0 && <div className="text-slate-400">{tr("by tag: {value}", { value: Object.entries(ev.by_tag).map(([t, a]) => `${t} ${Math.round(a * 100)}%`).join(" · ") })}</div>}
                  <div className="text-slate-400">
                    {tr("injected instructions {injection_cases}/{injection_cases2} held", { injection_cases: ev.security.injection_cases - ev.security.injection_failures.length, injection_cases2: ev.security.injection_cases })}{" · "}{tr("secrets {secret_cases}/{secret_cases2} kept out", { secret_cases: ev.security.secret_cases - ev.security.secret_failures.length, secret_cases2: ev.security.secret_cases })}
                    {ev.latency_ms_p95 !== null ? " · " + tr("p95 {latency_ms_p95} ms", { latency_ms_p95: ev.latency_ms_p95 }) : ""}
                  </div>
                  {ev.failures.map((f) => <div key={f} className="text-amber-800">{f}</div>)}
                </div>
              )}
              {p.exception_reason && <p className="mt-1 text-xs text-amber-800">{tr("Activated with an exception: {exception_reason}", { exception_reason: p.exception_reason })}</p>}
            </li>
          );
        })}
        {q.data.profiles.length === 0 && <li className="py-2 text-sm text-slate-500">{tr("No profile yet.")}</li>}
      </ul>
    </section>
  );
}
