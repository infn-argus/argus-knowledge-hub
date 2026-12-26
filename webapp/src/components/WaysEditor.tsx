import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError, indoorApi, waysApi, type PlanLayersView, type WayNode } from "../api/client";
import { KIND_NAMES, LEADS, draw, nearestEdge, nearestNode, pieces, removeEdge, removeNode, setEdge, setNode, tidy, type Net } from "../lib/ways";
import { PlanView, type PlanPin, type PlanShape } from "./PlanView";
import { locale, tr } from "../i18n";

const COLOUR: Record<WayNode["kind"], string> = {
  junction: "#94a3b8", door: "#2563eb", stairs: "#7c3aed", lift: "#7c3aed", ramp: "#7c3aed", exit: "#16a34a", assembly: "#16a34a", access: "#ea580c",
};
const why = (e: unknown) => (e instanceof ApiError ? String(e.detail ?? e.message) : (e as Error).message);
type Chosen = { node: string } | { edge: number } | null;

/** The ways to walk on a plan, drawn or corrected by a person. Routes follow only what is saved here. */
export function WaysEditor({ plan, onClose }: { plan: PlanLayersView; onClose: () => void }) {
  const queryClient = useQueryClient();
  const kept = useQuery({ queryKey: ["plan-ways", plan.uid], queryFn: () => waysApi.get(plan.uid), refetchOnWindowFocus: false });
  const [net, setNet] = useState<Net | null>(null);
  const [version, setVersion] = useState(0);
  const [before, setBefore] = useState<Net[]>([]);
  const [tool, setTool] = useState<"choose" | "draw" | "move">("choose");
  const [last, setLast] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Chosen>(null);
  const [proposed, setProposed] = useState<"drawing" | "schematic" | null>(null);          // what is shown was read from the drawing, and not saved yet
  useEffect(() => {
    if (kept.data && !net) { setNet({ nodes: kept.data.nodes, edges: kept.data.edges }); setVersion(kept.data.version); }
  }, [kept.data, net]);
  // What is on the plan now, also for a proposal that arrives before React has given its handler the latest state.
  const shown = useRef(net);
  shown.current = net;
  const change = (to: Net) => { const was = shown.current; if (was) setBefore((b) => [...b.slice(-49), was]); setNet(to); };
  const propose = useMutation({ mutationFn: () => waysApi.proposal(plan.uid), onSuccess: (p) => { change({ nodes: p.nodes, edges: p.edges }); setProposed(p.schematic ? "schematic" : "drawing"); setChosen(null); setLast(null); } });
  const save = useMutation({
    mutationFn: () => waysApi.save(plan.uid, { ...tidy(net!), version }),
    onSuccess: (w) => {
      queryClient.setQueryData(["plan-ways", plan.uid], w);
      void queryClient.invalidateQueries({ queryKey: ["route"] });
      setNet({ nodes: w.nodes, edges: w.edges }); setVersion(w.version); setBefore([]); setProposed(null); setChosen(null); setLast(null);
    },
  });
  // Escape ends the line being drawn.
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setLast(null); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  // Work not saved is not lost to a closed tab.
  const dirty = before.length > 0;
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);
  const [leaving, setLeaving] = useState(false);

  if (kept.isError) return <p className="text-sm text-red-600">{tr("The ways could not be loaded.")}{" "}<button type="button" className="underline" onClick={onClose}>{tr("Back")}</button></p>;
  if (!net || !kept.data) return <p className="text-sm text-slate-500">{tr("Loading the ways…")}</p>;
  const mpp = kept.data.metres_per_px, mayEdit = kept.data.may_edit;
  // What a click is meant for: within 60 cm, or about a finger's width when the whole plan is in view.
  const within = Math.max(0.6 / (mpp ?? 0.1), plan.width_px * 0.008);
  const click = (x: number, y: number) => {
    const p = { x, y };
    if (tool === "draw") {
      const d = draw(net, last, p, within);
      if (d.net !== net) change(d.net);
      setLast(d.id);
      setChosen({ node: d.id });
      return;
    }
    if (tool === "move" && chosen && "node" in chosen) {
      change(setNode(net, chosen.node, { x, y }));
      setTool("choose");
      return;
    }
    const n = nearestNode(net, p, within);
    const e = n ? null : nearestEdge(net, p, within);
    setChosen(n ? { node: n.id } : e ? { edge: e.edge } : null);
  };
  const by = new Map(net.nodes.map((n) => [n.id, n]));
  const parts = pieces(net), main = new Set(parts[0] ?? []);
  const node = chosen && "node" in chosen ? by.get(chosen.node) ?? null : null;
  const edge = chosen && "edge" in chosen ? net.edges[chosen.edge] ?? null : null;
  const shapes: PlanShape[] = net.edges.flatMap((e, k) => {
    const a = by.get(e.a), b = by.get(e.b);
    if (!a || !b) return [];
    const on = !!chosen && "edge" in chosen && chosen.edge === k;
    return [{ id: `w${k}`, points: [[a.x, a.y], [b.x, b.y]] as [number, number][], closed: false, weight: on ? 7 : 4, dashed: e.closed || !main.has(e.a),
              colour: on ? "#f59e0b" : e.closed ? "#94a3b8" : main.has(e.a) ? "#dc2626" : "#c026d3",
              label: e.closed ? tr("Closed") : main.has(e.a) ? tr("Way") : tr("Not joined to the rest") }];
  });
  const pins: PlanPin[] = net.nodes.filter((n) => n.kind !== "junction" || n.id === node?.id || n.id === last)
    .map((n) => ({ id: n.id, x: n.x, y: n.y, colour: n.id === last ? "#f59e0b" : COLOUR[n.kind], highlight: n.id === node?.id, label: n.name || KIND_NAMES[n.kind] }));
  const small = "rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-40";
  const field = "mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs";
  const closing = (v: { closed?: boolean; closed_until?: string | null }, set: (c: { closed?: boolean; closed_until?: string | null }) => void) => (
    <>
      <label className="flex items-center gap-1"><input type="checkbox" checked={!!v.closed} onChange={(e) => set({ closed: e.target.checked, closed_until: null })} />{tr("Closed")}</label>
      {v.closed && <label className="block">{tr("until (left empty: until somebody opens it again)")}
        <input type="date" value={v.closed_until ?? ""} onChange={(e) => set({ closed_until: e.target.value || null })} className={field} /></label>}
    </>
  );
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_18rem]">
      <PlanView planUid={plan.uid} width={plan.width_px} height={plan.height_px} pins={pins} shapes={shapes} northDeg={plan.north_deg}
                onPick={mayEdit ? click : undefined} className={`h-[65vh] min-h-[20rem] ${tool === "choose" ? "" : "[&_.leaflet-container]:!cursor-crosshair"}`} />
      <aside aria-label={tr("Ways to walk")} className="space-y-3 text-xs">
        <section className="space-y-2 rounded border border-slate-200 bg-white p-3">
          <h2 className="flex text-sm font-semibold text-slate-900">{tr("Ways to walk")}
            <button type="button" onClick={() => (dirty ? setLeaving(true) : onClose())} className="ml-auto text-xs font-normal text-slate-500 hover:underline">{tr("Close")}</button></h2>
          {leaving && (
            <p role="alert" className="text-amber-800">{tr("What you changed is not saved.")}{" "}<button type="button" className="underline" onClick={onClose}>{tr("Leave without saving")}</button>{" "}
              <button type="button" className="underline" onClick={() => setLeaving(false)}>{tr("Stay")}</button></p>)}
          {!mpp && <p className="text-amber-800">{tr("Place the plan on the map first: without its size no distance can be given.")}</p>}
          {mpp && !mayEdit && <p className="text-slate-600">{tr("Only those who may change records in this plan's workspace can change them.")}</p>}
          <p className="text-slate-600">{version ? <>{kept.data.confirmed_at ? tr("Confirmed by {confirmed_by}, {value}.", { confirmed_by: kept.data.confirmed_by || "someone", value: new Date(kept.data.confirmed_at).toLocaleDateString(locale()) }) : tr("Confirmed by {confirmed_by}.", { confirmed_by: kept.data.confirmed_by || "someone" })}</>
            : tr("None confirmed yet: no route goes over this plan.")}</p>
          {mayEdit && (
            <>
              {kept.data.can_propose && (
                <button type="button" disabled={propose.isPending} onClick={() => propose.mutate()} className={small}>
                  {propose.isPending ? tr("Reading the drawing…") : net.edges.length ? tr("Start again from the drawing") : tr("Propose them from the drawing")}</button>)}
              {propose.isError && <p role="alert" className="text-amber-800">{why(propose.error)}</p>}
              <div role="group" aria-label={tr("What a click does")} className="flex overflow-hidden rounded border border-slate-300">
                {([["choose", tr("Choose")], ["draw", tr("Draw")]] as const).map(([t, label]) => (
                  <button key={t} type="button" aria-pressed={tool === t} onClick={() => { setTool(t); setLast(null); }}
                          className={`flex-1 px-2 py-1 ${tool === t ? "bg-slate-900 text-white" : "bg-white hover:bg-slate-50"}`}>{label}</button>))}
              </div>
              <p className="text-slate-600">{tool === "draw" ? (last ? tr("Click the next point; Escape ends the line.") : tr("Click where the way starts. A click on a way or a point joins it."))
                : tool === "move" ? tr("Click where it goes.") : tr("Click a way or a point to change it.")}</p>
              {last && tool === "draw" && <button type="button" className={small} onClick={() => setLast(null)}>{tr("End the line")}</button>}
            </>
          )}
          {parts.length > 1 && <p className="text-fuchsia-800">{parts.length > 2 ? tr("{n} parts are not joined to the rest (dashed): no route goes between them on this plan.", { n: parts.length - 1 }) : tr("{n} part is not joined to the rest (dashed): no route goes between them on this plan.", { n: parts.length - 1 })}</p>}
          {proposed && <p className="text-amber-800">{proposed === "schematic" ? tr("This plan is a schematic: its doors are only drawn where a room faces the middle of the building. Move each to where it is, and add the way in. A door that is always locked or a passage that is blocked does not show in a drawing.") : tr("Read from the drawing: check it against the place before saving. A door that is always locked or a passage that is blocked does not show in a drawing.")}</p>}
          {save.isError && <p role="alert" className="text-red-700">{why(save.error)}</p>}
          {mayEdit && (
            <div className="flex gap-2">
              <button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate()} className="rounded bg-slate-900 px-2 py-1 text-white disabled:opacity-40">
                {save.isPending ? tr("Saving…") : tr("Confirm these ways")}</button>
              <button type="button" disabled={!before.length} onClick={() => { setNet(before[before.length - 1]); setBefore(before.slice(0, -1)); setLast(null); setChosen(null); }} className={small}>{tr("Undo")}</button>
            </div>
          )}
        </section>
        {node && (
          <section aria-label={tr("Point chosen")} className="space-y-2 rounded border border-slate-200 bg-white p-3">
            <fieldset disabled={!mayEdit} className="space-y-2">
              <label className="block">{tr("What it is")}
                <select value={node.kind} className={field}
                        onChange={(e) => { const kind = e.target.value as WayNode["kind"]; change(setNode(net, node.id, { kind, ...(LEADS.includes(kind) ? {} : { to: null }) })); }}>
                  {(Object.keys(KIND_NAMES) as WayNode["kind"][]).map((k) => <option key={k} value={k}>{KIND_NAMES[k]}</option>)}
                </select></label>
              <label className="block">{tr("Name, as people say it")}
                <input key={node.id} defaultValue={node.name ?? ""} maxLength={200} onBlur={(e) => { if (e.target.value.trim() !== (node.name ?? "")) change(setNode(net, node.id, { name: e.target.value.trim() || null })); }} className={field} /></label>
              {LEADS.includes(node.kind) && <LeadsTo plan={plan} node={node} onChange={(to) => change(setNode(net, node.id, { to }))} />}
              {node.kind !== "junction" && LEADS.includes(node.kind) && node.to && closing(node, (c) => change(setNode(net, node.id, c)))}
              {mayEdit && <div className="flex gap-2">
                <button type="button" className={small} onClick={() => setTool("move")}>{tr("Move it")}</button>
                <button type="button" className={small} onClick={() => { change(removeNode(net, node.id)); setChosen(null); setLast(null); }}>{tr("Remove it")}</button></div>}
            </fieldset>
          </section>
        )}
        {edge && chosen && "edge" in chosen && (
          <section aria-label={tr("Way chosen")} className="space-y-2 rounded border border-slate-200 bg-white p-3">
            <fieldset disabled={!mayEdit} className="space-y-2">
              {mpp && by.get(edge.a) && by.get(edge.b) && <p className="text-slate-600">{(Math.hypot(by.get(edge.a)!.x - by.get(edge.b)!.x, by.get(edge.a)!.y - by.get(edge.b)!.y) * mpp).toFixed(1)} m</p>}
              <label className="block">{tr("Steps")}
                <select value={edge.step_free == null ? "" : edge.step_free ? "no" : "yes"} className={field}
                        onChange={(e) => change(setEdge(net, chosen.edge, { step_free: e.target.value === "" ? null : e.target.value === "no" }))}>
                  <option value="">{tr("Nobody has said")}</option><option value="no">{tr("Free of steps")}</option><option value="yes">{tr("Has steps")}</option>
                </select></label>
              {closing(edge, (c) => change(setEdge(net, chosen.edge, c)))}
              {mayEdit && <button type="button" className={small} onClick={() => { change(removeEdge(net, chosen.edge)); setChosen(null); }}>{tr("Remove it")}</button>}
            </fieldset>
          </section>
        )}
      </aside>
    </div>
  );
}

