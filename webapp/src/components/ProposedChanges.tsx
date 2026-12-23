import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { aiApi } from "../api/client";
import type { AskAction } from "../api/types";

/** What each lookup is, in words. */
export const TOOL_WORDS: Record<string, string> = {
  search_objects: "Searching equipment",
  list_types: "Looking up the types",
  get_object: "Opening a record",
  search_tickets: "Searching tickets",
  get_ticket: "Opening a ticket",
  search_documents: "Searching documentation",
  search_knowledge: "Reading what is written",
  get_document: "Opening a document",
  graph_neighbours: "Following connections",
  where_is: "Finding where it is",
  impact_analysis: "Working out what depends on it",
  root_cause_analysis: "Looking for root causes",
  root_cause_from_alarms: "Looking for the cause of the alarms",
  single_points_of_failure: "Looking for single points of failure",
  knowledge_summary: "Counting what this workspace holds",
  search_help: "Reading the user guide",
  read_help: "Opening a guide topic",
  workspace_access: "Checking who has access",
  propose_create_record: "Proposing a new record",
  propose_update_record: "Proposing a change",
  propose_relation: "Proposing a relation",
  propose_ticket: "Proposing a ticket",
  scene_plans: "Looking up the floor plans",
  scene_find: "Looking around the plan",
  show_in_3d: "Showing it in 3D",
  scene_route: "Finding the way",
  propose_tour: "Putting a tour together",
};

const STATUS: Record<AskAction["status"], { mark: string; tone: string; word: string }> = {
  proposed: { mark: "○", tone: "text-indigo-600", word: "waiting for you" },
  applied: { mark: "✓", tone: "text-emerald-600", word: "applied" },
  failed: { mark: "✕", tone: "text-rose-600", word: "failed" },
  discarded: { mark: "–", tone: "text-slate-400", word: "discarded" },
};

/** The changes a turn proposed. Nothing has changed until they are applied here, and then they go
 * through the same checks as the forms, with your permissions, in your name. */
export function ProposedChanges({ actions, conversationId }: { actions: AskAction[]; conversationId: string | null }) {
  const queryClient = useQueryClient();
  const pending = actions.filter((a) => a.status === "proposed");
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(pending.map((a) => a.id)));
  useEffect(() => {
    setChosen((was) => new Set([...was, ...pending.filter((a) => !was.has(a.id)).map((a) => a.id)]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending.length]);
  const decide = useMutation({
    mutationFn: ({ apply, ids }: { apply: boolean; ids: string[] }) =>
      apply ? aiApi.applyActions(conversationId!, ids) : aiApi.discardActions(conversationId!, ids),
    onSuccess: (all) => {
      queryClient.setQueryData(["ask-actions", conversationId], all);
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
      void queryClient.invalidateQueries({ queryKey: ["tours"] });
    },
  });
  const ids = pending.filter((a) => chosen.has(a.id)).map((a) => a.id);
  return (
    <div className="border-t border-slate-100 px-3 py-2">
      <p className="text-xs font-medium text-slate-700">
        Proposed changes{" "}
        <span className="font-normal text-slate-500">
          {pending.length ? "— nothing has been changed yet" : ""}
        </span>
      </p>
      <ul className="mt-1 space-y-0.5">
        {actions.map((a) => {
          const st = STATUS[a.status];
          return (
            <li key={a.id} className="flex items-start gap-2 text-xs">
              {a.status === "proposed" ? (
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={chosen.has(a.id)}
                  onChange={(e) =>
                    setChosen((was) => {
                      const next = new Set(was);
                      if (e.target.checked) next.add(a.id);
                      else next.delete(a.id);
                      return next;
                    })
                  }
                  aria-label={`Include A${a.number}`}
                />
              ) : (
                <span className={`w-3 shrink-0 text-center ${st.tone}`}>{st.mark}</span>
              )}
              <span className="shrink-0 font-mono text-slate-400">A{a.number}</span>
              <span className="min-w-0 flex-1">
                <span className="text-slate-800">{a.summary}</span>
                {a.reason && <span className="block text-slate-500">{a.reason}</span>}
                {a.status === "applied" && a.kind === "help_centre_service" && a.result?.path && (
                  <Link className="ml-1 text-indigo-600 underline" to={String(a.result.path)}>Open the Help centre to publish it</Link>
                )}
                {a.status === "applied" && a.kind === "tour" && a.result?.path && (
                  <Link className="ml-1 text-indigo-600 underline" to={String(a.result.path)}>Follow the draft</Link>
                )}
                {a.status === "applied" && a.kind !== "help_centre_service" && a.kind !== "tour" && a.result?.uid && (
                  <Link className="ml-1 text-indigo-600 underline"
                        to={`/${a.kind === "ticket" ? "tickets" : a.kind === "document" ? "documents" : "assets"}/${encodeURIComponent(a.result.uid)}`}>
                    {a.result.key ?? "open"}
                  </Link>
                )}
                {a.status === "applied" && a.kind === "pull_request" && a.result?.url && (
                  <a className="ml-1 text-indigo-600 underline" href={a.result.url} target="_blank" rel="noreferrer">
                    {a.result.key ?? "pull request"}
                  </a>
                )}
                {a.status === "proposed" && a.kind === "help_centre_service" && (
                  <span className="block text-slate-500">
                    Applying creates the service as a draft, if you administer the site; it takes requests once it is
                    published in Administration → Help centre and its destination workspace has authorised it.
                  </span>
                )}
                {a.status === "proposed" && a.kind === "tour" && (
                  <span className="block text-slate-500">
                    Applying keeps it as a draft only editors see. Read what is said at each stop, then publish it from the tour's editor.
                  </span>
                )}
                {a.status === "proposed" && a.kind === "pull_request" && (
                  <span className="block text-slate-500">
                    Applying opens a draft pull request that names you as the person who confirmed it; the
                    repository's reviewers decide, ARGUS does not merge it.
                  </span>
                )}
                {a.error && <span className="block text-rose-600">{a.error}</span>}
              </span>
              <span className={`shrink-0 ${st.tone}`}>{st.word}</span>
            </li>
          );
        })}
      </ul>
      {pending.length > 0 && (
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            disabled={!conversationId || !ids.length || decide.isPending}
            onClick={() => decide.mutate({ apply: true, ids })}
            className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white disabled:bg-slate-300"
          >
            {decide.isPending ? "Applying…" : `Apply ${ids.length === pending.length ? "all" : ids.length}`}
          </button>
          <button
            type="button"
            disabled={!conversationId || !ids.length || decide.isPending}
            onClick={() => decide.mutate({ apply: false, ids })}
            className="rounded border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Discard
          </button>
          {decide.isError && <span className="text-xs text-rose-600">{String((decide.error as Error).message)}</span>}
        </div>
      )}
    </div>
  );
}
