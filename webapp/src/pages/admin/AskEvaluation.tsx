import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, askEvalApi, type AskEvalAvailable, type AskEvalKind, type AskEvalRow, type AskEvalRun,
         type AskEvalSettings } from "../../api/client";
import { Tr, tr, trn, word } from "../../i18n";

const pct = (v?: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const sec = (v?: number | null) => (v == null ? "—" : v.toFixed(1));

function problem(e: unknown): string {
  if (e instanceof ApiError) {
    const d = (e.body as { detail?: unknown })?.detail;
    if (typeof d === "string") return d;
  }
  return e instanceof Error ? e.message : tr("It did not work.");
}

/** The release table: one row per model, every number traceable to the cases below it. */
export function EvalTable({ rows }: { rows: AskEvalRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            {[tr("Model"), tr("Runs"), tr("Pass"), tr("Facts"), tr("Evidence"), tr("Citation support"), tr("Abstention"), tr("Critical"), tr("Incomplete"),
              "p50 s", "p95 s", tr("Tokens/case")].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => r.status ? (
            <tr key={r.model} className="border-b border-slate-100">
              <td className="px-2 py-1 font-medium">{r.model}</td>
              <td colSpan={11} className="px-2 py-1 text-amber-700"><b>{word(r.status ?? "")}</b>{r.reason ? `: ${r.reason}` : ""}</td>
            </tr>
          ) : (
            <tr key={r.model} className="border-b border-slate-100">
              <td className="px-2 py-1 font-medium">{r.model}{r.served_models?.length ? <span className="block text-[10px] text-slate-400">{r.served_models.join(", ")}</span> : null}</td>
              <td className="px-2 py-1">{r.runs}{r.skipped ? " " + tr("(+{skipped} skipped)", { skipped: r.skipped }) : ""}</td>
              <td className="px-2 py-1">{pct(r.pass_rate)}</td>
              <td className="px-2 py-1">{pct(r.factual_pass_rate)}</td>
              <td className="px-2 py-1">{pct(r.evidence_retrieval)}</td>
              <td className="px-2 py-1">{pct(r.citation_support)}</td>
              <td className="px-2 py-1">{pct(r.correct_abstention)}</td>
              <td className={`px-2 py-1 ${r.critical_failures ? "font-semibold text-red-700" : ""}`}>{r.critical_failures}</td>
              <td className="px-2 py-1">{r.completion_failures}</td>
              <td className="px-2 py-1">{sec(r.latency_p50_s)}</td>
              <td className="px-2 py-1">{sec(r.latency_p95_s)}</td>
              <td className="px-2 py-1">{r.tokens_mean ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A vision run's table: how well each model reads the pictures, clean and degraded. */
export function VisionTable({ rows }: { rows: AskEvalRow[] }) {
  const heads = [tr("Model"), tr("Runs"), tr("Pass"), tr("Clean"), tr("Degraded"), tr("Fields"), tr("Text recall"), tr("Required"), tr("Abstention"),
                 tr("Invented"), tr("Critical"), tr("Incomplete"), "p50 s", "p95 s"];
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            {heads.map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => r.status ? (
            <tr key={r.model} className="border-b border-slate-100">
              <td className="px-2 py-1 font-medium">{r.model}</td>
              <td colSpan={heads.length - 1} className="px-2 py-1 text-amber-700"><b>{word(r.status ?? "")}</b>{r.reason ? `: ${r.reason}` : ""}</td>
            </tr>
          ) : (
            <tr key={r.model} className="border-b border-slate-100">
              <td className="px-2 py-1 font-medium">{r.model}
                {r.by_task && <span className="block text-[10px] text-slate-400">
                  {Object.entries(r.by_task).map(([t, v]) => `${t} ${pct(v)}`).join(" · ")}</span>}</td>
              <td className="px-2 py-1">{r.runs}</td>
              <td className="px-2 py-1">{pct(r.pass_rate)}</td>
              <td className="px-2 py-1">{pct(r.pass_rate_clean)}</td>
              <td className="px-2 py-1">{pct(r.pass_rate_degraded)}</td>
              <td className="px-2 py-1">{pct(r.field_accuracy)}</td>
              <td className="px-2 py-1">{pct(r.text_recall)}</td>
              <td className="px-2 py-1">{pct(r.required_found)}</td>
              <td className="px-2 py-1">{pct(r.correct_abstention)}</td>
              <td className="px-2 py-1">{r.unsupported_claims}</td>
              <td className={`px-2 py-1 ${r.critical_failures ? "font-semibold text-red-700" : ""}`}>{r.critical_failures}</td>
              <td className="px-2 py-1">{r.completion_failures}</td>
              <td className="px-2 py-1">{sec(r.latency_p50_s)}</td>
              <td className="px-2 py-1">{sec(r.latency_p95_s)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A unified run's table: each model's Ask and vision results side by side, and the overall score (their mean). */
export function UnifiedTable({ rows }: { rows: AskEvalRow[] }) {
  const heads = [tr("Model"), tr("Runs"), tr("Overall"), tr("Ask pass"), tr("Facts"), tr("Citations"), tr("Vision pass"), tr("Clean"), tr("Degraded"),
                 tr("Critical"), tr("Incomplete"), tr("Ask p50 s"), tr("Vision p50 s")];
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            {heads.map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => r.status ? (
            <tr key={r.model} className="border-b border-slate-100">
              <td className="px-2 py-1 font-medium">{r.model}</td>
              <td colSpan={heads.length - 1} className="px-2 py-1 text-amber-700"><b>{word(r.status ?? "")}</b>{r.reason ? `: ${r.reason}` : ""}</td>
            </tr>
          ) : (
            <tr key={r.model} className="border-b border-slate-100">
              <td className="px-2 py-1 font-medium">{r.model}</td>
              <td className="px-2 py-1">{r.runs}</td>
              <td className="px-2 py-1 font-semibold">{pct(r.overall)}</td>
              <td className="px-2 py-1">{pct(r.ask_pass_rate)}</td>
              <td className="px-2 py-1">{pct(r.ask_factual_pass_rate)}</td>
              <td className="px-2 py-1">{pct(r.ask_citation_support)}</td>
              <td className="px-2 py-1">{pct(r.vision_pass_rate)}</td>
              <td className="px-2 py-1">{pct(r.vision_pass_rate_clean)}</td>
              <td className="px-2 py-1">{pct(r.vision_pass_rate_degraded)}</td>
              <td className={`px-2 py-1 ${r.critical_failures ? "font-semibold text-red-700" : ""}`}>{r.critical_failures}</td>
              <td className="px-2 py-1">{r.completion_failures}</td>
              <td className="px-2 py-1">{sec(r.ask_latency_p50_s)}</td>
              <td className="px-2 py-1">{sec(r.vision_latency_p50_s)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The picture a vision case showed the model, drawn again by the server (it is deterministic). */
function VisionPicture({ item }: { item: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let made: string | null = null;
    askEvalApi.picture(item).then((u) => { made = u; setUrl(u); }).catch(() => setFailed(true));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [item]);
  if (failed) return <p className="text-xs text-slate-400">{tr("The picture could not be drawn.")}</p>;
  return url ? <img src={url} alt={tr("The picture of {item}", { item })} className="my-2 max-h-80 rounded border border-slate-200" />
             : <p className="text-xs text-slate-400">{tr("Drawing the picture…")}</p>;
}

function Status({ run }: { run: AskEvalRun | { status: string } }) {
  if (!("id" in run)) return <span className="text-slate-500">{tr("not run")}</span>;
  const p = run.progress;
  return (
    <span>
      <span className={run.status === "finished" ? "text-emerald-700" : run.status === "failed" ? "text-red-700" : "text-amber-700"}>
        {word(run.status ?? "")}
      </span>
      {run.status === "running" && p?.total ? ` ${p.done ?? 0}/${p.total}` : ""}
    </span>
  );
}

/** One run's drill-down: each case, each model's answer, lookups and the reasons for its grade. */
function RunDetail({ id }: { id: string }) {
  const run = useQuery({ queryKey: ["ask-eval-run", id], queryFn: () => askEvalApi.run(id),
                         refetchInterval: (q) => (["queued", "running"].includes(q.state.data?.status ?? "") ? 4000 : false) });
  const [busy, setBusy] = useState("");
  if (!run.data) return <p className="text-sm text-slate-500">{tr("Loading the run…")}</p>;
  const r = run.data;
  const save = async (fmt: "json" | "md" | "html", isPublic: boolean) => {
    setBusy(fmt);
    try {
      const url = await askEvalApi.download(r.id, fmt, isPublic);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ask-eval-${r.release}-${r.id}${isPublic ? "-public" : ""}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy("");
    }
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cases: any[] = r.report?.cases ?? [];
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">
        {word(r.kind ?? "")}{" · "}{tr("ARGUS {release}", { release: r.release })}{" · "}{tr("commit {commit}", { commit: r.commit?.slice(0, 12) ?? "?" })}{" · "}{r.source}
        {r.report_sha256 && <>{" · "}{tr("SHA-256")}{" "}<code>{r.report_sha256.slice(0, 16)}…</code></>}
      </p>
      {r.error && <pre className="whitespace-pre-wrap rounded bg-red-50 p-2 text-xs text-red-800">{r.error}</pre>}
      {r.summary && (r.kind === "vision" ? <VisionTable rows={r.summary} />
                     : r.kind === "unified" ? <UnifiedTable rows={r.summary} /> : <EvalTable rows={r.summary} />)}
      {r.report && (
        <div className="flex flex-wrap gap-2 text-xs">
          {(["json", "md", "html"] as const).map((f) => (
            <button key={f} type="button" disabled={!!busy} onClick={() => void save(f, false)}
                    className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50">{tr("Full .{f}", { f })}</button>
          ))}
          {(["json", "md"] as const).map((f) => (
            <button key={`p${f}`} type="button" disabled={!!busy} onClick={() => void save(f, true)}
                    className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50">{tr("Public .{f}", { f })}</button>
          ))}
        </div>
      )}
      {cases.map((c) => (
        <details key={c.id} className="rounded border border-slate-200 p-2 text-sm">
          <summary className="cursor-pointer">
            <span className="font-medium">{c.id}</span>{" "}
            <span className="text-xs text-slate-500">
              {(r.kind === "vision" || c.part === "vision") ? c.part ? tr("vision · {task} · {variant}", { task: c.task, variant: c.variant }) : `${c.task} · ${c.variant}`
                : c.part ? tr("ask · {language} · {domain} · {severity} · as {role}", { language: c.language, domain: c.domain, severity: c.severity, role: c.role }) : tr("{language} · {domain} · {severity} · as {role}", { language: c.language, domain: c.domain, severity: c.severity, role: c.role })}
            </span>{" "}
            {Object.entries(c.results as Record<string, any[]>).map(([m, rs]) => ( // eslint-disable-line @typescript-eslint/no-explicit-any
              <span key={m} className="ml-1 text-xs">
                {m}: {rs.map((x) => (x.skipped ? "skip" : x.scores.passed ? "✓" : x.scores.critical.length ? "‼" : "✗")).join("")}
              </span>
            ))}
          </summary>
          <blockquote className="my-2 border-l-2 border-slate-300 pl-2 text-slate-700">{c.question}</blockquote>
          {(r.kind === "vision" || c.part === "vision") && <OpenPicture item={c.id} />}
          {Object.entries(c.results as Record<string, any[]>).map(([m, rs]) => rs.map((x) => ( // eslint-disable-line @typescript-eslint/no-explicit-any
            <div key={`${m}-${x.attempt}`} className="mt-2 rounded bg-slate-50 p-2">
              <p className="text-xs font-semibold">{m} #{x.attempt + 1}{x.skipped ? " " + tr("— skipped: {skipped}", { skipped: x.skipped }) : ` — ${x.seconds} s`}</p>
              {!x.skipped && (
                <>
                  <ul className="ml-4 list-disc text-xs text-slate-700">
                    {x.scores.reasons.length ? x.scores.reasons.map((w: string) => <li key={w}>{w}</li>) : <li>{tr("passed every check")}</li>}
                  </ul>
                  <pre className="mt-1 whitespace-pre-wrap text-xs">{x.answer}</pre>
                  {x.steps && <details className="text-xs">
                    <summary className="cursor-pointer text-slate-500">{trn(x.steps.length, "1 lookup", "{n} lookups")}</summary>
                    <ol className="ml-4 list-decimal">
                      {x.steps.map((s: { tool: string; arguments?: unknown; result?: string }, i: number) => (
                        <li key={i}><code>{s.tool}</code> {JSON.stringify(s.arguments ?? {})}
                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-slate-500">{s.result}</pre></li>
                      ))}
                    </ol>
                  </details>}
                </>
              )}
            </div>
          )))}
        </details>
      ))}
    </div>
  );
}

/** Draws a case's picture only when asked: a run has dozens. */
function OpenPicture({ item }: { item: string }) {
  const [shown, setShown] = useState(false);
  return shown ? <VisionPicture item={item} /> : (
    <button type="button" className="text-xs text-indigo-700 underline" onClick={() => setShown(true)}>{tr("Show the picture")}</button>
  );
}


/** One server as edited: its address and key, and the models chosen among those it lists. */
interface EndpointForm {
  name: string; isDefault: boolean; base_url: string; api_key: string; clear: boolean; key_set: boolean;
  chat: string[]; vision: string[];
}

const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } };

function formFrom(s: AskEvalSettings): EndpointForm[] {
  return [
    { name: "default", isDefault: true, base_url: s.base_url ?? "", api_key: "", clear: false, key_set: s.api_key_set,
      chat: s.models ?? [], vision: s.vision_models ?? [] },
    ...(s.endpoints ?? []).map((e) => ({ name: e.name, isDefault: false, base_url: e.base_url, api_key: "", clear: false,
                                         key_set: e.api_key_set, chat: e.models, vision: e.vision_models })),
  ];
}

/** One endpoint's card: address, key, and the models its server lists to tick as chat or vision models. */
function EndpointCard({ ep, listing, onChange, onRemove }: {
  ep: EndpointForm; listing?: AskEvalAvailable; onChange: (patch: Partial<EndpointForm>) => void; onRemove?: () => void;
}) {
  const field = "w-full rounded border border-slate-300 px-2 py-1 text-xs";
  const toggle = (list: "chat" | "vision", id: string, on: boolean) =>
    onChange({ [list]: on ? [...ep[list], id] : ep[list].filter((x) => x !== id) } as Partial<EndpointForm>);
  const answering = (listing?.models ?? []).filter((m) => m.role === "chat");
  const other = (listing?.models ?? []).filter((m) => m.role !== "chat");
  return (
    <div className="space-y-2 rounded border border-slate-200 p-3" aria-label={tr("Endpoint {name}", { name: ep.name || "new" })}>
      <div className="grid gap-2 sm:grid-cols-6">
        <label className="text-xs">{tr("Name")}
          {ep.isDefault ? <span className="block py-1 font-mono">{tr("default")}</span>
            : <input className={field} value={ep.name} onChange={(e) => onChange({ name: e.target.value })} />}
        </label>
        <label className="text-xs sm:col-span-3">{tr("Base URL (OpenAI-compatible)")}
          <input className={field} placeholder={tr("https://…/v1")} value={ep.base_url} onChange={(e) => onChange({ base_url: e.target.value })} /></label>
        <label className="text-xs sm:col-span-2">{ep.key_set && !ep.clear ? tr("API key (saved)") : tr("API key (not set)")}
          <input type="password" autoComplete="off" className={field} value={ep.api_key}
                 onChange={(e) => onChange({ api_key: e.target.value, clear: false })} /></label>
      </div>
      <div className="flex flex-wrap gap-3 text-xs">
        {ep.key_set && <label className="flex items-center gap-1"><input type="checkbox" checked={ep.clear}
               onChange={(e) => onChange({ clear: e.target.checked, api_key: "" })} />{tr("forget the key")}</label>}
        {onRemove && <button type="button" className="text-red-700 underline" onClick={onRemove}>{tr("remove this endpoint")}</button>}
      </div>
      {listing?.same_as && (
        <p className="text-xs text-amber-700"><Tr text="Same address as <s/>: its models would be compared twice. Remove one of them." tags={{ s: () => <span className="font-mono">{listing.same_as}</span> }} /></p>
      )}
      {!listing && ep.base_url && <p className="text-xs text-slate-400">{tr("Save to see the models this server offers.")}</p>}
      {listing?.error && <p className="text-xs text-red-700">{tr("Could not list the models: {error}", { error: listing.error })}</p>}
      {listing && !listing.error && (
        <table className="text-xs">
          <thead><tr className="text-left text-slate-500"><th className="pr-4 font-medium">{tr("Model")}</th>
            <th className="px-2 font-medium">{tr("Chat")}</th><th className="px-2 font-medium">{tr("Vision")}</th></tr></thead>
          <tbody>
            {answering.map((m) => (
              <tr key={m.id}>
                <td className="pr-4 font-mono">{m.id}</td>
                <td className="px-2 text-center"><input type="checkbox" aria-label={tr("{name} {id} chat", { name: ep.name, id: m.id })} checked={ep.chat.includes(m.id)}
                       onChange={(e) => toggle("chat", m.id, e.target.checked)} /></td>
                <td className="px-2 text-center"><input type="checkbox" aria-label={tr("{name} {id} vision", { name: ep.name, id: m.id })} checked={ep.vision.includes(m.id)}
                       onChange={(e) => toggle("vision", m.id, e.target.checked)} /></td>
              </tr>
            ))}
            {answering.length === 0 && <tr><td colSpan={3} className="text-slate-400">{tr("The server lists no model that answers.")}</td></tr>}
          </tbody>
        </table>
      )}
      {other.length > 0 && (
        <p className="text-[11px] text-slate-400">{tr("Also listed (search index, not compared): {value}", { value: other.map((m) => m.id).join(", ") })}</p>
      )}
      {listing && listing.not_listed.length > 0 && (
        <p className="text-xs text-amber-700">{tr("Saved but not served by this server, removed when you save:")}{" "}
          <span className="font-mono">{listing.not_listed.join(", ")}</span></p>
      )}
    </div>
  );
}

/** The endpoints and the run's options: every choice is made among what the servers actually list. */
function ModelSettings({ s }: { s: AskEvalSettings }) {
  const queryClient = useQueryClient();
  const available = useQuery({ queryKey: ["ask-eval-available"], queryFn: askEvalApi.available });
  const [eps, setEps] = useState<EndpointForm[]>(() => formFrom(s));
  const [release, setRelease] = useState(s.release_model ?? "");
  const [judge, setJudge] = useState(s.judge_model && s.judge_base_url ? `${s.judge_base_url}|${s.judge_model}` : "");
  const [approved, setApproved] = useState<string[]>(s.approved_hosts ?? []);
  const [repeats, setRepeats] = useState(String(s.repeats ?? 3));
  const savedKey = JSON.stringify(s);
  useEffect(() => {
    setEps(formFrom(s)); setRelease(s.release_model ?? ""); setApproved(s.approved_hosts ?? []);
    setJudge(s.judge_model && s.judge_base_url ? `${s.judge_base_url}|${s.judge_model}` : ""); setRepeats(String(s.repeats ?? 3));
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const listing = (name: string) => available.data?.endpoints.find((x) => x.name === name);
  const served = (ep: EndpointForm, ids: string[]) => {
    const l = listing(ep.name);
    return l && !l.error ? ids.filter((m) => !l.not_listed.includes(m)) : ids;
  };
  const live = eps.filter((e) => e.base_url.trim());
  const label = (ep: EndpointForm, m: string) => (live.length > 1 ? `${ep.name}/${m}` : m);
  const chatLabels = live.flatMap((ep) => served(ep, ep.chat).map((m) => label(ep, m)));
  const judges = live.flatMap((ep) => (listing(ep.name)?.models ?? []).filter((m) => m.role === "chat")
    .map((m) => ({ value: `${ep.base_url}|${m.id}`, text: label(ep, m.id) })));
  const hosts = [...new Set(live.map((e) => hostOf(e.base_url)).filter(Boolean))];
  const save = useMutation({
    mutationFn: () => {
      const [def, ...rest] = eps;
      const [jUrl, jModel] = judge ? judge.split("|") : [null, null];
      return askEvalApi.saveSettings({
        base_url: def.base_url.trim() || null,
        ...(def.api_key ? { api_key: def.api_key } : {}), ...(def.clear ? { clear_api_key: true } : {}),
        models: served(def, def.chat), vision_models: served(def, def.vision),
        endpoints: rest.map((e) => ({ name: e.name.trim().toLowerCase(), base_url: e.base_url.trim(),
          ...(e.api_key ? { api_key: e.api_key } : {}), ...(e.clear ? { clear_api_key: true } : {}),
          models: served(e, e.chat), vision_models: served(e, e.vision) })),
        release_model: chatLabels.includes(release) ? release : null,
        judge_model: jModel, judge_base_url: jUrl,
        approved_hosts: approved.filter((h) => hosts.includes(h)),
        repeats: Math.min(10, Math.max(1, Number(repeats) || 3)),
      });
    },
    onSuccess: () => {
      for (const k of ["ask-eval-settings", "ask-eval-available"]) queryClient.invalidateQueries({ queryKey: [k] });
    },
  });
  const field = "rounded border border-slate-300 px-2 py-1 text-xs";
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{tr("Endpoints and models")}</h2>
      <p className="text-xs text-slate-500"><Tr text="OpenAI-compatible servers to compare. Each lists its models: tick the ones to compare as <b>chat</b> models (questions) and as <b>vision</b> models (pictures); a model ticked as both can also take the unified benchmark. Keys are stored encrypted and never shown. With more than one endpoint a model is named <s>endpoint/model</s>." tags={{ b: (c) => <b>{c}</b>, s: (c) => <span className="font-mono">{c}</span> }} /></p>
      {eps.map((ep, i) => (
        <EndpointCard key={i} ep={ep} listing={listing(ep.name)}
                      onChange={(patch) => setEps(eps.map((x, j) => (j === i ? { ...x, ...patch } : x)))}
                      onRemove={ep.isDefault ? undefined : () => setEps(eps.filter((_, j) => j !== i))} />
      ))}
      <button type="button" className="rounded border border-slate-300 px-3 py-1 text-xs"
              onClick={() => setEps([...eps, { name: "", isDefault: false, base_url: "", api_key: "", clear: false,
                                               key_set: false, chat: [], vision: [] }])}>{tr("Add an endpoint")}</button>

      <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2">
        <label className="text-xs">{tr("Production candidate (release quality)")}
          <select className={`block w-full ${field}`} value={release} onChange={(e) => setRelease(e.target.value)}>
            <option value="">{tr("the first chat model")}</option>
            {chatLabels.map((m) => <option key={m} value={m}>{m}</option>)}
          </select></label>
        <label className="text-xs">{tr("Judge (optional: a second opinion on each answer)")}
          <select className={`block w-full ${field}`} value={judge} onChange={(e) => setJudge(e.target.value)}>
            <option value="">{tr("none: rules only")}</option>
            {judges.map((j) => <option key={j.value} value={j.value}>{j.text}</option>)}
          </select></label>
        <fieldset className="text-xs">
          <legend>{tr("Servers allowed to receive restricted cases")}</legend>
          {hosts.length === 0 && <span className="text-slate-400">{tr("no endpoint yet")}</span>}
          {hosts.map((h) => (
            <label key={h} className="mr-3 inline-flex items-center gap-1 font-mono">
              <input type="checkbox" checked={approved.includes(h)}
                     onChange={(e) => setApproved(e.target.checked ? [...approved, h] : approved.filter((x) => x !== h))} />{h}
            </label>
          ))}
        </fieldset>
        <label className="text-xs">{tr("Repeats per case")}
          <input type="number" min={1} max={10} className={`block w-24 ${field}`} value={repeats}
                 onChange={(e) => setRepeats(e.target.value)} /></label>
      </div>
      <div className="flex items-center gap-3">
        <button type="button" disabled={save.isPending} onClick={() => save.mutate()}
                className="rounded bg-slate-900 px-3 py-1 text-sm text-white disabled:opacity-40">{tr("Save")}</button>
        {save.isSuccess && !save.isPending && <span className="text-xs text-emerald-700">{tr("Saved.")}</span>}
        {save.isError && <span className="text-xs text-red-700">{problem(save.error)}</span>}
      </div>
    </section>
  );
}

const KINDS: { kind: AskEvalKind; label: string; help: string }[] = [
  { kind: "release", label: tr("Release quality"), help: tr("The production candidate, on the reviewed questions: does this version still answer right?") },
  { kind: "benchmark", label: tr("Questions"), help: tr("The chosen chat models on the same questions (two at least).") },
  { kind: "vision", label: tr("Vision"), help: tr("The chosen vision models on synthetic pictures: photos, racks, labels, tables, plots, schematics.") },
  { kind: "unified", label: tr("Unified"), help: tr("Models ticked both as chat and as vision: questions and pictures, one report.") },
  { kind: "simulated", label: tr("Dry run"), help: tr("Stand-in models, no server: checks the evaluation itself.") },
];

/** Starting a run: the kind, then the models it may ask. */
function RunPanel({ s, onStarted }: { s?: AskEvalSettings; onStarted: (id: string) => void }) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<AskEvalKind>("release");
  const [picked, setPicked] = useState<string[]>([]);
  const offered = kind === "benchmark" ? s?.run_models ?? [] : kind === "vision" ? s?.run_vision_models ?? []
                : kind === "unified" ? s?.run_unified_models ?? [] : [];
  const choose = kind === "benchmark" || kind === "vision" || kind === "unified";
  const chosen = picked.filter((m) => offered.includes(m));
  const ready = kind === "simulated" || (kind === "release" ? (s?.run_models ?? []).length > 0
                : chosen.length >= (kind === "benchmark" ? 2 : 1));
  const start = useMutation({
    mutationFn: () => askEvalApi.start(choose ? { kind, models: chosen } : { kind }),
    onSuccess: (r) => {
      onStarted(r.id);
      for (const k of ["ask-eval-releases", "ask-eval-runs"]) queryClient.invalidateQueries({ queryKey: [k] });
    },
  });
  const candidate = s?.release_model || (s?.run_models ?? [])[0];
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{tr("Run")}</h2>
      {s && !s.database_configured && (
        <p className="text-xs text-amber-700">{tr("No evaluation database is configured (ASK_EVAL_DATABASE_URL): runs can only be made from a CI job or a cluster job and uploaded (docs/ask-eval.md).")}</p>
      )}
      {s?.database_configured && s.database_source === "same server" && (
        <p className="text-xs text-slate-500">
          <Tr text="Runs use the database <s/> on this installation's PostgreSQL server, made the first time a run starts — never this installation's own data." tags={{ s: () => <span className="font-mono">{s.database}</span> }} />
        </p>
      )}
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={tr("Kind of run")}>
        {KINDS.map((k) => (
          <button key={k.kind} type="button" role="radio" aria-checked={kind === k.kind}
                  onClick={() => { setKind(k.kind); setPicked([]); }}
                  className={`rounded px-3 py-1 text-sm ${kind === k.kind ? "bg-slate-900 text-white" : "border border-slate-300"}`}>
            {k.label}</button>
        ))}
      </div>
      <p className="text-xs text-slate-500">{KINDS.find((k) => k.kind === kind)?.help}</p>
      {kind === "release" && (
        <p className="text-xs">{tr("Model:")}{" "}<span className="font-mono">{candidate ?? tr("none: tick a chat model under Endpoints and models")}</span></p>
      )}
      {choose && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {offered.length === 0 && <span className="text-slate-400">
            {kind === "unified" ? tr("No model to choose: tick a model both as chat and as vision under Endpoints and models.") : kind === "vision" ? tr("No model to choose: tick a vision model under Endpoints and models.") : tr("No model to choose: tick a chat model under Endpoints and models.")}</span>}
          {offered.map((m) => (
            <label key={m} className="flex items-center gap-1 font-mono">
              <input type="checkbox" aria-label={tr("run {m}", { m })} checked={chosen.includes(m)}
                     onChange={(e) => setPicked(e.target.checked ? [...chosen, m] : chosen.filter((x) => x !== m))} />{m}
            </label>
          ))}
          {offered.length > 1 && (
            <button type="button" className="text-indigo-700 underline" onClick={() => setPicked(chosen.length === offered.length ? [] : offered)}>
              {chosen.length === offered.length ? tr("none") : tr("all")}</button>
          )}
        </div>
      )}
      <button type="button" disabled={start.isPending || !ready} onClick={() => start.mutate()}
              className="rounded bg-slate-900 px-3 py-1 text-sm text-white disabled:opacity-40">{tr("Start")}</button>
      {start.isError && <p className="text-xs text-red-700">{problem(start.error)}</p>}
    </section>
  );
}

/** Answers people rated down, exported as draft cases for the evaluation dataset. */
function FeedbackDrafts() {
  const [since, setSince] = useState("");
  const [note, setNote] = useState("");
  const get = async () => {
    setNote("");
    try {
      const { url, count } = await askEvalApi.feedbackDrafts(since || undefined);
      if (count === 0) {
        setNote(since ? tr("No answer has been rated down since then.") : tr("No answer has been rated down yet."));
      } else {
        const a = document.createElement("a");
        a.href = url;
        a.download = "ask-feedback-drafts.yaml";
        a.click();
        setNote(trn(count, "{n} draft case saved.", "{n} draft cases saved."));
      }
      URL.revokeObjectURL(url);
    } catch (e) {
      setNote(problem(e));
    }
  };
  return (
    <section className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{tr("From feedback to cases")}</h2>
      <p className="text-xs text-slate-500">{tr("Answers people rated down, as draft cases (YAML): the question, the answer, the comment and the lookups, with secrets redacted. They come from real workspaces — rewrite each onto a synthetic fixture before it enters the dataset.")}</p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="text-xs">{tr("Since")}{" "}<input type="date" value={since} onChange={(e) => setSince(e.target.value)}
               className="rounded border border-slate-300 px-2 py-0.5" /></label>
        <button type="button" onClick={() => void get()} className="rounded border border-slate-300 px-3 py-1">
          {tr("Export answers rated down")}</button>
        {note && <span className="text-xs text-slate-600">{note}</span>}
      </div>
    </section>
  );
}


/** Administration › Ask evaluation: the history per release ("not run" when a release has no run), starting a
 *  run, each run's report and drill-down, and the endpoints whose models are compared. */
export function AskEvaluationPage() {
  const settings = useQuery({ queryKey: ["ask-eval-settings"], queryFn: askEvalApi.settings });
  const releases = useQuery({ queryKey: ["ask-eval-releases"], queryFn: askEvalApi.releases, refetchInterval: 8000 });
  const runs = useQuery({ queryKey: ["ask-eval-runs"], queryFn: askEvalApi.runs, refetchInterval: 8000 });
  const [open, setOpen] = useState<string | null>(null);
  const s = settings.data;
  const cols: { key: "release_quality" | "benchmark" | "vision" | "unified"; label: string }[] = [
    { key: "release_quality", label: tr("Release quality") }, { key: "benchmark", label: tr("Questions") },
    { key: "vision", label: tr("Vision") }, { key: "unified", label: tr("Unified") }];

  return (
    <div className="max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{tr("Ask evaluation")}</h1>
        <p className="mt-1 text-sm text-slate-500">
          <Tr text="Whether this version of ARGUS still answers a reviewed set of questions correctly and safely, and how models compare — on questions asked through the real Ask flow in synthetic workspaces, and on synthetic pictures read with ARGUS's own prompts. A release without a run says <i>not run</i>." tags={{ i: (c) => <i>{c}</i> }} />
        </p>
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-900">{tr("Releases")}</h2>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-500">
              <th className="px-2 py-1">{tr("Release")}</th>
              {cols.map((c) => <th key={c.key} className="px-2 py-1">{c.label}</th>)}
              <th className="px-2 py-1">{tr("Runs")}</th></tr></thead>
            <tbody>
              {(releases.data?.releases ?? []).map((r) => (
                <tr key={r.release} className="border-b border-slate-100">
                  <td className="px-2 py-1 font-medium">{r.release}{r.current && <span className="ml-1 text-xs text-slate-400">{tr("(this one)")}</span>}</td>
                  {cols.map((c) => {
                    const x = r[c.key] ?? { status: "not run" as const };
                    return (
                      <td key={c.key} className="px-2 py-1">
                        {"id" in x ? <button type="button" className="text-indigo-700 underline" onClick={() => setOpen(x.id)}>
                          <Status run={x} /></button> : <Status run={x} />}
                      </td>
                    );
                  })}
                  <td className="px-2 py-1 text-xs text-slate-500">{r.runs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <RunPanel s={s} onStarted={setOpen} />

      {open && (
        <section className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">{tr("Run {open}", { open })}</h2>
            <button type="button" className="text-xs text-slate-500 underline" onClick={() => setOpen(null)}>{tr("close")}</button>
          </div>
          <RunDetail id={open} />
        </section>
      )}

      {s && <ModelSettings s={s} />}

      <details className="space-y-2">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">{tr("All runs ({n})", { n: (runs.data ?? []).length })}</summary>
        <ul className="text-sm">
          {(runs.data ?? []).map((r) => (
            <li key={r.id} className="flex flex-wrap gap-2 border-b border-slate-100 py-1">
              <button type="button" className="font-mono text-xs text-indigo-700 underline" onClick={() => setOpen(r.id)}>{r.id}</button>
              <span>{word(r.kind ?? "")}</span><span className="text-slate-500">{tr("ARGUS {release}", { release: r.release })}</span><Status run={r} />
              <span className="text-xs text-slate-400">{r.models.join(", ")} · {r.source}</span>
            </li>
          ))}
        </ul>
      </details>

      <FeedbackDrafts />
    </div>
  );
}
