import { askTyped, notify } from "../../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, sitesApi, workspacesApi, type PlacementEnding } from "../../api/client";
import type { MyWorkspace, SiteMoveAccess } from "../../api/types";
import { problem } from "../catalogue/catalogueText";
import { locale, tr, trn } from "../../i18n";

/** A workspace's place in a site: a site (whose places its facilities use), the catalogue, or at a site. Leaving
 *  a site first shows the placements on its places that would end. */
function SiteCell({ ws, all }: { ws: MyWorkspace; all: MyWorkspace[] }) {
  const queryClient = useQueryClient();
  const [ending, setEnding] = useState<{ siteId: string | null; list: PlacementEnding[]; access?: SiteMoveAccess } | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["me-workspaces"] });
  const role = useMutation({ mutationFn: (site: boolean) => sitesApi.setRole(ws.id, site), onSuccess: refresh });
  const site = useMutation({
    mutationFn: (v: { siteId: string | null; confirm: boolean }) => sitesApi.setSite(ws.id, v.siteId, v.confirm),
    onSuccess: (r, v) => {
      if (r.preview) setEnding({ siteId: v.siteId, list: r.would_end ?? [], access: r.access });
      else { setEnding(null); refresh(); }
    },
  });
  const error = role.error ?? site.error;
  const sites = all.filter((w) => w.role === "site" && w.id !== ws.id);
  const facilities = all.filter((w) => w.site_id === ws.id).length;
  if (ws.role === "catalogue") return <span className="text-xs text-slate-500">{tr("the catalogue")}</span>;
  return (
    <div className="space-y-1 text-xs">
      {ws.role === "site" ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800">{tr("Site")}</span>
          <span className="text-slate-500">{trn(facilities, "{n} facility", "{n} facilities")}</span>
          <button type="button" disabled={role.isPending || facilities > 0} onClick={() => role.mutate(false)}
                  title={facilities > 0 ? tr("Its facilities must be at another site, or none, first") : undefined}
                  className="text-slate-500 hover:underline disabled:opacity-50">{tr("Stop being a site")}</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={tr("Site of {name}", { name: ws.name })} value={ws.site_id ?? ""} disabled={site.isPending}
                  onChange={(e) => site.mutate({ siteId: e.target.value || null, confirm: false })}
                  className="rounded border border-slate-300 px-1.5 py-0.5">
            <option value="">{tr("At no site")}</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{tr("at {name}", { name: s.name })}</option>)}
          </select>
          {!ws.site_id && (
            <button type="button" disabled={role.isPending} onClick={() => role.mutate(true)}
                    className="text-sky-800 hover:underline">{tr("Make it a site")}</button>
          )}
        </div>
      )}
      {ending && (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-950">
          {ending.list.length > 0 && (
            <p>{trn(ending.list.length, "Leaving its site ends {n} placement of its records on the site's places: {names}. It keeps its position on the map.",
              "Leaving its site ends {n} placements of its records on the site's places: {names}. They keep their position on the map.",
              { names: ending.list.slice(0, 5).map((x) => x.record.name).join(", ") + (ending.list.length > 5 ? "…" : "") })}</p>
          )}
          {ending.access && <MoveAccess access={ending.access} />}
          <button type="button" disabled={!!ending.access?.blocked.length}
                  onClick={() => site.mutate({ siteId: ending.siteId, confirm: true })}
                  className="mt-1 rounded bg-slate-900 px-2 py-0.5 font-medium text-white disabled:opacity-50">
            {ending.siteId ? tr("Move it") : tr("Leave the site")}
          </button>
          <button type="button" onClick={() => setEnding(null)} className="ml-2 text-slate-600">{tr("Cancel")}</button>
        </div>
      )}
      {error && <p className="text-red-600">{problem(error)}</p>}
    </div>
  );
}

