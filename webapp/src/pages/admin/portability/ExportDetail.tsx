import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { portabilityApi, problemText, workspacesApi } from "../../../api/client";
import type { Dependency, ExportView, PortabilityJob, RowSecret } from "../../../api/portabilityTypes";
import { ActionButton, bytes, Empty, ErrorBox, EXPORT_STEPS, JobProgress, JobsPanel, KV, Labels, LegalHold, Mono, PolicySummary, Section,
  StateBadge, Steps, UninspectedList, useJob, when } from "./shared";
import { SchedulePanel } from "./Schedules";
import { Tr, tr, trn, word } from "../../../i18n";

const OUTCOME_HELP: Record<string, string> = {
  include_workspace: tr("add that workspace to the export"),
  external_reference: tr("keep the reference as an id; the importer resolves it or leaves it as a reference"),
  exclude_referrers: tr("leave out the rows that name restricted records"),
  block: tr("do not run this export"),
};

/** What each kind of dependency is, in words: the export names something it does not carry. */
const RULE_HELP: Record<string, string> = {
  claim_subject: tr("history (ledger claims) about records"),
  relation_endpoint: tr("relations to records"),
  derived_endpoint: tr("relations derived by the ledger to records"),
  merge_survivor: tr("merged records pointing to the record they became"),
  ticket_subject: tr("tickets about records"),
  ticket_link: tr("links between tickets"),
  ticket_involves: tr("tickets involving records"),
  document_subject: tr("documents about records"),
  document_relation: tr("documents related to other records"),
  foreign_claims: tr("history recorded by another workspace's sources about exported records"),
  restricted_reference: tr("references to restricted records left out"),
};

/** The outcome to suggest: a target that no longer exists here can only stay a reference. */
function recommended(d: Dependency): string | null {
  if (!d.workspace && d.options.includes("external_reference")) return "external_reference";
  if (d.workspace && d.options.includes("include_workspace")) return "include_workspace";
  return null;
}

