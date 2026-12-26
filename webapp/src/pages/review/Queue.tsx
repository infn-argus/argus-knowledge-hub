import { AssistantProposals } from "./AssistantProposals";
import { askText } from "../../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiError, intakeApi, ledgerApi } from "../../api/client";
import type { Decision, LedgerReviewProposal, RecordBrief, ReviewQueue } from "../../api/ledgerTypes";
import { Card, Empty, StatTile } from "../../components/hub/ui";
import { formatTemporal } from "../../components/hub/LedgerPanels";
import { QueueAgeingCard } from "../../components/hub/QueueAgeing";
import { Tr, builtIn, tr } from "../../i18n";

/**
 * Everything waiting on a person: conflicts between sources and confirmations,
 * inferred facts that need a yes or no, installations found from inventory
 * links, and source revisions held because they would retire too much. Every
 * button here records a decision in the ledger; nothing is overwritten.
 */
const CONFLICT_TEXT: Record<string, { title: string; explain: string }> = {
  confirmed_vs_confirmed: {
    title: tr("Two people confirmed different values"),
    explain: tr("The earlier confirmation still applies. Pick the value that is right; the other is superseded, both stay on record."),
  },
  authority_vs_authority: {
    title: tr("Two authoritative sources disagree"),
    explain: tr("The value seen first still applies. Confirm the right one."),
  },
  source_vs_confirmed: {
    title: tr("A source disagrees with a confirmed value"),
    explain: tr("The confirmed value stays. If the source is right, change the value on the record."),
  },
  contributory_disagreement: {
    title: tr("Sources disagree"),
    explain: tr("The most recent observation is used for now."),
  },
  possible_overlap: {
    title: tr("Installations may overlap"),
    explain: tr("Their dates are not precise enough to tell. Give an exact date to one of them."),
  },
  port_confirmation_required: {
    title: tr("A bus segment needs its port confirmed"),
    explain: tr("The segment carries a safety class, or the only match is not backed by the IT registry. Pick the port for the unit installed now; the choice applies to this installation only."),
  },
  port_mapping_unresolved: {
    title: tr("No single port matches a bus segment"),
    explain: tr("The unit installed now has no port, or several, that meet the requirement. Fix the IT registry or confirm the port."),
  },
  port_map_invalid: {
    title: tr("A confirmed port is no longer compatible"),
    explain: tr("The port confirmed for this installation fails a hard check. A confirmation never overrides compatibility."),
  },
  merge_installation_overlap: {
    title: tr("A merge left one unit installed in two places at once"),
    explain: tr("The merged records were both installed at overlapping times. End one of the installations, or undo the merge from the merged record."),
  },
  identity_candidate: {
    title: tr("Two records may be the same thing"),
    explain: tr("They share a strong identifier. Nothing is merged automatically: merge them, or say they are different."),
  },
  retirement_blocked: {
    title: tr("A source dropped a position that is still occupied"),
    explain: tr("The position stays active because a confirmed installation is current. End the installation if the unit was removed."),
  },
};

function RecordLink({ r }: { r: RecordBrief | null }) {
  if (!r) return <span className="text-slate-400">—</span>;
  return (
    <Link to={`/assets/${r.uid}`} className="font-medium text-slate-900 hover:underline">
      {r.name}
      <span className="ml-1.5 font-mono text-[11px] font-normal text-slate-400">{r.key}</span>
    </Link>
  );
}

function show(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v;
  if (typeof v === "object" && v && "ref" in (v as object)) return String((v as { ref: string }).ref);
  if (typeof v === "object" && v && "type" in (v as object)) return `a ${(v as { type: string }).type}`;
  return JSON.stringify(v);
}

