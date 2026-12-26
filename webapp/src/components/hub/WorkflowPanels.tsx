/** A ticket's workflow (the moves its type allows and what each needs), its
 * watchers, and the notification bell in the header. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { issuesApi, membersApi, workflowApi, workspacesApi } from "../../api/client";
import type { NotificationView, WorkflowTransition } from "../../api/ledgerTypes";
import { openInWorkspace } from "../../api/session";
import { useCurrentWorkspaceId } from "../../api/useCurrentWorkspaceId";
import { errorText } from "./LedgerPanels";
import { useRights } from "../../lib/permissions";
import { MENU_ITEM, MoreMenu } from "../MoreMenu";
import { UserPicker } from "../UserPicker";
import { Card } from "./ui";
import { builtIn, locale, tr, word } from "../../i18n";

const CATEGORY_TONE: Record<string, string> = {
  open: "bg-slate-100 text-slate-700",
  active: "bg-indigo-50 text-indigo-700",
  waiting: "bg-amber-50 text-amber-800",
  done: "bg-emerald-50 text-emerald-700",
};

/** Where a ticket stands and what comes next, in one bar under its title: its state, "Take it on" while nobody has it,
 *  then the moves its workflow allows, the usual next one first. The only place its state is changed. */
export function TicketSteps({ ticketUid, assignee, meaning }: { ticketUid: string; assignee: string | null; meaning?: string | null }) {
  const queryClient = useQueryClient();
  const can = useRights().can_modify_tickets;
  const moves = useQuery({ queryKey: ["ticket-transitions", ticketUid], queryFn: () => workflowApi.transitions(ticketUid) });
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me, staleTime: 300_000 });
  const people = useQuery({ queryKey: ["members", "assignable"], queryFn: membersApi.assignable });
  const [pending, setPending] = useState<WorkflowTransition | null>(null);
  const [chosen, setAssignee] = useState<string | null>(null);
  const [resolution, setResolution] = useState("");
  const [comment, setComment] = useState("");
  const myself = me.data?.user_id ?? null;
  const who = chosen ?? assignee ?? (people.data?.some((m) => m.user_id === myself) ? myself : null);
  const done = () => {
    setPending(null);
    setAssignee(null);
    setResolution("");
    setComment("");
    for (const key of ["ticket-transitions", "issues", "issue-comments", "issue-history", "ticket-watchers", "hub-ticket", "notifications"])
      queryClient.invalidateQueries({ queryKey: [key] });
  };
  const move = useMutation({
    mutationFn: (t: WorkflowTransition) =>
      workflowApi.transition(ticketUid, {
        to: t.to,
        assignee: (t.requires.includes("assignee") && who) || undefined,
        resolution: resolution || undefined,
        comment: comment || undefined,
      }),
    onSuccess: done,
  });
  const m = moves.data;
  const current = m?.states.find((s) => s.key === m.state);
  // Taking it on is the move into work, with one's own name on it; where the workflow asks for more, the name alone.
  const start = m && current?.category === "open"
    ? m.transitions.find((t) => t.category === "active" && t.requires.every((r) => r === "assignee")) : undefined;
  const take = useMutation({
    mutationFn: async () => {
      if (start) await workflowApi.transition(ticketUid, { to: start.to, assignee: myself! });
      else await issuesApi.update(ticketUid, { assignee: myself });
    },
    onSuccess: done,
  });
  if (!m) return null;
  const free = can && !assignee && !!myself && current?.category !== "done" && !!people.data?.some((x) => x.user_id === myself);
  const next = m.transitions.find((t) => t.category === (current?.category === "open" ? "active" : "done") && t.category !== current?.category);
  const steps = next ? [next, ...m.transitions.filter((t) => t !== next)] : m.transitions;
  const label = (t: WorkflowTransition) => (t.name === "Move" || t.name === t.to_name ? `→ ${builtIn(t.to_name)}` : builtIn(t.name));
  const go = (t: WorkflowTransition) => (t.requires.length ? setPending(t) : move.mutate(t));
  const busy = move.isPending || take.isPending;
  return (
    <section aria-label={tr("Next step")} className="mt-4 rounded-lg border border-slate-200 bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded px-2 py-1 text-sm font-medium ${CATEGORY_TONE[current?.category ?? "open"]}`}>{builtIn(m.state_name)}</span>
        <span className="min-w-0 flex-1 basis-40 text-xs text-slate-500">
          {meaning}
          {current?.sla_hours ? `${meaning ? " · " : ""}${tr("escalates after {sla_hours} h in this state", { sla_hours: current.sla_hours })}` : ""}
        </span>
        {free && (
          <button type="button" disabled={busy} onClick={() => take.mutate()} title={tr("It becomes yours, and work on it starts")}
                  className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">{tr("Take it on")}</button>
        )}
        {can && steps.slice(0, 3).map((t, i) => (
          <button key={t.to} type="button" disabled={busy} onClick={() => go(t)}
                  title={t.requires.length ? tr("Needs {requires}", { requires: t.requires.map(word).join(", ") }) : tr("Moves it to {state}", { state: builtIn(t.to_name) })}
                  className={`rounded px-3 py-1.5 text-sm disabled:opacity-50 ${i === 0 && t === next && !free
                    ? "bg-slate-900 font-medium text-white hover:bg-slate-800" : "border border-slate-300 text-slate-700 hover:bg-slate-50"}`}>
            {label(t)}
          </button>
        ))}
        {can && steps.length > 3 && (
          <MoreMenu label={tr("Other states")}>
            {(close) => steps.slice(3).map((t) => (
              <button key={t.to} type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); go(t); }}>{label(t)}</button>
            ))}
          </MoreMenu>
        )}
      </div>
      {pending && (
        <div className="mt-3 max-w-xl space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
          <p className="font-medium text-slate-800">{tr("{name} needs:", { name: pending.name === "Move" ? builtIn(pending.to_name) : builtIn(pending.name) })}</p>
          {pending.requires.includes("assignee") && (
            <div className="flex items-center gap-2"><span className="text-xs text-slate-500">{tr("Assignee")}</span>
              <UserPicker members={people.data ?? []} value={who} onChange={(id) => setAssignee(id ?? "")} /></div>
          )}
          {pending.requires.includes("resolution") && (
            <input value={resolution} onChange={(e) => setResolution(e.target.value)} aria-label={tr("Resolution")} placeholder={tr("Resolution (Fixed, Won't fix, …)")} className="w-full rounded border border-slate-300 bg-white px-2 py-1" />
          )}
          {pending.requires.includes("comment") && (
            <textarea value={comment} onChange={(e) => setComment(e.target.value)} aria-label={tr("Comment")} placeholder={tr("Comment")} rows={2} className="w-full rounded border border-slate-300 bg-white px-2 py-1" />
          )}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => move.mutate(pending)} className="rounded bg-slate-900 px-3 py-1 font-medium text-white disabled:opacity-50">
              {pending.name === "Move" ? tr("Move") : builtIn(pending.name)}
            </button>
            <button type="button" onClick={() => setPending(null)} className="rounded border border-slate-300 bg-white px-3 py-1">
              {tr("Cancel")}
            </button>
          </div>
        </div>
      )}
      {(move.isError || take.isError) && <p role="alert" className="mt-2 text-sm text-red-600">{errorText(move.error ?? take.error)}</p>}
    </section>
  );
}

