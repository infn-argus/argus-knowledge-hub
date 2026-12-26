import { useState } from "react";
import { Link } from "react-router-dom";
import { findSettings, useSettings, type Scope } from "../../layout/settings";
import { tr } from "../../i18n";

const EDGE: Record<Scope, string> = {
  workspace: "border-t-sky-500", site: "border-t-emerald-500", installation: "border-t-amber-500", groups: "border-t-violet-500",
};

/** Every setting on one page, grouped by what one wants to do, with a search that also knows their former names. */
export function SettingsPage() {
  const { groups, workspace, ready } = useSettings();
  const [find, setFind] = useState("");
  const found = findSettings(groups, find);
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-xl font-semibold text-slate-900">{tr("Settings")}</h1>
      {workspace && <p className="text-sm text-slate-600">{tr("Of the workspace {name}, unless a group says otherwise.", { name: workspace.name })}</p>}
      <input type="search" autoFocus value={find} onChange={(e) => setFind(e.target.value)} aria-label={tr("Find a setting")}
             placeholder={tr("Find a setting…")} className="mt-4 w-full max-w-md rounded-md border border-slate-300 px-3 py-2 text-sm" />
      {found.length === 0 && ready && (
        <p className="mt-4 text-sm text-slate-600">{groups.length ? tr("No setting matches.") : tr("Nothing to manage here yet.")}</p>
      )}
      <div className="mt-4 columns-1 gap-4 md:columns-2 xl:columns-3">
        {found.map((g) => (
          <section key={g.key} aria-label={g.title} className={`mb-4 break-inside-avoid rounded-lg border border-t-4 border-slate-200 bg-white p-4 ${EDGE[g.scope]}`}>
            <h2 className="text-sm font-semibold text-slate-900">{g.title}</h2>
            {g.note && <p className="text-xs text-slate-500">{g.note}</p>}
            <ul className="mt-2 space-y-0.5">
              {g.items.map((i) => (
                <li key={i.to}>
                  <Link to={i.to} className="-mx-2 block rounded px-2 py-1.5 hover:bg-slate-50">
                    <span className="block text-sm font-medium text-indigo-700">{i.label}</span>
                    {i.hint && <span className="block text-xs text-slate-600">{i.hint}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
