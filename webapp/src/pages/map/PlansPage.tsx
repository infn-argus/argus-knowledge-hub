import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { indoorApi, type PlanInList } from "../../api/client";
import { ViewSwitch } from "../../components/browse/Browse";
import { tr, trn } from "../../i18n";

/** Every floor plan, by building and floor: to open one, on paper or in 3D, without first finding its building on the
 *  map. */
export function PlansPage() {
  const q = useQuery({ queryKey: ["plans"], queryFn: indoorApi.plans });
  const [find, setFind] = useState("");
  const wanted = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const places = new Map<string, PlanInList[]>();
  for (const p of q.data ?? []) {
    const said = `${p.place.name ?? ""} ${p.place.key ?? ""} ${p.level?.name ?? ""} ${p.name}`.toLowerCase();
    if (wanted.every((w) => said.includes(w))) places.set(p.place.uid, [...(places.get(p.place.uid) ?? []), p]);
  }
  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{tr("Floor plans")}</h1>
          <p className="text-sm text-slate-500">{tr("Each floor's drawing, and the same floor in 3D.")}</p>
        </div>
        <ViewSwitch views={[{ label: tr("Map"), to: "/map", current: false }, { label: tr("Floor plans"), to: "/plans", current: true }]} />
      </div>
      <input type="search" value={find} onChange={(e) => setFind(e.target.value)} aria-label={tr("Find a floor plan")}
             placeholder={tr("A building, a floor…")} className="mt-4 w-full max-w-md rounded-md border border-slate-300 px-3 py-2 text-sm" />
      {q.isLoading && <p className="mt-4 text-sm text-slate-500">{tr("Loading…")}</p>}
      {q.isError && <p className="mt-4 text-sm text-red-700">{tr("The floor plans could not be loaded.")}</p>}
      {q.data?.length === 0 && (
        <p className="mt-4 text-sm text-slate-600">{tr("No floor plan yet. Open a building or a room, and add its drawing under “Where it is”.")}</p>
      )}
      {!!q.data?.length && places.size === 0 && <p className="mt-4 text-sm text-slate-600">{tr("No floor plan matches.")}</p>}
      <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {[...places.values()].map((plans) => (
          <li key={plans[0].place.uid} className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="flex items-baseline justify-between gap-2">
              <Link to={`/assets/${plans[0].place.uid}`} className="min-w-0 truncate font-semibold text-slate-900 hover:underline">{plans[0].place.name}</Link>
              <span className="shrink-0 text-xs text-slate-500">{trn(plans.length, "{n} floor plan", "{n} floor plans")}</span>
            </div>
            <ul className="mt-2 divide-y divide-slate-100">
              {plans.map((p) => (
                <li key={p.uid} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                  <Link to={`/plans/${p.uid}`} className="min-w-0 truncate text-indigo-700 hover:underline">
                    {p.level && p.level.name !== p.name ? `${p.level.name} · ${p.name}` : p.name}
                  </Link>
                  <Link to={`/plans/${p.uid}/3d`} className="shrink-0 rounded border border-slate-300 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50"
                        aria-label={tr("{name} in 3D", { name: p.name })}>{tr("3D")}</Link>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
