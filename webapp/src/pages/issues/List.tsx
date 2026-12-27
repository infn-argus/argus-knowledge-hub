import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { globalValuesApi, issuesApi, membersApi, portalApi, schemasApi } from "../../api/client";
import type { WorkspaceQueues } from "../../api/portalTypes";
import type { Issue } from "../../api/types";
import { AttributeFilterInput } from "../../components/AttributeFilterInput";
import { activeFilterCount, defaultFilterFor, FilterState, matchesFilters } from "../../components/AttributeFilters";
import {
  BrowsePage, Clip, ColumnSettings, MenuButton, Pager, PriorityBadge, SearchBox, SelectAll, StateBadge, ToolbarSelect,
  ViewSwitch, useBrowseParams, useColumns, usePage, useSelection,
} from "../../components/browse/Browse";
import { countBy, TypeExplorer, typeFamily } from "../../components/browse/TypeExplorer";
import { BulkActionsBar } from "../../components/BulkActionsBar";
import { ListDate, SortHeader, priorityRank, useSort } from "../../components/SortableTable";
import { effectiveAttributes } from "../../lib/schemaAttributes";
import { useRights } from "../../lib/permissions";
import { builtIn, ticketState, tr } from "../../i18n";

const COLUMNS = [
  { id: "title", label: tr("Title"), required: true },
  { id: "state", label: tr("State"), initial: true },
  { id: "priority", label: tr("Priority"), initial: true },
  { id: "assignee", label: tr("Assignee"), initial: true },
  { id: "type", label: tr("Type") },
  { id: "updated", label: tr("Updated"), initial: true },
  { id: "created", label: tr("Created") },
];

/** Filters the board shares with the list (both read the address). */
export function useTicketFilters() {
  const { get, set } = useBrowseParams();
  return {
    q: get("q"),
    type: get("type") || null,
    state: get("state", "open"),
    assignee: get("assignee"),
    service: get("service"),
    team: get("team"),
    set,
  };
}

/** Whether a ticket passes the filters the list and the board share. */
export function ticketMatches(i: Issue, f: { q: string; family: Set<string> | null; state: string; assignee: string;
  service?: string; team?: string }): boolean {
  const n = f.q.trim().toLowerCase();
  if (n && !i.title.toLowerCase().includes(n) && !(i.key ?? "").toLowerCase().includes(n)) return false;
  if (f.family && !(i.schema_uid && f.family.has(i.schema_uid))) return false;
  if (f.state === "open" && i.state === "closed") return false;
  if (f.state === "closed" && i.state !== "closed") return false;
  if (!["open", "closed", "all"].includes(f.state) && i.state !== f.state) return false;
  if (f.assignee === "none" && i.assignee) return false;
  if (f.assignee && f.assignee !== "none" && i.assignee !== f.assignee) return false;
  if (f.service && i.service_uid !== f.service) return false;
  if (f.team === "none" && i.assigned_group_uid) return false;
  if (f.team && f.team !== "none" && i.assigned_group_uid !== f.team) return false;
  return true;
}