/** Which plan a stairway, a lift or an entrance comes out on, and where there. */
function LeadsTo({ plan, node, onChange }: { plan: PlanLayersView; node: WayNode; onChange: (to: WayNode["to"]) => void }) {
  const [other, setOther] = useState(node.to?.plan_uid ?? "");
  useEffect(() => setOther(node.to?.plan_uid ?? ""), [node.id, node.to?.plan_uid]);
  const plans = useQuery({ queryKey: ["plans-on-map"], queryFn: () => indoorApi.mapPlans([-180, -90, 180, 90]), staleTime: 60_000 });
  const there = useQuery({ queryKey: ["plan-ways", other], queryFn: () => waysApi.get(other), enabled: !!other });
  // Stairs and lifts stay in their building; a door may lead to the next one.
  const inside = node.kind !== "door" && node.kind !== "exit";
  const choices = (plans.data ?? []).filter((p) => p.uid !== plan.uid && (!inside || p.place.uid === plan.place.uid));
  const ends = (there.data?.nodes ?? []).filter((n) => LEADS.includes(n.kind) && (!inside || n.kind === node.kind));
  const field = "mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs";
  return (
    <>
      <label className="block">{tr("Leads to")}
        <select value={other} className={field} onChange={(e) => { setOther(e.target.value); if (node.to) onChange(null); }}>
          <option value="">{tr("Nowhere else")}</option>
          {choices.map((p) => <option key={p.uid} value={p.uid}>{p.name}{p.place.uid !== plan.place.uid && p.place.name ? ` (${p.place.name})` : ""}</option>)}
        </select></label>
      {other && there.data && (ends.length ? (
        <label className="block">{tr("at")}
          <select value={node.to?.plan_uid === other ? node.to.node : ""} className={field} onChange={(e) => onChange(e.target.value ? { plan_uid: other, node: e.target.value } : null)}>
            <option value="">{tr("Choose…")}</option>
            {ends.map((n) => <option key={n.id} value={n.id}>{n.name || tr("{value} at {Math}, {Math2}", { value: KIND_NAMES[n.kind], Math: Math.round(n.x), Math2: Math.round(n.y) })}</option>)}
          </select></label>
      ) : <p className="text-amber-800">{tr("That plan has none yet: mark it there first, then come back.")}</p>)}
    </>
  );
}
