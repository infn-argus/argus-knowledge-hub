import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { workspacesApi } from "../api/client";
import { useCurrentWorkspaceId } from "../api/useCurrentWorkspaceId";
import { QuotaBanner } from "../pages/workspace/Quotas";
import { Tr, tr } from "../i18n";
import { useSettings, type Scope, type Setting } from "./settings";

const COLOUR: Record<Scope, string> = {
  workspace: "text-sky-700", site: "text-emerald-700", installation: "text-amber-700", groups: "text-violet-700",
};

/** The frame of the settings' pages: beside each, every other one, as on the Settings page (layout/settings.tsx). Above
 *  it, who the page's changes apply to: this workspace, a site, or everyone. */
export function AdminShell() {
  const { groups } = useSettings();
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me });
  const currentWorkspaceId = useCurrentWorkspaceId();
  const mine = useQuery({ queryKey: ["my-workspaces"], queryFn: workspacesApi.listMine });
  const location = useLocation();
  const workspaceName = (id: string | null) => mine.data?.find((w) => w.id === id)?.name ?? id;
  const openSite = location.pathname.match(/^\/sites\/([^/]+)/)?.[1] ?? null;
  const siteName = (id: string) => me.data?.administered_sites?.find((s) => s.id === id)?.name ?? workspaceName(id) ?? id;

  const pageWorkspace = location.pathname.match(/^\/workspaces\/([^/]+)/)?.[1]
    ?? (location.pathname.startsWith("/admin/migration") ? currentWorkspaceId : null);

  const link = (item: Setting) => (
    <NavLink
      key={item.to}
      to={item.to}
      className={({ isActive }) =>
        `block rounded px-3 py-1.5 text-sm font-medium ${
          isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
        }`
      }
    >
      {item.label}
    </NavLink>
  );

  return (
    <div className="flex h-screen flex-col bg-slate-50 lg:flex-row">
      {/* On a phone the list is a page of its own: only the way back to it is kept above. */}
      <div className="flex items-center gap-4 border-b border-slate-200 bg-white px-4 py-3 text-sm lg:hidden">
        <Link to="/settings" className="font-medium text-indigo-700"><span aria-hidden>← </span>{tr("All settings")}</Link>
        <Link to="/" className="ml-auto text-slate-600">ARGUS</Link>
      </div>
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="border-b border-slate-200 px-4 py-4">
          <Link to="/" className="text-xs text-slate-600 hover:text-slate-900">
            <span aria-hidden>← </span>{tr("Back to ARGUS Knowledge Hub")}
          </Link>
          <Link to="/settings" className="mt-1 block text-sm font-semibold text-slate-900 hover:underline">{tr("All settings")}</Link>
        </div>
        <nav aria-label={tr("Settings")} className="space-y-4 overflow-y-auto p-2">
          {groups.map((g) => (
            <div key={g.key} className="space-y-0.5" aria-label={g.title} role="group">
              <p className={`px-3 pt-1 text-xs font-semibold uppercase tracking-wide ${COLOUR[g.scope]}`}>{g.title}</p>
              {g.note && <p className="truncate px-3 pb-1 text-xs text-slate-500">{g.note}</p>}
              {g.items.map(link)}
            </div>
          ))}
          {groups.length === 0 && <p className="px-3 py-2 text-sm text-slate-500">{tr("Nothing to manage here yet.")}</p>}
        </nav>
      </aside>
      <main className="flex-1 overflow-auto p-4 sm:p-6">
        {pageWorkspace ? (
          <p className="mb-4 rounded border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs text-sky-900">
            <Tr text="Workspace <b>{name}</b> <code>{id}</code> — what you change here applies to this workspace only."
                values={{ name: workspaceName(pageWorkspace), id: pageWorkspace }}
                tags={{ b: (c) => <span className="font-semibold">{c}</span>, code: (c) => <code className="rounded bg-sky-100 px-1">{c}</code> }} />
          </p>
        ) : openSite ? (
          <p className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-900">
            <Tr text="Site <b>{name}</b> <code>{id}</code> — what you change here applies to every facility at this site."
                values={{ name: siteName(openSite), id: openSite }}
                tags={{ b: (c) => <span className="font-semibold">{c}</span>, code: (c) => <code className="rounded bg-emerald-100 px-1">{c}</code> }} />
          </p>
        ) : location.pathname === "/admin/my-groups" ? (
          <p className="mb-4 rounded border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs text-violet-900">
            {tr("Group membership changes apply wherever the group has a role.")}
          </p>
        ) : location.pathname.startsWith("/admin/") && location.pathname !== "/admin/service-authorizations" ? (
          <p className="mb-4 rounded border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
            {tr("Whole installation — what you change here applies to every workspace.")}
          </p>
        ) : null}
        {pageWorkspace && <div className="mb-4"><QuotaBanner workspaceId={pageWorkspace} /></div>}
        <Outlet />
      </main>
    </div>
  );
}