export function WatchersCard({ ticketUid }: { ticketUid: string }) {
  const queryClient = useQueryClient();
  const watchers = useQuery({ queryKey: ["ticket-watchers", ticketUid], queryFn: () => workflowApi.watchers(ticketUid) });
  // A watcher is kept by id or address: shown by name where the person is known here.
  const members = useQuery({ queryKey: ["members"], queryFn: membersApi.directory });
  const nameOf = (w: string) => {
    const m = members.data?.find((x) => x.user_id === w || x.email === w);
    return m ? m.name || m.email : w;
  };
  const [who, setWho] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["ticket-watchers", ticketUid] });
  const add = useMutation({ mutationFn: (u?: string) => workflowApi.watch(ticketUid, u), onSuccess: () => { setWho(""); refresh(); } });
  const remove = useMutation({ mutationFn: (u: string) => workflowApi.unwatch(ticketUid, u), onSuccess: refresh });
  return (
    <Card title={tr("Watchers")} action={<span className="text-xs text-slate-400">{tr("told about every change")}</span>}>
      <ul className="flex flex-wrap gap-1.5 py-1">
        {(watchers.data ?? []).map((w) => (
          <li key={w} className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
            {nameOf(w)}
            <button onClick={() => remove.mutate(w)} className="text-slate-400 hover:text-red-600" aria-label={tr("Remove {w}", { w })}>
              ×
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-1 flex gap-2">
        <input value={who} onChange={(e) => setWho(e.target.value)} placeholder={tr("Add someone (e-mail)")} className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs" />
        <button onClick={() => add.mutate(who || undefined)} className="rounded border border-slate-300 px-2 py-1 text-xs">
          {who ? tr("Add") : tr("Watch")}
        </button>
      </div>
      {(add.isError || remove.isError) && <p className="mt-1 text-xs text-red-600">{errorText(add.error ?? remove.error)}</p>}
    </Card>
  );
}

function notificationPath(n: NotificationView): string | null {
  if (n.issue_uid) return `/tickets/${n.issue_uid}`;
  const uid = typeof n.detail?.uid === "string" ? n.detail.uid : null;
  if (n.detail?.subject === "asset" && uid) return `/assets/${uid}`;
  if (n.detail?.subject === "document" && uid) return `/documents/${uid}`;
  if (n.detail?.subject === "ticket" && uid) return `/tickets/${uid}`;
  return typeof n.detail?.path === "string" ? n.detail.path : null;
}

/** Notifications from every workspace the person can open; one from another workspace opens there. */
export function NotificationBell() {
  const queryClient = useQueryClient();
  const currentWorkspaceId = useCurrentWorkspaceId();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // Personal notifications need a signed-in person; an API-token profile has none.
  const items = useQuery({ queryKey: ["notifications"], queryFn: () => workflowApi.notifications(), retry: false,
                           refetchInterval: 60_000 });
  const readAll = useMutation({ mutationFn: workflowApi.readAll,
                                onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications"] }) });
  useEffect(() => {
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  if (items.isError || !items.data) return null;
  const unread = items.data.filter((n) => !n.read).length;
  return (
    <div className="relative" ref={box}>
      <button onClick={() => setOpen(!open)} className="relative rounded-md px-2 py-1 text-slate-500 hover:bg-slate-100" aria-label={tr("Notifications")}>
        🔔
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 rounded-full bg-red-600 px-1 text-[10px] font-medium text-white">{unread}</span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-1 w-96 rounded-lg border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
            <span className="text-sm font-semibold text-slate-900">{tr("Notifications")}</span>
            {unread > 0 && (
              <button onClick={() => readAll.mutate()} className="text-xs text-indigo-700 hover:underline">
                {tr("Mark all read")}
              </button>
            )}
          </div>
          <ul className="max-h-96 divide-y divide-slate-50 overflow-y-auto">
            {items.data.length === 0 && <li className="px-3 py-4 text-sm text-slate-500">{tr("Nothing yet.")}</li>}
            {items.data.map((n) => (
              <li key={n.id} className={`px-3 py-2 text-sm ${n.read ? "text-slate-500" : "text-slate-900"}`}>
                {notificationPath(n) ? (
                  <Link to={notificationPath(n)!}
                        onClick={(e) => {
                          workflowApi.readNotification(n.id);
                          setOpen(false);
                          // From another workspace: open it there.
                          if (openInWorkspace(n.workspace_id, notificationPath(n)!, currentWorkspaceId)) e.preventDefault();
                        }}
                        className="hover:underline">
                    {n.title}
                  </Link>
                ) : (
                  n.title
                )}
                <span className="block text-[11px] text-slate-400">
                  {n.workspace_name && n.workspace_id !== currentWorkspaceId ? `${n.workspace_name} · ` : ""}
                  {new Date(n.created_at).toLocaleString(locale())}
                  {n.actor ? ` · ${n.actor_name ?? n.actor}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
