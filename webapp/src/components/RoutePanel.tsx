import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { indoorApi, waysApi, type RouteAnswer, type RouteStart } from "../api/client";
import { KIND_NAMES, metres, routeQuery } from "../lib/ways";

/** The route asked for, from the page's address: `to`, and `from` (a record) or `at` (plan,x,z in metres). */
export function useRoute() {
  const [params, setParams] = useSearchParams();
  const to = params.get("to"), from = params.get("from"), at = params.get("at")?.split(",") ?? [];
  const stepFree = params.get("steps") === "no";
  const point = at.length === 3 && at[0] && at.slice(1).every((v) => v !== "" && Number.isFinite(Number(v)));
  const start: RouteStart | null = from ? { from } : point ? { plan: at[0], x: Number(at[1]), z: Number(at[2]) } : null;
  const answer = useQuery({ queryKey: ["route", start, to, stepFree], queryFn: () => waysApi.route(start!, to!, stepFree), enabled: !!start && !!to, retry: false });
  const set = (change: Record<string, string | null>) => setParams((was) => {
    const p = new URLSearchParams(was);
    for (const [k, v] of Object.entries(change)) if (v == null) p.delete(k); else p.set(k, v);
    return p;
  }, { replace: true });
  return { to, start, stepFree, answer, set, query: routeQuery(params), leave: () => set({ to: null, from: null, at: null, steps: null }) };
}
export type RouteState = ReturnType<typeof useRoute>;

/** Choosing a record by what is typed. */
function Find({ label, onPick }: { label: string; onPick: (uid: string) => void }) {
  const [text, setText] = useState("");
  const q = useQuery({ queryKey: ["route-find", text.trim()], queryFn: () => indoorApi.searchRecords(text.trim()), enabled: text.trim().length > 1, staleTime: 30_000 });
  return (
    <div>
      <input type="search" value={text} onChange={(e) => setText(e.target.value)} aria-label={label} placeholder={`${label}: key or name`}
             className="w-full rounded border border-slate-300 px-2 py-1 text-xs" />
      {text.trim().length > 1 && q.data && (
        <ul className="mt-1 max-h-40 overflow-y-auto">
          {q.data.slice(0, 8).map((a) => (
            <li key={a.uid}><button type="button" onClick={() => { setText(""); onPick(a.uid); }} className="text-left text-indigo-700 hover:underline">{a.key || a.name}</button>
              <span className="text-slate-500"> {a.name}</span></li>
          ))}
          {q.data.length === 0 && <li className="text-slate-500">Nothing is called this.</li>}
        </ul>
      )}
    </div>
  );
}

/** How to walk somewhere: from where, to where, and what the way goes through. `here`: where the person stands, in 3D. */
export function RoutePanel({ route, planUid, view, here, onWalk }: {
  route: RouteState; planUid: string; view: "" | "/3d"; here?: () => string | null; onWalk?: () => void;
}) {
  const { to, start, stepFree, answer, set } = route;
  const a: RouteAnswer | undefined = answer.data;
  const small = "rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50";
  if (!to) return null;
  return (
    <section aria-label="The way there" className="space-y-2 rounded border border-slate-200 bg-white p-3 text-xs">
      <h2 className="flex font-semibold text-slate-900">The way to {a?.to.key || a?.to.name || "it"}
        <button type="button" onClick={route.leave} className="ml-auto font-normal text-slate-500 hover:underline">Close</button></h2>
      {!start ? (
        <>
          <p className="text-slate-600">Where from?{here ? "" : " Click a record on the plan, or find it."}</p>
          {here && <button type="button" className={small} onClick={() => set({ at: here(), from: null })}>From where the view is</button>}
          <Find label="From" onPick={(uid) => set({ from: uid, at: null })} />
        </>
      ) : (
        <>
          {answer.isLoading && <p className="text-slate-500" role="status">Finding the way…</p>}
          {answer.isError && <p role="alert" className="text-red-700">{(answer.error as Error).message}</p>}
          {a && !a.found && <p role="alert" className="text-amber-800">{a.reason}</p>}
          {a?.found && (
            <>
              <p className="text-sm text-slate-900"><b>{metres(a.m)}</b>, about {a.minutes} min{a.from ? <> from {a.from.key || a.from.name}</> : " from where you were"}</p>
              {a.restricted.length > 0 && (
                <div role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-red-800">
                  <p className="font-medium">It goes through what is not entered freely:</p>
                  <ul>{a.restricted.map((r, k) => <li key={k}>{r.uid ? <Link to={`/assets/${r.uid}`} className="underline">{r.name}</Link> : r.name}{r.why && r.uid ? `: ${r.why}` : ""}</li>)}</ul>
                  <p className="mt-1">ARGUS does not know whether you may enter: ask before you go.</p>
                </div>
              )}
              <ol className="space-y-1">
                {a.legs.map((leg, k) => (
                  <li key={k} className={leg.plan.uid === planUid ? "text-slate-900" : "text-slate-600"}>
                    {leg.plan.uid === planUid ? <b>{leg.plan.name}</b>
                      : <Link to={`/plans/${leg.plan.uid}${view}?${route.query}`} className="text-indigo-700 underline">{leg.plan.name}</Link>}: {metres(leg.m)}
                    {leg.by.some((b) => b.name) && <> by {leg.by.filter((b) => b.name).map((b) => b.name).join(", ")}</>}
                    {leg.then && <span className="block">{leg.then.kind === "door" || leg.then.kind === "exit" ? "Out" : `Then the ${KIND_NAMES[leg.then.kind].toLowerCase()}`} to {leg.then.to_plan}</span>}
                  </li>
                ))}
              </ol>
              {a.unsure.map((u) => <p key={u} className="text-amber-800">{u}</p>)}
              {onWalk && a.legs.some((l) => l.plan.uid === planUid) && <button type="button" onClick={onWalk} className={small}>Walk it</button>}
            </>
          )}
          <label className="flex items-center gap-1 text-slate-700"><input type="checkbox" checked={stepFree} onChange={(e) => set({ steps: e.target.checked ? "no" : null })} />without steps</label>
          <button type="button" onClick={() => set({ from: null, at: null })} className="text-slate-600 underline">From somewhere else</button>
        </>
      )}
    </section>
  );
}