export function ExportDetailPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me });
  const exp = useQuery({ queryKey: ["portability-export", id], queryFn: () => portabilityApi.getExport(id) });
  const cfg = useQuery({ queryKey: ["portability-config"], queryFn: portabilityApi.config });
  const [confirmed, setConfirmed] = useState(false);
  const generated = !!exp.data?.manifest_sha256;
  const manifest = useQuery({ queryKey: ["portability-manifest", id], queryFn: () => portabilityApi.manifest(id),
                              enabled: generated });
  const [error, setError] = useState<string | null>(null);
  const done = (e: ExportView) => {
    qc.setQueryData(["portability-export", id], e);
    void qc.invalidateQueries({ queryKey: ["portability-exports"] });
    void qc.invalidateQueries({ queryKey: ["portability-manifest", id] });
    setError(null);
  };
  const fail = (e: unknown) => {
    setError(problemText(e));
    void qc.invalidateQueries({ queryKey: ["portability-export", id] });
  };
  const reload = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["portability-export", id] });
    void qc.invalidateQueries({ queryKey: ["portability-exports"] });
    void qc.invalidateQueries({ queryKey: ["portability-manifest", id] });
  }, [qc, id]);
  const { job, setJob, running, pollError } = useJob(reload, id);
  // Approving is quick; generating and publishing run as background jobs the page polls.
  const step = useMutation({
    mutationFn: async (s: "approve" | "generate" | "publish-git") => {
      if (s === "approve") return portabilityApi.exportStep(id, s, { confirm: confirmed });
      const { job: started } = await portabilityApi.exportJob(id, s, { confirm: confirmed });
      setJob(started);
      if (started.state === "completed" || started.state === "failed") reload();
      return null;
    },
    onSuccess: (v) => { if (v) done(v); else setError(null); }, onError: fail });
  const [reason, setReason] = useState("");
  const revoke = useMutation({ mutationFn: () => portabilityApi.revokeExport(id, reason), onSuccess: done, onError: fail });
  const analysisStarted = (v: { job: PortabilityJob }) => {
    setJob(v.job); setError(null);
    if (v.job.state === "completed" || v.job.state === "failed") reload();
  };
  // Analysed again with no new outcome: what stopped it (a file not there, a record since restored) may have changed.
  const reanalyse = useMutation({ mutationFn: () => portabilityApi.exportJob(id, "analyse"), onSuccess: analysisStarted, onError: fail });
  const download = useMutation({
    mutationFn: () => portabilityApi.downloadArchive(id),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${id}.tar`;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: fail,
  });

  if (exp.isError) return <p className="text-sm text-rose-700">{problemText(exp.error)}</p>;
  if (!exp.data) return <p className="text-sm text-slate-500">{tr("Loading…")}</p>;
  const e = { ...exp.data, analysis: exp.data.analysis ?? {} };
  const myEmail = me.data?.email;
  const policy = cfg.data?.policy;
  const selfApproval = e.risk === "high" && myEmail === e.requested_by && !!policy?.separation_of_duties;
  const needsConfirm = e.risk === "high" && policy?.step_up === "session_confirmation";
  const uninspected = e.analysis.blobs?.uninspected ?? [];
  // What keeps it from being ready, each with what a person can do about it.
  const unresolved = e.analysis.closure?.unresolved?.length ?? 0;
  const blocked = e.analysis.closure?.blocked?.length ?? 0;
  const secrets = e.analysis.blobs?.secrets?.length ?? 0;
  const undecided = e.analysis.blobs?.needs_decision?.length ?? 0;
  const textSecrets = e.analysis.blobs?.row_secrets_pending ?? 0;
  const missing = e.analysis.blobs?.missing_count ?? e.analysis.blobs?.missing?.length ?? 0;
  const busy = step.isPending ? step.variables : null;

  return (
    <div className="max-w-6xl space-y-4">
      <Link to="/admin/portability?tab=exports" className="text-xs text-slate-500 hover:text-slate-700">{tr("← Portability")}</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-mono text-lg font-semibold text-slate-900">{e.id}</h1>
          <p className="text-sm text-slate-600">
            {e.mode === "full" ? tr("Every workspace") : `${e.workspaces.join(", ")}`}{" · "}{word(e.mode ?? "")}
            {e.risk === "high" && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">{tr("high risk")}</span>}
          </p>
          <div className="mt-2"><Labels labels={e.labels} /></div>
        </div>
        <StateBadge state={e.state} />
      </div>
      <Steps steps={EXPORT_STEPS} state={e.state} />
      <ErrorBox error={error ?? (e.state === "failed" ? e.error : null)} />
      {pollError && !running && <p role="status" className="text-sm text-amber-800">
        {tr("Connection interrupted. Retrying progress updates…")}
      </p>}

      <Section title={tr("Next step")}>
        <div className="flex flex-wrap items-center gap-3">
          {e.state === "awaiting_approval" && (
            <>
              {needsConfirm && (
                <label className="flex items-center gap-2 text-sm text-slate-700"
                       title={tr("Your identity provider does not report when you last signed in: confirm this step explicitly")}>
                  <input type="checkbox" checked={confirmed} onChange={(ev) => setConfirmed(ev.target.checked)} />
                  {tr("I confirm this high-risk approval")}
                </label>
              )}
              <ActionButton label={tr("Approve")} busy={busy === "approve"} onClick={() => step.mutate("approve")}
                            disabled={!e.analysis.ready || selfApproval || running || reanalyse.isPending}
                            title={selfApproval ? tr("A high-risk export needs another approver") : undefined}
                            confirm={e.risk === "high" ? tr("Approve this high-risk export?") : tr("Approve this export?")} />
              {!e.analysis.ready && (
                <ActionButton label={tr("Analyse again")} busy={reanalyse.isPending || (running && job?.action === "analyse")} disabled={running} onClick={() => reanalyse.mutate()}
                              title={tr("Run the analysis again, e.g. once a missing file is back")} />
              )}
              {!e.analysis.ready && (
                <div className="w-full space-y-1 text-sm text-amber-900">
                  <p className="font-medium">{tr("Not ready to approve, because:")}</p>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {unresolved > 0 && <li><Tr n={unresolved} one={"{n} dependency needs an outcome: choose one under <a>Dependencies</a> (★ is recommended) and press <b>Save outcomes and analyse again</b>."} text={"{n} dependencies need an outcome: choose one under <a>Dependencies</a> (★ is recommended) and press <b>Save outcomes and analyse again</b>."} tags={{ a: (c) => <a href="#dependencies" className="underline">{c}</a>, b: (c) => <b>{c}</b> }} /></li>}
                    {blocked > 0 && <li><Tr n={blocked} one={"{n} dependency is set to <i>do not run this export</i> under <a>Dependencies</a>."} text={"{n} dependencies are set to <i>do not run this export</i> under <a>Dependencies</a>."} tags={{ i: (c) => <i>{c}</i>, a: (c) => <a href="#dependencies" className="underline">{c}</a> }} /></li>}
                    {secrets > 0 && <li><Tr text={"{secrets} secret(s) found inside files (under <i>Content inspection</i>): the content must be corrected, then <b>Analyse again</b>."} values={{ secrets }} tags={{ i: (c) => <i>{c}</i>, b: (c) => <b>{c}</b> }} /></li>}
                    {undecided > 0 && <li><Tr text={"{undecided} file(s) need a decision under <i>Content inspection</i>."} values={{ undecided }} tags={{ i: (c) => <i>{c}</i> }} /></li>}
                    {textSecrets > 0 && <li><Tr text={"{textSecrets} secret(s) found in records' text: open each record from <a>Content inspection</a> to correct it, or decide there to redact it or export it as it is."} values={{ textSecrets }} tags={{ a: (c) => <a href="#content-inspection" className="underline">{c}</a> }} /></li>}
                    {missing > 0 && <li><Tr text={"{missing} attachment file(s) are missing from storage (listed under <i>Content inspection</i>). Put them back, then <b>Analyse again</b>. If every file is missing, the process that analysed this export did not see the attachments volume."} values={{ missing }} tags={{ i: (c) => <i>{c}</i>, b: (c) => <b>{c}</b> }} /></li>}
                    {!(unresolved || blocked || secrets || undecided || missing || textSecrets) && <li><Tr text="its analysis is out of date: press <b>Analyse again</b>." tags={{ b: (c) => <b>{c}</b> }} /></li>}
                  </ul>
                  <p>{needsConfirm ? <Tr text="Then tick <i>I confirm this high-risk approval</i> and press <b>Approve</b>; next come <b>Generate</b> and" tags={{ i: (c) => <i>{c}</i>, b: (c) => <b>{c}</b> }} /> : <Tr text="Then press <b>Approve</b>; next come <b>Generate</b> and" tags={{ b: (c) => <b>{c}</b> }} />}{" "}{e.destination.repository ? <b>{tr("Publish to Git")}</b> : <b>{tr("Download")}</b>}.</p>
                </div>
              )}
              {selfApproval && <span className="text-sm text-amber-800">{tr("You requested it: another administrator must approve.")}</span>}
              {uninspected.length > 0 && <span className="text-sm text-amber-800">{tr("{n} file(s) will travel uninspected.", { n: uninspected.length })}</span>}
            </>
          )}
          {e.state === "approved" && (
            <ActionButton label={tr("Generate")} busy={busy === "generate" || (running && job?.action === "generate")}
                          disabled={running} onClick={() => step.mutate("generate")} />
          )}
          {e.state === "ready_to_publish" && (
            <>
              <ActionButton label={tr("Publish to Git")} busy={busy === "publish-git" || (running && job?.action === "publish-git")}
                            onClick={() => step.mutate("publish-git")}
                            disabled={!e.destination.repository || running}
                            confirm={tr("Commit and tag this checkpoint in {repository}? A published tag cannot be withdrawn from history.", { repository: e.destination.repository })} />
              {!e.destination.repository && <span className="text-sm text-slate-500">{tr("No repository was chosen: download it instead.")}</span>}
            </>
          )}
          {(e.state === "ready_to_publish" || e.state === "published") && (
            <button type="button" onClick={() => download.mutate()} disabled={download.isPending}
                    className="rounded border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
              {download.isPending ? tr("Preparing…") : tr("Download checkpoint (.tar)")}
            </button>
          )}
          {(e.state === "requested" || e.state === "failed") && !running && (
            <ActionButton label={tr("Analyse again")} busy={reanalyse.isPending} onClick={() => reanalyse.mutate()} />
          )}
          {running && job && <JobProgress job={job} pollError={pollError} />}
          {job?.state === "failed" && <span className="text-sm text-rose-700">{tr("{action} failed: {error}", { action: job.action, error: job.error?.error })}</span>}
          {e.state === "published" && <span className="text-sm text-emerald-700">{tr("Published. Import it elsewhere by its tag.")}</span>}
          {(e.state === "revoked" || e.state === "expired") && <span className="text-sm text-slate-500">{tr("This export is {state}.", { state: word(e.state) })}</span>}
          {!running && !["revoked", "expired", "analysing", "generating", "verifying", "publishing"].includes(e.state) && (
            <span className="ml-auto flex items-center gap-2">
              <input value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder={tr("Reason to revoke")}
                     className="w-48 rounded border border-slate-300 px-2 py-1 text-sm" />
              <ActionButton label={tr("Revoke")} danger disabled={!reason.trim()} busy={revoke.isPending}
                            onClick={() => revoke.mutate()} confirm={tr("Revoke this export?")} />
            </span>
          )}
        </div>
      </Section>

      <SchedulePanel e={e} isAdmin={!!cfg.data?.is_admin} highRiskNeedsConfirm={needsConfirm} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={tr("Request")}>
          <KV rows={[
            [tr("Requested by"), e.requested_by], [tr("Approved by"), e.approved_by ?? "—"], [tr("Created"), when(e.created_at)],
            [tr("Repository"), e.destination.repository ?? "none"], [tr("Data"), e.destination.artifact_store === (cfg.data?.repository_store ?? "@repository")
                ? tr("in the repository, with the archive") : e.destination.artifact_store ? tr("artifact store {artifact_store}", { artifact_store: e.destination.artifact_store }) : "none"],
            [tr("Restricted classes included"), e.classifications.length ? `${e.classifications.join(", ")} (encrypted)` : "none"],
            [tr("Purpose"), (e.decisions.purpose && word(e.decisions.purpose))],
            [tr("People"), (e.identity_profile && word(e.identity_profile))],
            [tr("Generation"), e.analysis.metrics ? tr("{seconds} s · process peak {peak_memory_mb} MB · {rows} rows · {artifact_bytes}", { seconds: e.analysis.metrics.seconds, peak_memory_mb: e.analysis.metrics.peak_memory_mb, rows: e.analysis.metrics.rows, artifact_bytes: bytes(e.analysis.metrics.artifact_bytes) }) : undefined],
            [tr("Base export"), e.base_export_id ? <Link className="text-indigo-700 hover:underline" to={`/admin/portability/exports/${e.base_export_id}`}>{e.base_export_id}</Link> : undefined],
          ]} />
        </Section>
        <Section title={tr("Estimate and warnings")}>
          {e.analysis.estimate ? (
            <KV rows={[
              [tr("Records"), e.analysis.estimate.records], [tr("Tickets"), e.analysis.estimate.tickets],
              [tr("Ledger claim events"), e.analysis.estimate.claim_events],
              [tr("Attachments"), `${e.analysis.estimate.attachments} (${bytes(e.analysis.estimate.attachment_bytes)}, ${
                e.destination.artifact_store === (cfg.data?.repository_store ?? "@repository") ? tr("committed in the repository")
                  : tr("in the artifact store, outside Git")})`],
              [tr("Workspaces after closure"), e.analysis.closure?.workspaces?.join(", ")],
            ]} />
          ) : <Empty>{tr("Not analysed yet.")}</Empty>}
          {(e.analysis.warnings ?? []).length > 0 && (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-amber-800">
              {e.analysis.warnings!.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
        </Section>
      </div>

      <JobsPanel subject={e.id} current={job} />

      <Dependencies e={e} running={running} onSaved={analysisStarted} onError={fail} />
      <BlobReview e={e} running={running} onSaved={analysisStarted} onError={fail} />

      {e.watermark && (
        <Section title={tr("Watermark")}>
          <KV rows={[[tr("Checkpoint"), e.watermark.checkpoint_sequence], [tr("Vector"), <Mono>{e.watermark.vector_sha256}</Mono>],
                     [tr("Taken at"), when(e.watermark.snapshot_time)],
                     [tr("Per table"), <span className="font-mono text-xs">{Object.entries(e.watermark.vector).map(([t, n]) => `${t.replace("ledger_", "")} ${n}`).join(" · ")}</span>]]} />
        </Section>
      )}

      {e.git.tag && (
        <Section title={tr("Git")}>
          <KV rows={[[tr("Repository"), e.git.repository], [tr("Tag"), <Mono>{e.git.tag}</Mono>], [tr("Commit"), <Mono>{e.git.commit}</Mono>],
                     [tr("Parent"), <Mono short>{e.git.parent}</Mono>], [tr("Previous export tag"), e.git.previous_tag ? <Mono>{e.git.previous_tag}</Mono> : undefined],
                     [tr("Repository identity"), <Mono>{e.git.repository_id}</Mono>],
                     [tr("In Git"), e.git.files_in_git !== undefined ? tr("{files_in_git} files; repository {repository_bytes} (bulk chunks and blobs are artifacts)", { files_in_git: e.git.files_in_git, repository_bytes: bytes(e.git.repository_bytes) }) : undefined]]} />
        </Section>
      )}

      {manifest.data && <ManifestView m={manifest.data.manifest} sha={manifest.data.sha256} />}

      <div className="grid gap-4 lg:grid-cols-2">
        {(manifest.data?.manifest.policy ?? policy) && (
          <Section title={manifest.data?.manifest.policy ? tr("Policy this archive was made under") : tr("Policy in force")}>
            <PolicySummary policy={(manifest.data?.manifest.policy ?? policy)!} />
          </Section>
        )}
        {cfg.data?.is_admin && (
          <Section title={tr("Retention")}>
            <p className="mb-2 text-xs text-slate-500">{tr("Local archive files are deleted {retention_days} days after the request unless held; Git history and the audit trail are kept.", { retention_days: policy?.retention_days ?? 90 })}</p>
            <LegalHold kind="exports" id={e.id} on={e.legal_hold} reason={e.legal_hold_reason} purgedAt={e.purged_at}
                       onChange={reload} />
          </Section>
        )}
      </div>
    </div>
  );
}

function Dependencies({ e, running, onSaved, onError }: { e: ExportView; running: boolean;
  onSaved: (v: { job: PortabilityJob }) => void; onError: (x: unknown) => void }) {
  const deps: Dependency[] = e.analysis.closure?.dependencies ?? [];
  const editable = !running && (e.state === "awaiting_approval" || e.state === "failed");
  // Rows still without an outcome start on the recommended one, so saving is one press.
  const suggested = useCallback(() => Object.fromEntries(
    deps.filter((d) => !d.outcome && recommended(d)).map((d) => [d.id, recommended(d)!])), [deps]);
  const [draft, setDraft] = useState<Record<string, string>>(() => (editable ? suggested() : {}));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setDraft(editable ? suggested() : {}), [e.id, e.state, e.analysis]);
  const save = useMutation({ mutationFn: () => portabilityApi.decideExportJob(e.id, draft), onSuccess: onSaved, onError });
  return (
    <Section title={tr("Dependencies")} id="dependencies"
             right={editable && Object.keys(draft).length > 0 && (
               <button type="button" onClick={() => save.mutate()} disabled={save.isPending}
                       className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white">
                 {save.isPending ? tr("Analysing…") : tr("Save outcomes and analyse again")}
               </button>)}>
      {deps.length > 0 && editable && (
        <p className="mb-2 text-xs text-slate-500">
          <Tr text="What is exported refers to things it does not carry: say what to do with each, then save. <i>Not found here</i> means the target no longer exists on this installation (deleted or merged): keep it as a reference. Rows without an outcome start on the recommended one (★). A scheduled run keeps new dependencies as external references by itself." tags={{ i: (c) => <i>{c}</i> }} />
        </p>
      )}
      {deps.length === 0 ? <Empty>{tr("Nothing outside the scope is referenced.")}</Empty> : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr><th className="py-1">{tr("Dependency")}</th><th>{tr("References")}</th><th>{tr("Examples")}</th><th className="w-72">{tr("Outcome")}</th></tr>
          </thead>
          <tbody>
            {deps.map((d) => {
              const value = draft[d.id] ?? d.outcome ?? "";
              return (
                <tr key={d.id} className="border-t border-slate-100 align-top">
                  <td className="py-2">
                    <div className="font-medium">{RULE_HELP[d.rule] ?? word(d.rule)}</div>
                    <div className="text-xs text-slate-500">{d.workspace ? tr("in {workspace}", { workspace: d.workspace }) : d.rule === "restricted_reference" ? tr("restricted records left out") : tr("not found here")}</div>
                  </td>
                  <td className="py-2">{d.count ?? "—"}</td>
                  <td className="py-2 text-xs text-slate-500">
                    {(d.examples ?? []).slice(0, 3).map((x, i) => <div key={i} className="font-mono">{x.from.slice(0, 18)} → {x.to.slice(0, 18)}</div>)}
                  </td>
                  <td className="py-2">
                    {editable ? (
                      <select value={value} onChange={(ev) => setDraft({ ...draft, [d.id]: ev.target.value })}
                              className={`w-full rounded border px-2 py-1 text-sm ${value ? "border-slate-300" : "border-amber-400 bg-amber-50"}`}>
                        <option value="">{tr("Choose an outcome…")}</option>
                        {d.options.map((o) => (
                          <option key={o} value={o}>
                            {o === recommended(d) ? tr("★ recommended: {o} — {value}", { o: word(o), value: OUTCOME_HELP[o] }) : `${word(o)} — ${OUTCOME_HELP[o]}`}
                          </option>
                        ))}
                      </select>
                    ) : <span>{(d.outcome && word(d.outcome)) ?? "—"}</span>}
                    {d.problem && <div className="mt-1 text-xs text-rose-700">{d.problem}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {(e.analysis.closure?.automatic ?? []).length > 0 && (
        <ul className="mt-3 space-y-0.5 text-xs text-slate-500">
          {e.analysis.closure!.automatic.map((a) => <li key={a.rule}>{tr("Automatically included — {detail}", { detail: a.detail })}</li>)}
        </ul>
      )}
    </Section>
  );
}

const BLOB_HELP: Record<string, string> = {
  approve_opaque: tr("export it as an approved opaque binary"),
  accept_classified: tr("export it: the marking does not make it restricted"),
  exclude: tr("leave this file out of the export"),
  classify_encrypt: tr("export it as restricted content, encrypted"),
  block: tr("do not run this export"),
};

function BlobReview({ e, running, onSaved, onError }: { e: ExportView; running: boolean;
  onSaved: (v: { job: PortabilityJob }) => void; onError: (x: unknown) => void }) {
  const b = e.analysis.blobs;
  const editable = !running && (e.state === "awaiting_approval" || e.state === "failed");
  const [draft, setDraft] = useState<Record<string, string>>({});
  useEffect(() => setDraft({}), [e.id, e.state]);
  const save = useMutation({ mutationFn: () => portabilityApi.decideExportJob(e.id, draft), onSuccess: onSaved, onError });
  if (!b) return null;
  return (
    <Section id="content-inspection" title={trn(b.inspected, "Content inspection ({n} blob)", "Content inspection ({n} blobs)")}
             right={editable && Object.keys(draft).length > 0 && (
               <button type="button" onClick={() => save.mutate()} disabled={save.isPending}
                       className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white">
                 {save.isPending ? tr("Inspecting…") : tr("Save decisions and inspect again")}
               </button>)}>
      {b.secrets.length > 0 && (
        <div className="mb-3 rounded border border-rose-200 bg-rose-50 p-2 text-sm text-rose-800">
          <div className="font-medium">{tr("Secrets found inside files — the export is refused until the content is corrected.")}</div>
          <ul className="mt-1 list-disc pl-5 text-xs">{b.secrets.slice(0, 10).map((f, i) => <li key={i}><span className="font-mono">{f.where}</span>: {word(f.kind ?? "")}</li>)}</ul>
        </div>
      )}
      {(b.row_secrets?.length ?? 0) > 0 && (
        <RowSecrets items={b.row_secrets!} editable={editable} draft={draft} setDraft={setDraft} />
      )}
      {(b.missing?.length ?? 0) > 0 && (
        <div className="mb-3 rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
          <div className="font-medium">{tr("{missing_count} attachment file(s) are missing from storage — the export cannot be ready until they are back.", { missing_count: b.missing_count ?? b.missing.length })}</div>
          <ul className="mt-1 list-disc pl-5 text-xs">
            {b.missing.slice(0, 10).map((m, i) => <li key={i}><span className="font-mono">{m.family}</span> {m.key}{" "}
              <span className="text-amber-700">({m.file})</span></li>)}
          </ul>
          {(b.missing_count ?? b.missing.length) > 10 && <p className="mt-1 text-xs">{tr("… and {value} more.", { value: (b.missing_count ?? b.missing.length) - 10 })}</p>}
        </div>
      )}
      {(b.row_secrets?.length ?? 0) > 0 && b.needs_decision.length === 0 && b.secrets.length === 0 ? null
        : b.needs_decision.length === 0 && b.secrets.length === 0 ? (
        <Empty>{(b.uninspected ?? []).length > 0
          ? tr("No secret found, and nothing that needs a decision; {n} file(s) could not be inspected (below).", { n: b.uninspected!.length })
          : tr("Every file was inspected: no secret, and nothing that needs a decision.")}</Empty>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {b.needs_decision.map((d) => (
              <tr key={d.id} className="border-t border-slate-100 align-top">
                <td className="py-2">
                  <div className="font-mono text-xs">{d.where}</div>
                  <div className="text-xs text-slate-500">{d.status === "finding" ? d.findings.map((f) => f.kind).join("; ")
                    : d.reason ?? d.status}</div>
                </td>
                <td className="w-80 py-2">
                  {editable ? (
                    <select value={draft[d.id] ?? d.outcome ?? ""} onChange={(ev) => setDraft({ ...draft, [d.id]: ev.target.value })}
                            className="w-full rounded border border-amber-400 bg-amber-50 px-2 py-1 text-sm">
                      <option value="">{tr("Choose…")}</option>
                      {d.options.map((o) => <option key={o} value={o}>{word(o)} — {BLOB_HELP[o]}</option>)}
                    </select>
                  ) : <span>{d.outcome ?? "—"}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {b.excluded.length > 0 && <p className="mt-2 text-xs text-slate-500">{tr("{n} file(s) left out by decision.", { n: b.excluded.length })}</p>}
      {(b.uninspected ?? []).length > 0 && <div className="mt-3"><UninspectedList items={b.uninspected!} /></div>}
    </Section>
  );
}

const SECRET_HELP: Record<string, string> = {
  redact: tr("replaced by [redacted] in the archive; the record in ARGUS is not changed"),
  keep: tr("exported as it is: the value leaves ARGUS, and the manifest says so"),
};

/** Secrets found in records' text: each one's record, to open and correct it, and what to do with it. */
function RowSecrets({ items, editable, draft, setDraft }: { items: RowSecret[]; editable: boolean;
  draft: Record<string, string>; setDraft: (d: Record<string, string>) => void }) {
  const pending = items.filter((f) => !f.outcome).length;
  const all = (o: string) => setDraft({ ...draft, ...Object.fromEntries(items.map((f) => [f.id, o])) });
  return (
    <div className="mb-3 rounded border border-rose-200 bg-rose-50 p-2 text-sm text-rose-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium">
          {tr("{n} secret(s) found in records' text", { n: items.length })}{pending ? " " + tr("— {pending} still to decide", { pending }) : ""}{tr(". Correct the record and analyse again, or decide here.")}
        </div>
        {editable && (
          <div className="flex gap-2 text-xs">
            <button type="button" onClick={() => all("redact")} className="rounded border border-rose-300 bg-white px-2 py-1">{tr("Redact all")}</button>
            <button type="button" onClick={() => all("keep")} className="rounded border border-rose-300 bg-white px-2 py-1">{tr("Export all as they are")}</button>
          </div>
        )}
      </div>
      <table className="mt-2 w-full text-sm">
        <tbody>
          {items.map((f) => (
            <tr key={f.id} className="border-t border-rose-100 align-top">
              <td className="py-1.5 pr-2">
                {f.record ? <Link to={f.record.path} target="_blank" className="font-medium text-indigo-700 hover:underline">{f.record.label}</Link>
                  : <span className="text-rose-800">{tr("record not found")}</span>}
                <div className="text-xs text-rose-700">{word(f.kind ?? "")} · <span className="font-mono">{f.where}</span></div>
              </td>
              <td className="w-80 py-1.5">
                {editable ? (
                  <select aria-label={tr("Decision for {where}", { where: f.where })} value={draft[f.id] ?? f.outcome ?? ""}
                          onChange={(ev) => setDraft({ ...draft, [f.id]: ev.target.value })}
                          className="w-full rounded border border-rose-300 bg-white px-2 py-1 text-sm">
                    <option value="">{tr("Choose…")}</option>
                    {f.options.map((o) => <option key={o} value={o}>{o === "redact" ? tr("Redact — {value}", { value: SECRET_HELP[o] }) : tr("Export as it is — {value}", { value: SECRET_HELP[o] })}</option>)}
                  </select>
                ) : <span>{f.outcome === "redact" ? tr("redacted") : f.outcome === "keep" ? tr("exported as it is") : "—"}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ManifestView({ m, sha }: { m: import("../../../api/portabilityTypes").ArchiveManifest; sha: string }) {
  const [raw, setRaw] = useState(false);
  const groups = Object.entries(m.families).reduce<Record<string, [string, typeof m.families[string]][]>>((acc, f) => {
    (acc[f[1].group] ??= []).push(f);
    return acc;
  }, {});
  return (
    <Section title={tr("Manifest")} right={<button type="button" className="text-xs text-indigo-700 hover:underline" onClick={() => setRaw((v) => !v)}>{raw ? tr("Summary") : tr("Raw JSON")}</button>}>
      {raw ? <pre className="max-h-[32rem] overflow-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify(m, null, 1)}</pre> : (
        <div className="space-y-4">
          <KV rows={[
            [tr("Format"), m.format], ["SHA-256", <Mono>{sha}</Mono>],
            [tr("From"), `${m.argus.instance_name ?? ""} ${m.argus.instance_id} · ARGUS ${m.argus.application_version} · schema ${m.argus.database_schema ?? "?"}`],
            [tr("Signed"), m.signature ? `${m.signature.algorithm} by ${m.signature.principal} (${m.signature.key_id})` : "no"],
            [tr("Policy"), m.versions.policy], [tr("Blobs"), `${m.blobs.count} (${bytes(m.blobs.bytes)}) in ${m.blobs.stores.join(", ") || "—"}${m.blobs.excluded ? tr("; {excluded} left out", { excluded: m.blobs.excluded }) : ""}`],
            [tr("People"), m.identity ? `${word(m.identity.profile)} — ${m.identity.identity_columns.join(", ")}` : undefined],
            [tr("Encryption"), m.encryption ? `${m.encryption.algorithm}, for ${m.encryption.recipients.map((r) => r.recipient).join(", ")}` : "none"],
            [tr("Classes left out"), m.classifications.excluded_classes.join(", ") || "none"],
            [tr("Invariants at export"), m.invariants?.ok === null ? tr("not run") : m.invariants?.ok ? "ok" : `failing: ${(m.invariants?.codes ?? []).join(", ")}`],
          ]} />
          <div className="grid gap-3 md:grid-cols-2">
            {Object.entries(groups).map(([group, fams]) => (
              <div key={group}>
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{group}{group === "projection" ? " " + tr("(compared, never loaded)") : ""}</div>
                <table className="mt-1 w-full text-xs">
                  <tbody>
                    {fams.map(([name, f]) => (
                      <tr key={name} className="border-t border-slate-100">
                        <td className="py-0.5">{name}</td>
                        <td className="py-0.5 text-right tabular-nums">{f.rows}</td>
                        <td className="py-0.5 pl-2 text-slate-400">{trn(f.chunks.length, "{n} chunk", "{n} chunks")}
                          {f.chunks.length > 0 && ` · ${[...new Set(f.chunks.map((c) => c.storage ?? "git"))].join(", ")}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}