export function AdminWorkspaces() {
  const queryClient = useQueryClient();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  const workspaces = useQuery({
    queryKey: ["me-workspaces"],
    queryFn: workspacesApi.listMine,
    retry: false,
  });

  const renameMutation = useMutation({
    mutationFn: (vars: { id: string; name: string }) => workspacesApi.update(vars.id, { name: vars.name }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["me-workspaces"] });
      setEditingId(null);
    },
    onError: () => notify(tr("Rename failed."), "error"),
  });

  const toggleGlobalMutation = useMutation({
    mutationFn: (vars: { id: string; is_global: boolean; name: string }) =>
      workspacesApi.update(vars.id, { is_global: vars.is_global }, vars.is_global ? vars.name : undefined),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["me-workspaces"] }),
    onError: () => notify(tr("Failed to update global flag."), "error"),
  });

  const deleteMutation = useMutation({
    mutationFn: (vars: { id: string; name: string }) => workspacesApi.delete(vars.id, vars.name),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["me-workspaces"] }),
    onError: (e) => notify(e instanceof ApiError && e.detail ? tr("Delete failed: {detail}", { detail: e.detail }) : tr("Delete failed."), "error"),
  });

  if (workspaces.isError) {
    const forbidden = workspaces.error instanceof ApiError && workspaces.error.status === 403;
    return (
      <p className="text-sm text-red-600">
        {forbidden ? tr("Admins only.") : tr("Failed to load workspaces.")}
      </p>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{tr("Workspaces")}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {tr("Every workspace on this instance. Deleting one permanently removes everything in it.")}
          </p>
        </div>
        <Link
          to="/admin/new-workspace"
          className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          {tr("New workspace")}
        </Link>
      </div>

      {workspaces.isLoading && <p className="mt-4 text-sm text-slate-500">{tr("Loading…")}</p>}

      {workspaces.data && (
        <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2">{tr("Id")}</th>
                <th className="px-4 py-2">{tr("Name")}</th>
                <th className="px-4 py-2">{tr("Global")}</th>
                <th className="px-4 py-2">{tr("Site")}</th>
                <th className="px-4 py-2">{tr("Created")}</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {workspaces.data.map((ws) => (
                <tr key={ws.id}>
                  <td className="px-4 py-2 font-mono text-xs text-slate-500">{ws.id}</td>
                  <td className="px-4 py-2 font-medium text-slate-900">
                    {editingId === ws.id ? (
                      <input
                        autoFocus
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && editingName.trim()) {
                            renameMutation.mutate({ id: ws.id, name: editingName.trim() });
                          }
                          if (e.key === "Escape") setEditingId(null);
                        }}
                        className="rounded border border-slate-300 px-2 py-1 text-sm"
                      />
                    ) : (
                      ws.name
                    )}
                  </td>
                  <td className="px-4 py-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                      <input
                        type="checkbox"
                        checked={ws.is_global}
                        disabled={toggleGlobalMutation.isPending}
                        onChange={async (e) => {
                          const next = e.target.checked;
                          if (
                            !next ||
                            await askTyped(
                              tr("Make every type in “{name}” global? This makes every asset type (and its assets) in this workspace visible and referenceable from every other workspace. Turning it off later does not take back what was shared.", { name: ws.name }),
                              ws.name,
                            )
                          ) {
                            toggleGlobalMutation.mutate({ id: ws.id, is_global: next, name: ws.name });
                          }
                        }}
                      />
                      {tr("Global")}
                    </label>
                  </td>
                  <td className="px-4 py-2"><SiteCell ws={ws} all={workspaces.data} /></td>
                  <td className="px-4 py-2 text-slate-500">
                    {new Date(ws.created_at).toLocaleDateString(locale())}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {editingId === ws.id ? (
                      <>
                        <button
                          onClick={() =>
                            editingName.trim() &&
                            renameMutation.mutate({ id: ws.id, name: editingName.trim() })
                          }
                          disabled={renameMutation.isPending}
                          className="mr-3 text-slate-700 hover:underline"
                        >
                          {tr("Save")}
                        </button>
                        <button
                          onClick={() => setEditingId(null)}
                          className="mr-3 text-slate-500 hover:underline"
                        >
                          {tr("Cancel")}
                        </button>
                      </>
                    ) : (
                      <>
                        <Link
                          to={`/workspaces/${ws.id}/access`}
                          className="mr-3 text-slate-500 hover:text-slate-900"
                        >
                          {tr("Access")}
                        </Link>
                        <Link
                          to={`/workspaces/${ws.id}/integrity`}
                          className="mr-3 text-slate-500 hover:text-slate-900"
                        >
                          {tr("Integrity")}
                        </Link>
                        <Link
                          to={`/workspaces/${ws.id}/keys`}
                          className="mr-3 text-slate-500 hover:text-slate-900"
                        >
                          {tr("Numbering")}
                        </Link>
                        <Link
                          to={`/workspaces/${ws.id}/transfer`}
                          className="mr-3 text-slate-500 hover:text-slate-900"
                        >
                          {tr("Move to another workspace")}
                        </Link>
                        <button
                          onClick={() => {
                            setEditingId(ws.id);
                            setEditingName(ws.name);
                          }}
                          className="mr-3 text-slate-500 hover:text-slate-900"
                        >
                          {tr("Rename")}
                        </button>
                        <button
                          onClick={async () => {
                            if (
                              await askTyped(
                                tr("Delete workspace “{name}”? This permanently deletes every type, asset, ticket, label, shared list and import in it. This cannot be undone.", { name: ws.name }),
                                ws.name,
                              )
                            ) {
                              deleteMutation.mutate({ id: ws.id, name: ws.name });
                            }
                          }}
                          className="text-red-500 hover:text-red-700"
                        >
                          {tr("Delete")}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {workspaces.data.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                    {tr("No workspaces yet.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}


/** Who gains and who loses access when a facility changes site, and what must be settled first (issue #26). */
function MoveAccess({ access }: { access: SiteMoveAccess }) {
  const line = (g: SiteMoveAccess["loses"][number]) =>
    `${g.group_name} (${g.role_name}): ${g.people.length} ${g.people.length === 1 ? "person" : "people"}`;
  return (
    <div className="mt-1 space-y-1">
      {access.loses.length > 0 && <p>{tr("It stops inheriting from {from_site}: {value}.", { from_site: access.from_site, value: access.loses.map(line).join("; ") })}</p>}
      {access.gains.length > 0 && <p>{tr("It starts inheriting from {to_site}: {value}.", { to_site: access.to_site, value: access.gains.map(line).join("; ") })}</p>}
      {access.blocked.length > 0 && (
        <p className="font-medium text-red-700">{tr("Settle first: it gives roles to groups of {home_site_id} ({value}). Remove those grants on its Access page.", { home_site_id: access.blocked[0].home_site_id, value: [...new Set(access.blocked.map((b) => b.group_name))].join(", ") })}</p>
      )}
    </div>
  );
}