export function IssueList() {
  const queryClient = useQueryClient();
  const rights = useRights();
  const f = useTicketFilters();
  const [fieldFilters, setFieldFilters] = useState<FilterState>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const selection = useSelection("tickets");
  const columns = useColumns("tickets", COLUMNS);

  const issues = useQuery({ queryKey: ["issues"], queryFn: () => issuesApi.list() });
  // The service portal's services and team queues in this workspace, when it has any.
  const queues = useQuery({ queryKey: ["support-queues"], queryFn: portalApi.queues, staleTime: 60_000, retry: false });
  const schemas = useQuery({ queryKey: ["schemas"], queryFn: schemasApi.list, staleTime: 60_000 });
  const members = useQuery({ queryKey: ["members"], queryFn: membersApi.directory, staleTime: 60_000 });
  const globals = useQuery({ queryKey: ["global-values"], queryFn: globalValuesApi.list, staleTime: 60_000 });
  const statusOptions = globals.data?.find((g) => g.applies_to === "tickets" && g.key === "status")?.options ?? [];
  const priorityOptions = globals.data?.find((g) => g.applies_to === "tickets" && g.key === "priority")?.options ?? [];
  const label = (options: { id: string; value: string }[], id: string | null) => options.find((o) => o.id === id)?.value;
  const rank = (options: { id: string }[], id: string | null) => {
    if (!id) return null;
    const at = options.findIndex((o) => o.id === id);
    return at === -1 ? options.length : at;
  };
  const people = useMemo(() => new Map((members.data ?? []).map((m) => [m.user_id, m.name || m.email])), [members.data]);

  const ticketSchemas = useMemo(() => (schemas.data ?? []).filter((s) => s.applies_to === "tickets"), [schemas.data]);
  const typeName = useMemo(() => new Map(ticketSchemas.map((s) => [s.uid, s.name])), [ticketSchemas]);
  const family = useMemo(() => typeFamily(ticketSchemas, f.type), [ticketSchemas, f.type]);
  const schema = ticketSchemas.find((s) => s.uid === f.type);
  const attrDefs = effectiveAttributes(schema, schemas.data);

  const counts = useMemo(() => countBy(issues.data, (i) => i.schema_uid), [issues.data]);
  const matched = useMemo(() => (issues.data ?? []).filter((i) =>
    ticketMatches(i, { q: f.q, family, state: f.state, assignee: f.assignee, service: f.service, team: f.team }) &&
    (!schema || Object.keys(fieldFilters).length === 0 || matchesFilters(i.attributes, fieldFilters))),
  [issues.data, f.q, family, f.state, f.assignee, f.service, f.team, schema, fieldFilters]);
  const { sorted, sort, toggle: sortBy } = useSort(
    matched,
    {
      title: (i) => i.title,
      state: (i) => (statusOptions.length ? rank(statusOptions, i.state) : i.state),
      priority: (i) => (priorityOptions.length ? rank(priorityOptions, i.priority) : priorityRank(i.priority)),
      assignee: (i) => (i.assignee ? people.get(i.assignee) ?? i.assignee : null),
      type: (i) => (i.schema_uid ? typeName.get(i.schema_uid) : null),
      created: (i) => i.created_at,
      updated: (i) => i.updated_at,
    },
    { key: "updated", dir: "desc" },
    "tickets",
  );
  const paging = usePage(sorted);

  return (
    <BrowsePage
      title={tr("Tickets")}
      count={issues.data ? matched.length !== issues.data.length ? tr("{n} of {total}", { n: matched.length, total: issues.data.length }) : `${matched.length}` : undefined}
      storageKey="tickets"
      primary={rights.can_create_tickets && (
        <Link to="/tickets/new" className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800">{tr("New ticket")}</Link>
      )}
      actions={<MenuButton label={tr("Tools")} items={[
        { to: "/search/advanced?entity=tickets", label: tr("Advanced query"), hint: tr("Combine conditions on any field") },
        { to: "/tickets/workflows", label: tr("Workflows"), hint: tr("States and transitions of each type") },
        { to: "/activities", label: tr("Activities"), hint: tr("Planned and recurring work") },
      ]} />}
      explorerLabel="Type"
      explorerSummary={schema?.name}
      explorer={<TypeExplorer appliesTo="tickets" counts={counts} total={issues.data?.length ?? 0} selected={f.type}
                              onSelect={(uid) => { f.set({ type: uid }); setFieldFilters({}); }} />}
      toolbar={
        <>
          <SearchBox value={f.q} onChange={(v) => f.set({ q: v })} label={tr("Search tickets")} placeholder={tr("Search by title…")} />
          <ToolbarSelect label={tr("State")} value={f.state} onChange={(v) => f.set({ state: v === "open" ? null : v })}>
            <option value="open">{tr("Open tickets")}</option>
            <option value="closed">{tr("Closed")}</option>
            <option value="all">{tr("Any state")}</option>
            {statusOptions.length > 0 && (
              <optgroup label={tr("Exactly")}>
                {statusOptions.map((o) => <option key={o.id} value={o.id}>{builtIn(o.value)}</option>)}
              </optgroup>
            )}
          </ToolbarSelect>
          <ToolbarSelect label={tr("Assignee")} value={f.assignee} onChange={(v) => f.set({ assignee: v })}>
            <option value="">{tr("Anyone")}</option>
            <option value="none">{tr("Unassigned")}</option>
            {(members.data ?? []).map((m) => <option key={m.user_id} value={m.user_id}>{m.name || m.email}</option>)}
          </ToolbarSelect>
          <QueueFilters f={f} queues={queues.data} />
          <ColumnSettings columns={columns} />
          <ViewSwitch views={[
            { label: tr("List"), to: "/tickets", current: true },
            { label: tr("Board"), to: "/tickets/board", current: false },
          ]} />
        </>
      }
    >
      {schema && attrDefs.length > 0 && (
        <div>
          <button type="button" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)} className="text-sm text-slate-600 hover:text-slate-900">
            <span aria-hidden>{advancedOpen ? "▾" : "▸"}</span>{" "}{tr("Filter by {name} fields", { name: schema.name })}
            {activeFilterCount(fieldFilters) > 0 && (
              <span className="ml-1 rounded-full bg-slate-900 px-1.5 py-0.5 text-xs text-white">{activeFilterCount(fieldFilters)}</span>
            )}
          </button>
          {advancedOpen && (
            <div className="mt-2 grid gap-2 rounded-md border border-slate-200 bg-white p-3 md:grid-cols-2">
              {attrDefs.map((attr) => {
                const key = attr.key ?? attr.name;
                return (
                  <div key={key} className="flex min-w-0 items-center gap-2">
                    <span className="w-32 shrink-0 truncate text-xs font-medium text-slate-600" title={builtIn(attr.name)}>{builtIn(attr.name)}</span>
                    <AttributeFilterInput attribute={attr} value={fieldFilters[key] ?? defaultFilterFor(attr)}
                                          onChange={(v) => setFieldFilters((p) => ({ ...p, [key]: v }))} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <BulkActionsBar
        selected={selection.selected}
        kind="issue_uids"
        label={tr("tickets")}
        canTransfer={rights.can_create_tickets}
        bulkDelete={rights.can_delete_tickets ? issuesApi.bulkDelete : undefined}
        onStarted={() => { queryClient.invalidateQueries({ queryKey: ["issues"] }); selection.clear(); }}
        onClear={selection.clear}
      />

      {issues.isLoading && <p className="text-sm text-slate-500">{tr("Loading…")}</p>}
      {issues.isError && <p className="text-sm text-rose-700">{tr("The tickets could not be loaded.")}</p>}
      {issues.data && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full table-fixed text-sm">
            <caption className="sr-only">{tr("Tickets, sorted by {key}", { key: sort.key })}</caption>
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="w-10 px-3 py-2"><SelectAll rows={paging.rows.map((i) => i.uid)} selection={selection} noun="tickets" /></th>
                <SortHeader label={tr("Title")} column="title" sort={sort} onSort={sortBy} className="px-3 py-2" />
                {columns.show("state") && <SortHeader label={tr("State")} column="state" sort={sort} onSort={sortBy} className="hidden w-32 px-3 py-2 sm:table-cell" />}
                {columns.show("priority") && <SortHeader label={tr("Priority")} column="priority" sort={sort} onSort={sortBy} className="hidden w-24 px-3 py-2 md:table-cell" />}
                {columns.show("assignee") && <SortHeader label={tr("Assignee")} column="assignee" sort={sort} onSort={sortBy} className="hidden w-32 px-3 py-2 lg:table-cell" />}
                {columns.show("type") && <SortHeader label={tr("Type")} column="type" sort={sort} onSort={sortBy} className="hidden w-36 px-3 py-2 lg:table-cell" />}
                {columns.show("updated") && <SortHeader label={tr("Updated")} column="updated" sort={sort} onSort={sortBy} time className="hidden w-24 px-3 py-2 md:table-cell" />}
                {columns.show("created") && <SortHeader label={tr("Created")} column="created" sort={sort} onSort={sortBy} time className="hidden w-28 px-3 py-2 xl:table-cell" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paging.rows.map((i) => {
                const who = i.assignee ? people.get(i.assignee) ?? i.assignee : null;
                const stateValue = label(statusOptions, i.state), stateLabel = stateValue ? builtIn(stateValue) : i.state ? ticketState(i.state) : undefined;
                const prioLabel = label(priorityOptions, i.priority);
                return (
                  <tr key={i.uid} className={selection.selected.has(i.uid) ? "bg-sky-50" : "hover:bg-slate-50"}>
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={selection.selected.has(i.uid)} onChange={() => selection.toggle(i.uid)}
                             aria-label={tr("Select {title}", { title: i.title })} />
                    </td>
                    <td className="px-3 py-2">
                      <Link to={`/tickets/${i.uid}`} className="block truncate font-medium text-slate-900 hover:underline" title={i.title}>{i.key && <span className="mr-1.5 font-mono text-xs font-normal text-slate-500">{i.key}</span>}{i.title}</Link>
                      <span className="mt-0.5 flex flex-wrap items-center gap-2 sm:hidden">
                        <StateBadge state={i.state} label={stateLabel} />
                        <PriorityBadge priority={i.priority} label={prioLabel} />
                      </span>
                    </td>
                    {columns.show("state") && <td className="hidden px-3 py-2 sm:table-cell"><StateBadge state={i.state} label={stateLabel} /></td>}
                    {columns.show("priority") && <td className="hidden px-3 py-2 md:table-cell"><PriorityBadge priority={i.priority} label={prioLabel} /></td>}
                    {columns.show("assignee") && (
                      <td className="hidden px-3 py-2 text-slate-600 lg:table-cell">{who ? <Clip>{who}</Clip> : <span className="text-slate-400">{tr("Unassigned")}</span>}</td>
                    )}
                    {columns.show("type") && <td className="hidden px-3 py-2 text-slate-600 lg:table-cell"><Clip>{(i.schema_uid && typeName.get(i.schema_uid)) || "—"}</Clip></td>}
                    {columns.show("updated") && <td className="hidden whitespace-nowrap px-3 py-2 text-slate-500 md:table-cell"><ListDate value={i.updated_at} /></td>}
                    {columns.show("created") && <td className="hidden whitespace-nowrap px-3 py-2 text-slate-500 xl:table-cell"><ListDate value={i.created_at} /></td>}
                  </tr>
                );
              })}
              {paging.rows.length === 0 && (
                <tr><td colSpan={1 + columns.count} className="px-4 py-8 text-center text-slate-400">{tr("No tickets match.")}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {issues.data && <Pager paging={paging} noun="tickets" />}
    </BrowsePage>
  );
}

/** Service and team filters, shown only where the service portal sends tickets. */
export function QueueFilters({ f, queues }: { f: ReturnType<typeof useTicketFilters>; queues?: WorkspaceQueues }) {
  if (!queues || (queues.services.length === 0 && queues.teams.length === 0)) return null;
  return (
    <>
      <ToolbarSelect label={tr("Service")} value={f.service} onChange={(v) => f.set({ service: v })}>
        <option value="">{tr("Any service")}</option>
        {queues.services.map((s) => <option key={s.uid} value={s.uid}>{s.name}</option>)}
      </ToolbarSelect>
      <ToolbarSelect label={tr("Team")} value={f.team} onChange={(v) => f.set({ team: v })}>
        <option value="">{tr("Any team")}</option>
        <option value="none">{tr("No team")}</option>
        {queues.teams.map((t) => <option key={t.uid} value={t.uid}>{t.name}</option>)}
      </ToolbarSelect>
    </>
  );
}