export function ReviewQueuePage() {
  const queryClient = useQueryClient();
  const review = useQuery({ queryKey: ["ledger-review"], queryFn: ledgerApi.review, refetchInterval: 30_000 });
  const done = () => {
    queryClient.invalidateQueries({ queryKey: ["ledger-review"] });
    queryClient.invalidateQueries({ queryKey: ["installations"] });
    queryClient.invalidateQueries({ queryKey: ["hub-asset"] });
  };
  const decide = useMutation({ mutationFn: (batch: Decision[]) => ledgerApi.decide(batch), onSuccess: done });
  const confirmInst = useMutation({ mutationFn: (uid: string) => ledgerApi.confirmInstallation(uid), onSuccess: done });
  const rejectInst = useMutation({ mutationFn: (uid: string) => ledgerApi.rejectInstallation(uid), onSuccess: done });
  const approve = useMutation({ mutationFn: (id: string) => ledgerApi.approveRevision(id), onSuccess: done });
  const rejectRev = useMutation({ mutationFn: (id: string) => ledgerApi.rejectRevision(id), onSuccess: done });
  const portMap = useMutation({
    mutationFn: (v: { segment: string; installation: string; port: string }) =>
      ledgerApi.confirmPortMap(v.segment, { installation_uid: v.installation, port_uid: v.port }),
    onSuccess: done,
  });
  const merge = useMutation({
    mutationFn: (v: { survivor: string; loser: string }) =>
      ledgerApi.merge({ survivor_uid: v.survivor, loser_uid: v.loser, reason: "merged from the review queue" }),
    onSuccess: done,
  });
  const dismiss = useMutation({
    mutationFn: (v: { records: string[]; kind: "reject_candidate" | "confirm_new" }) => ledgerApi.dismissCandidate(v),
    onSuccess: done,
  });
  const error = [decide, confirmInst, rejectInst, approve, rejectRev, portMap, merge, dismiss].find((m) => m.isError)
    ?.error;

  if (review.isLoading) return <p className="text-sm text-slate-500">{tr("Loading the review queue…")}</p>;
  if (!review.data) return <p className="text-sm text-red-600">{tr("The review queue could not be loaded.")}</p>;
  const q: ReviewQueue = review.data;
  const blocking = q.conflicts.filter((c) => c.severity === "blocking");
  const other = q.conflicts.filter((c) => c.severity !== "blocking");

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{tr("Review queue")}</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          {tr("Decisions only a person can make. Each one is recorded with its author; nothing is overwritten.")}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <StatTile label={tr("Blocking conflicts")} value={q.counts.blocking} tone={q.counts.blocking ? "red" : "slate"} />
        <StatTile label={tr("Held revisions")} value={q.counts.held_revisions} tone={q.counts.held_revisions ? "red" : "slate"} />
        <StatTile label={tr("Installations to confirm")} value={q.counts.installation_proposals} tone="amber" />
        <StatTile label={tr("Facts to confirm")} value={q.counts.proposals} tone="amber" />
        <StatTile label={tr("Other conflicts")} value={other.length} />
      </div>
      <QueueAgeingCard />
      <AssistantProposals />
      {error && (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error instanceof ApiError ? JSON.stringify((error.body as { detail?: unknown })?.detail) : tr("The decision failed.")}
        </p>
      )}

      {q.held_revisions.length > 0 && (
        <Card title={tr("Source revisions held before they change anything")}>
          <ul className="divide-y divide-slate-100">
            {q.held_revisions.map((h) => (
              <li key={h.revision_id} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900">
                    {h.stream_id} <span className="font-mono text-xs text-slate-500">@ {h.revision.slice(0, 12)}</span>
                  </p>
                  <ul className="mt-0.5 list-disc pl-5 text-xs text-slate-600">
                    {h.reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => approve.mutate(h.revision_id)} className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white">
                    {tr("Approve and publish")}
                  </button>
                  <button onClick={() => rejectRev.mutate(h.revision_id)} className="rounded border border-slate-300 px-3 py-1.5 text-xs">
                    {tr("Reject revision")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={tr("Conflicts")}>
        {blocking.length + other.length === 0 ? (
          <Empty>{tr("No conflicts.")}</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {[...blocking, ...other].map((c) => {
              const text = CONFLICT_TEXT[c.type] ?? { title: c.type, explain: "" };
              const values = (c.detail.values as unknown[] | undefined) ?? [];
              const decisions = (c.detail.decisions as string[] | undefined) ?? [];
              return (
                <li key={c.conflict_id} className="py-3">
                  <div className="flex flex-wrap items-baseline gap-2">
                    {c.severity === "blocking" && (
                      <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-700">{tr("blocking")}</span>
                    )}
                    <span className="text-sm font-medium text-slate-900">{text.title}</span>
                    <span className="text-sm text-slate-500">{tr("on")}</span>
                    <RecordLink r={c.record} />
                    {c.predicate && <span className="font-mono text-xs text-slate-500">{c.predicate}</span>}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">{text.explain}</p>
                  {(c.type === "confirmed_vs_confirmed" || c.type === "authority_vs_authority") && c.record && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {values.map((v, i) => (
                        <button
                          key={i}
                          onClick={() =>
                            decide.mutate([
                              decisions.length
                                ? { kind: "supersede", subject_uid: c.record!.uid, predicate: c.predicate!, member: c.member,
                                    value: v, supersedes: decisions }
                                : { kind: "confirm", subject_uid: c.record!.uid, predicate: c.predicate!, member: c.member, value: v },
                            ])
                          }
                          className="rounded border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-50"
                        >
                          {tr("Keep “{v}”", { v: show(v) })}
                        </button>
                      ))}
                    </div>
                  )}
                  {c.type === "identity_candidate" && (
                    <IdentityActions
                      records={(c.detail.records as string[]) ?? []}
                      evidence={String(c.detail.evidence ?? "")}
                      onMerge={(survivor, loser) => merge.mutate({ survivor, loser })}
                      onDismiss={(kind) => dismiss.mutate({ records: c.detail.records as string[], kind })}
                    />
                  )}
                  {c.type.startsWith("port_") && c.record && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {((c.detail.candidates as { port_uid: string; label: string }[] | undefined) ?? []).map((p) => (
                        <button
                          key={p.port_uid}
                          onClick={() =>
                            portMap.mutate({
                              segment: c.record!.uid,
                              installation: String(c.detail.installation_uid),
                              port: p.port_uid,
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-50"
                        >
                          {tr("Use {label}", { label: p.label })}
                        </button>
                      ))}
                      {typeof c.detail.failed === "string" && (
                        <span className="text-xs text-red-700">{tr("failed: {failed}", { failed: c.detail.failed })}</span>
                      )}
                      <Link to={`/assets/${c.record.uid}#installations`} className="text-xs text-indigo-700 hover:underline">
                        {tr("See why each port was ruled out")}
                      </Link>
                    </div>
                  )}
                  {c.type === "source_vs_confirmed" && (
                    <p className="mt-1 text-xs text-slate-600">
                      <Tr text="Confirmed: <s/>" tags={{ s: () => <span className="font-mono">{show(c.detail.confirmed)}</span> }} />{" · "}<Tr text="sources say <s/>" tags={{ s: () => <span className="font-mono">{((c.detail.sources as unknown[]) ?? []).map(show).join(", ")}</span> }} />
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title={tr("Installations found from inventory links")}>
        {q.installation_proposals.length === 0 ? (
          <Empty>{tr("No installation waits for confirmation.")}</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {q.installation_proposals.map((p) => (
              <li key={p.uid} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="text-sm">
                  <RecordLink r={p.asset} /> <span className="text-slate-500">{tr("at")}</span> <RecordLink r={p.position} />
                  <p className="text-xs text-slate-500">{tr("since {valid_from}", { valid_from: formatTemporal(p.valid_from, "from") })}</p>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => confirmInst.mutate(p.uid)} className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white">
                    {tr("Confirm")}
                  </button>
                  <button onClick={() => rejectInst.mutate(p.uid)} className="rounded border border-slate-300 px-3 py-1.5 text-xs">
                    {tr("Reject")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={tr("Facts waiting for confirmation")}>
        {q.proposals.length === 0 ? (
          <Empty>{tr("No inferred or proposed fact waits for a decision.")}</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {q.proposals.map((p) => p.ai ? (
              <AIProposal key={p.claim_id} p={p} onDone={done} />
            ) : (
              <li key={p.claim_id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0 text-sm">
                  <RecordLink r={p.record} />{" "}
                  {p.match ? (
                    <>
                      <Tr text="is a <b/>" tags={{ b: () => <b>{p.match!.model_name}</b> }} />
                      {p.match.catalogue_id && <span className="font-mono text-xs text-slate-500"> ({p.match.catalogue_id})</span>}
                      <p className="text-xs text-slate-500">
                        {tr("GLPI says {glpi_manufacturer} / {glpi_model}", { glpi_manufacturer: p.match.glpi_manufacturer, glpi_model: p.match.glpi_model })}{" · "}{p.match.match === "exact" ? tr("exact match") : tr("near match, score {score}", { score: p.match.score })}
                      </p>
                    </>
                  ) : (
                    <>
                      <span className="font-mono text-xs text-slate-500">{p.predicate}</span>{" "}
                      <span className="font-mono text-xs">{show(p.value)}</span>
                      <p className="text-xs text-slate-500">
                        {p.rule_id ? tr("{method} by {rule_id}", { method: p.method, rule_id: p.rule_id }) : `${p.method} `}{" · "}{p.stream_id}
                      </p>
                    </>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => decide.mutate([{ kind: "accept", target: { claim_id: p.claim_id } }])}
                    className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white"
                  >
                    {tr("Accept")}
                  </button>
                  <button
                    onClick={() => decide.mutate([{ kind: "reject", target: { claim_id: p.claim_id, scope: "fingerprint" } }])}
                    className="rounded border border-slate-300 px-3 py-1.5 text-xs"
                    title={tr("Rejects this inference; the same rule will not propose it again")}
                  >
                    {tr("Reject")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <RulesCard />

      {q.provisional_records.length > 0 && (
        <Card title={tr("Provisional records")}>
          <ul className="flex flex-wrap gap-2 py-1">
            {q.provisional_records.map((r) => (
              <li key={r.uid}>
                <Link to={`/assets/${r.uid}#provenance`} className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50">
                  {r.name} <span className="text-slate-400">{builtIn(r.type)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

/** Which semantic rule runs for each inference family, and whether the
 * catalogue passes its signature check (§7.9). */
function RulesCard() {
  const rules = useQuery({ queryKey: ["ledger-rules"], queryFn: ledgerApi.rules });
  if (!rules.data) return null;
  // Only the rules a source of this workspace runs: an IT workspace has no magnet power supplies to infer.
  const active = rules.data.rules.filter((r) => r.active && r.used_here !== false);
  if (active.length === 0 && rules.data.check.length === 0) return null;
  return (
    <Card
      title={tr("Inference rules in force")}
      action={
        rules.data.check.length === 0 ? (
          <span className="text-xs text-emerald-700">{tr("catalogue check passes")}</span>
        ) : (
          <span className="text-xs text-red-700">{tr("{n} catalogue problem(s)", { n: rules.data.check.length })}</span>
        )
      }
    >
      <ul className="divide-y divide-slate-100">
        {active.map((r) => (
          <li key={r.rule_id} className="py-2 text-sm">
            <span className="font-mono text-xs text-slate-900">{r.rule_id}</span>
            <span className="ml-2 text-xs text-slate-500">{tr("implementation {active_impl}", { active_impl: r.active_impl })}</span>
            <p className="text-xs text-slate-600">{r.meaning}</p>
          </li>
        ))}
      </ul>
      {rules.data.check.map((e) => (
        <p key={e} className="text-xs text-red-700">
          {e}
        </p>
      ))}
    </Card>
  );
}

function IdentityActions({
  records,
  evidence,
  onMerge,
  onDismiss,
}: {
  records: string[];
  evidence: string;
  onMerge: (survivor: string, loser: string) => void;
  onDismiss: (kind: "reject_candidate" | "confirm_new") => void;
}) {
  const [a, b] = records;
  const one = useQuery({ queryKey: ["ledger-facts", a], queryFn: () => ledgerApi.facts(a), enabled: !!a });
  const two = useQuery({ queryKey: ["ledger-facts", b], queryFn: () => ledgerApi.facts(b), enabled: !!b });
  const ra = one.data?.record;
  const rb = two.data?.record;
  return (
    <div className="mt-2 space-y-2">
      <p className="text-xs text-slate-600">{evidence}</p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <RecordLink r={ra ?? null} /> <span className="text-slate-400">{tr("and")}</span> <RecordLink r={rb ?? null} />
      </div>
      <div className="flex flex-wrap gap-2">
        {ra && rb && (
          <>
            <button onClick={() => onMerge(a, b)} className="rounded border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-50">
              {tr("Merge into {key}", { key: ra.key })}
            </button>
            <button onClick={() => onMerge(b, a)} className="rounded border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-50">
              {tr("Merge into {key}", { key: rb.key })}
            </button>
          </>
        )}
        <button onClick={() => onDismiss("confirm_new")} className="rounded border border-slate-300 px-3 py-1 text-xs">
          {tr("Both are real, different items")}
        </button>
        <button onClick={() => onDismiss("reject_candidate")} className="rounded border border-slate-300 px-3 py-1 text-xs">
          {tr("Not the same — dismiss")}
        </button>
      </div>
    </div>
  );
}


/** A value an assistant read from a file or a note (asset-model-revision §23.11): shown with where it was
 * read and what it would replace. Confirming makes it the reviewer's own statement; editing confirms the
 * corrected value; either way the proposal stays in the record's history. */
function AIProposal({ p, onDone }: { p: LedgerReviewProposal; onDone: () => void }) {
  const decide = useMutation({
    mutationFn: (v: { action: "confirm" | "edit" | "reject"; value?: unknown; reason?: string }) =>
      intakeApi.decide(p.claim_id, v.action, v.value, v.reason),
    onSuccess: onDone,
  });
  const ai = p.ai!;
  const field = p.predicate.replace(/^attr:/, "");
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-2.5">
      <div className="min-w-0 text-sm">
        <RecordLink r={p.record} /> <span className="text-xs text-slate-500">{field}</span>{" "}
        <span className="font-medium">{show(p.value)}</span>
        {ai.current !== null && ai.current !== undefined && ai.current !== "" && (
          <span className="text-xs text-slate-400">{tr("(now {current})", { current: show(ai.current) })}</span>
        )}
        <p className="text-xs text-slate-500">
          {ai.confidence !== null ? ai.quote ? ai.grounded ? <Tr text={"<s>AI proposal</s> {Math}% · read from “{quote}”"} values={{ Math: Math.round(ai.confidence * 100), quote: ai.quote }} tags={{ s: (c) => <span className="rounded bg-violet-50 px-1 text-violet-700">{c}</span> }} /> : <Tr text={"<s>AI proposal</s> {Math}% · could not point to where it read this"} values={{ Math: Math.round(ai.confidence * 100) }} tags={{ s: (c) => <span className="rounded bg-violet-50 px-1 text-violet-700">{c}</span> }} /> : <Tr text={"<s>AI proposal</s> {Math}% · no evidence given"} values={{ Math: Math.round(ai.confidence * 100) }} tags={{ s: (c) => <span className="rounded bg-violet-50 px-1 text-violet-700">{c}</span> }} /> : ai.quote ? ai.grounded ? <Tr text={"<s>AI proposal</s> read from “{quote}”"} values={{ quote: ai.quote }} tags={{ s: (c) => <span className="rounded bg-violet-50 px-1 text-violet-700">{c}</span> }} /> : <Tr text="<s>AI proposal</s> could not point to where it read this" tags={{ s: (c) => <span className="rounded bg-violet-50 px-1 text-violet-700">{c}</span> }} /> : <Tr text="<s>AI proposal</s> no evidence given" tags={{ s: (c) => <span className="rounded bg-violet-50 px-1 text-violet-700">{c}</span> }} />}
          {ai.model ? " · " + (ai.profile_id ? `${ai.model}` : tr("{model} (not evaluated)", { model: ai.model })) : ""}
          {ai.requested_by ? " · " + tr("asked by {requested_by}", { requested_by: ai.requested_by }) : ""}
        </p>
        {decide.isError && <p className="text-xs text-red-600">{(decide.error as Error).message}</p>}
      </div>
      <div className="flex gap-2">
        <button onClick={() => decide.mutate({ action: "confirm" })}
                className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white">{tr("Confirm")}</button>
        <button onClick={async () => {
                  const v = await askText(tr("The right value for {field}:", { field }), String(p.value ?? ""));
                  if (v) decide.mutate({ action: "edit", value: v });
                }}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs">{tr("Correct")}</button>
        <button onClick={async () => {
                  const why = await askText(tr("Why is it wrong?"));
                  if (why) decide.mutate({ action: "reject", reason: why });
                }}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs">{tr("Reject")}</button>
      </div>
    </li>
  );
}
