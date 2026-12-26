import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { aiApi, ApiError } from "../api/client";
import { Tr, locale, tr } from "../i18n";

const KIND_LABEL: Record<string, string> = {
  document: tr("Documents"),
  ticket: tr("Tickets"),
  ticket_comment: tr("Ticket comments"),
  attachment: tr("Attached files"),
  asset_comment: tr("Equipment comments"),
};

/** The written knowledge Ask ARGUS can search by meaning: what is indexed, and a button to bring it up to
 * date (only what changed since the last run is embedded again). */
export function KnowledgeIndex() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["ai-knowledge"],
    queryFn: aiApi.knowledge,
    refetchInterval: (q) => (q.state.data?.run?.state === "running" ? 3000 : false),
  });
  const reindex = useMutation({
    mutationFn: aiApi.reindexKnowledge,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["ai-knowledge"] }),
  });
  const s = status.data;
  const run = s?.run;
  const running = run?.state === "running";
  const result = run?.result;
  return (
    <section className="mt-6 rounded border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{tr("Written knowledge for Ask ARGUS")}</h2>
      <p className="mt-1 text-xs text-slate-600">
        {tr("Procedures, tickets and their comments, comments on equipment and the text of attached files (datasheets, manuals) are cut into passages and indexed with the embedding model, so Ask ARGUS can find what they say by meaning, in any language. Each answer still only shows what the person asking may read.")}
      </p>
      {s && !s.pgvector && (
        <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <Tr text="This database has no pgvector extension. Run Postgres with pgvector (the <c>pgvector/pgvector:pg16-trixie</c> image) to enable it." tags={{ c: (c) => <code>{c}</code> }} />
        </p>
      )}
      {s && s.pgvector && !s.embedding_model && (
        <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <Tr text="Set an embedding model above (for example <c>qwen3-embedding-8b</c>) to index." tags={{ c: (c) => <code>{c}</code> }} />
        </p>
      )}
      {s?.ready && (
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
          {Object.keys(KIND_LABEL).map((k) => (
            <div key={k} className="flex justify-between gap-2">
              <dt className="text-slate-500">{KIND_LABEL[k]}</dt>
              <dd className="tabular-nums text-slate-900">
                {s.sources[k] ?? 0} <span className="text-slate-400">{tr("({value} passages)", { value: s.passages[k] ?? 0 })}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!s?.pgvector || !s?.embedding_model || running || reindex.isPending}
          onClick={() => reindex.mutate()}
          className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:bg-slate-300"
        >
          {running ? tr("Indexing…") : s?.run ? tr("Update the index") : tr("Build the index")}
        </button>
        {run && !running && (
          <span className="text-xs text-slate-500">
            {run.finished_at ? tr("Last run {value}", { value: new Date(run.finished_at).toLocaleString(locale()) }) : tr("Last run")}
            {result && typeof result.indexed === "number" &&
              " " + (result.unreadable ? tr("— {indexed} indexed, {unchanged} unchanged, {removed} removed, {unreadable} without text (scans?) in {seconds}s", { indexed: result.indexed, unchanged: result.unchanged ?? 0, removed: result.removed ?? 0, unreadable: result.unreadable, seconds: result.seconds }) : tr("— {indexed} indexed, {unchanged} unchanged, {removed} removed in {seconds}s", { indexed: result.indexed, unchanged: result.unchanged ?? 0, removed: result.removed ?? 0, seconds: result.seconds }))}
          </span>
        )}
        {reindex.isError && (
          <span className="text-xs text-rose-700">
            {reindex.error instanceof ApiError ? String(reindex.error.detail ?? reindex.error.message) : String(reindex.error)}
          </span>
        )}
      </div>
      {s?.schedule?.active && (
        <p className="mt-2 text-xs text-slate-500">
          {s.schedule.on_publish ? tr("Documents are indexed as they are published.") + " " : ""}
          {s.schedule.interval_hours > 0 && s.schedule.next_at
            ? new Date(s.schedule.next_at) <= new Date() ? tr("Next scheduled update within minutes (every {interval_hours} h).", { interval_hours: s.schedule.interval_hours }) : tr("Next scheduled update {value} (every {interval_hours} h).", { value: new Date(s.schedule.next_at).toLocaleString(locale()), interval_hours: s.schedule.interval_hours })
            : tr("No scheduled updates.")}
        </p>
      )}
      {result?.failed && result.failed.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs text-rose-700">
          {result.failed.slice(0, 5).map((f) => <li key={f}>{f}</li>)}
        </ul>
      )}
    </section>
  );
}
