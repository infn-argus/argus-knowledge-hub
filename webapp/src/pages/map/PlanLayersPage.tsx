import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { indoorApi, type PlanLayerId, type PlanLayerItem, type PlanLayersView } from "../../api/client";
import { BEAM_KINDS, beamAxis, kindOf, onBeam, symbolOf } from "../../lib/beamSymbols";
import { PlanView, type PlanPin, type PlanShape } from "../../components/PlanView";
import { RoutePanel, useRoute, type RouteState } from "../../components/RoutePanel";
import { WaysEditor } from "../../components/WaysEditor";
import { Tr, builtIn, locale, ticketState, tr, trn, word } from "../../i18n";

/** One colour per layer; the same in the chips and on the plan. */
export const LAYER_COLOUR: Record<PlanLayerId, string> = {
  places: "#0f766e", beamline: "#dc2626", racks: "#4f46e5", fixed: "#ea580c", devices: "#64748b",
  paths: "#0891b2", zones: "#ca8a04", tickets: "#dc2626", activities: "#7c3aed",
};

const STORE = "argus.plan-layers";

function remembered(): Partial<Record<PlanLayerId, boolean>> {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "{}");
  } catch {
    return {};
  }
}

/** Which layers are on: the person's last choice, else the plan's defaults. */
export function initialLayers(v: Pick<PlanLayersView, "layers">, saved = remembered()): Set<PlanLayerId> {
  return new Set(v.layers.filter((l) => saved[l.id] ?? l.on).map((l) => l.id));
}

type Pt = [number, number];

/** The pieces of a line inside a box (Liang–Barsky, segment by segment): a cable coming from another building is
 *  drawn from the wall it comes through, not across the drawing's title or the ground around it. */
export function clipLine(points: Pt[], [bx, by, bw, bh]: [number, number, number, number]): Pt[][] {
  const pieces: Pt[][] = [];
  let cur: Pt[] = [];
  const close = () => { if (cur.length > 1) pieces.push(cur); cur = []; };
  for (let k = 0; k + 1 < points.length; k++) {
    const [x0, y0] = points[k], [x1, y1] = points[k + 1];
    const dx = x1 - x0, dy = y1 - y0;
    let t0 = 0, t1 = 1, inside = true;
    for (const [p, q] of [[-dx, x0 - bx], [dx, bx + bw - x0], [-dy, y0 - by], [dy, by + bh - y0]]) {
      if (p === 0) { if (q < 0) inside = false; continue; }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    }
    if (!inside || t0 > t1) { close(); continue; }
    const r = (n: number) => Math.round(n * 10) / 10;
    const a: Pt = [r(x0 + t0 * dx), r(y0 + t0 * dy)], b: Pt = [r(x0 + t1 * dx), r(y0 + t1 * dy)];
    const last = cur[cur.length - 1];
    if (!last || t0 > 0 || last[0] !== a[0] || last[1] !== a[1]) { close(); cur = [a]; }
    cur.push(b);
    if (t1 < 1) close();
  }
  close();
  return pieces;
}

/** The pins and shapes to draw for the layers that are on. A unit held in a rack shows as its rack. */
export function drawn(v: PlanLayersView, on: Set<PlanLayerId>, focus: Set<string>,
                      open: (i: PlanLayerItem) => void, pickShape: (uid: string) => void) {
  const wanted = new Set([...focus].map((u) => v.held[u] ?? u));
  const mpp = v.metres_per_px ?? 0.1;
  const axis = beamAxis(v.items, mpp);
  const shownItems = v.items.filter((i) => on.has(i.layer) || wanted.has(i.uid));
  const counted = (i: PlanLayerItem) => (on.has("tickets") && i.tickets > 0) || (on.has("activities") && i.activities > 0);
  // A beam element is its symbol on the beam; a point too only when it is looked for or has something to count.
  const pins: PlanPin[] = shownItems
    .filter((i) => !i.element || wanted.has(i.uid) || counted(i))
    .map((i) => ({
      id: i.uid, x: i.x, y: i.y, colour: LAYER_COLOUR[i.layer], square: !!i.rack, highlight: wanted.has(i.uid),
      label: i.rack ? trn(i.rack.holds, "{key} · rack, {n} unit", "{key} · rack, {n} units", { key: i.key || i.name }) : `${i.key || i.name} · ${i.type}`,
      badges: [
        ...(on.has("tickets") ? [{ n: i.tickets, colour: LAYER_COLOUR.tickets, title: tr("open tickets") }] : []),
        ...(on.has("activities") ? [{ n: i.activities, colour: LAYER_COLOUR.activities, title: tr("activities") }] : []),
      ],
      onClick: () => open(i),
    }));
  const box: [number, number, number, number] = v.building ?? [0, 0, v.width_px ?? 0, v.height_px ?? 0];
  const shapes: PlanShape[] = [...v.outlines, ...v.routes]
    .filter((s) => on.has(s.layer))
    .flatMap((s) => (s.layer === "paths" && box[2] > 0 ? clipLine(s.points, box) : [s.points])
      .map((points, k) => ({ id: k ? `${s.uid}#${k}` : s.uid, points, closed: s.layer !== "paths",
                             label: `${s.name} · ${builtIn(s.type)}`, colour: LAYER_COLOUR[s.layer], dashed: s.layer === "zones",
                             ...(s.layer === "paths" && box[2] > 0 ? routeEnds(points, s.name, box) : {}),
                             onClick: () => pickShape(s.uid) })));
  const beam: PlanShape[] = on.has("beamline")
    ? axis.map((points, k) => ({ id: `beam-pipe-${k}`, points, closed: false, label: tr("Beam pipe"), colour: "#475569", weight: 2 })) : [];
  // The wide ones first, so that a corrector or a monitor over a solenoid stays on top and can be clicked.
  const symbols: PlanShape[] = shownItems.filter((i) => i.element)
    .sort((a, b) => (b.element!.length ?? kindOf(b.element!.kind).usual) - (a.element!.length ?? kindOf(a.element!.kind).usual))
    .map((i) => ({ id: i.uid, points: symbolOf(i.element!.kind, i.element!.length, onBeam(i, axis, mpp), mpp),
                   closed: true, solid: true, opacity: i.element!.kind === "solenoid" ? 0.45 : undefined, label: `${i.name || i.key} · ${i.type}`, colour: kindOf(i.element!.kind).colour,
                   onClick: () => open(i) }));
  return { pins, shapes: [...shapes, ...beam, ...symbols], wanted };
}

/** What each symbol on the beam is: the kinds this plan has, in the order of the beam's usual parts. */
export function BeamLegend({ v, on }: { v: PlanLayersView; on: Set<PlanLayerId> }) {
  if (!on.has("beamline")) return null;
  const here = new Set(v.items.filter((i) => i.element).map((i) => (i.element!.kind in BEAM_KINDS ? i.element!.kind : "element")));
  if (here.size === 0) return null;
  return (
    <ul aria-label={tr("Beamline symbols")} className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
      {Object.keys(BEAM_KINDS).filter((k) => here.has(k)).map((k) => (
        <li key={k} className="inline-flex items-center gap-1">
          <svg width="20" height="16" viewBox="-10 -8 20 16" aria-hidden="true">
            <line x1="-10" x2="10" y1="0" y2="0" stroke="#475569" strokeWidth="1" />
            <polygon fill={BEAM_KINDS[k].colour} stroke="#1e293b" strokeWidth="0.7"
                     points={symbolOf(k, k === "cavity" ? 14 : 6, { x: 0, y: 0, rotation: 90 }, 1, k === "screen" ? 6 : 8)
                       .map((p) => p.join(",")).join(" ")} />
          </svg>
          {BEAM_KINDS[k].label}
        </li>
      ))}
    </ul>
  );
}

/** Which wall of the box a point lies on, as the side a label goes to stay inside: a route coming through the right
 *  wall is named to the left of where it enters. */
function wallOf([x, y]: Pt, [bx, by, bw, bh]: [number, number, number, number]): "left" | "right" | "top" | "bottom" | null {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.6;
  if (near(x, bx + bw)) return "left";
  if (near(x, bx)) return "right";
  if (near(y, by)) return "bottom";
  if (near(y, by + bh)) return "top";
  return null;
}

/** A route that comes in from outside is named, and a dot marks where it arrives: without them a line crossing the
 *  plan says neither what it is nor where it goes. The name goes along its longest stretch inside — on a plan drawn
 *  by ARGUS that runs in the free space between rooms, so the name covers no room — over it when the stretch is
 *  level, beside it when it is upright. */
export function routeEnds(points: Pt[], name: string, box: [number, number, number, number]): Pick<PlanShape, "tag" | "end"> {
  const first = points[0], last = points[points.length - 1];
  const inWall = wallOf(first, box), outWall = wallOf(last, box);
  const out: Pick<PlanShape, "tag" | "end"> = {};
  if (inWall || outWall) {
    let best = 0, at: Pt = first, level = true;
    for (let k = 0; k + 1 < points.length; k++) {
      const [x0, y0] = points[k], [x1, y1] = points[k + 1];
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len > best) { best = len; at = [(x0 + x1) / 2, (y0 + y1) / 2]; level = Math.abs(x1 - x0) >= Math.abs(y1 - y0); }
    }
    out.tag = { x: at[0], y: at[1], text: name, direction: level ? "center" : "right" };
  }
  const arrives = inWall ? (outWall ? null : last) : outWall ? first : null;
  if (arrives) out.end = arrives;
  return out;
}

/** A floor plan with what is on it, by layer: the drawing as it was uploaded, and over it the records — rooms,
 *  beamline, racks (one point each: opening one shows its elevation), fixed plant, other devices, cables and
 *  pipes, zones, open tickets and activities. `?focus=uid,uid` marks records looked for. */
export function PlanLayersPage() {
  const { uid = "" } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const focus = useMemo(() => new Set((params.get("focus") ?? "").split(",").filter(Boolean)), [params]);
  const q = useQuery({ queryKey: ["plan-layers", uid], queryFn: () => indoorApi.layers(uid), enabled: !!uid });
  const [on, setOn] = useState<Set<PlanLayerId> | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [waysOpen, setWaysOpen] = useState(false);
  const route = useRoute();

  if (q.isLoading) return <p className="p-6 text-sm text-slate-500">{tr("Loading the plan…")}</p>;
  if (q.isError || !q.data) return <p className="p-6 text-sm text-red-600">{tr("The plan could not be loaded.")}</p>;
  const v = q.data;
  const layers = on ?? initialLayers(v);

  const toggle = (id: PlanLayerId) => {
    const next = new Set(layers);
    if (next.has(id)) next.delete(id); else next.add(id);
    setOn(next);
    try {
      localStorage.setItem(STORE, JSON.stringify({ ...remembered(), [id]: next.has(id) }));
    } catch { /* the choice is only not remembered */ }
  };
  // Asked where a route starts, a click on a record says it.
  const open = (i: PlanLayerItem) => (route.to && !route.start ? route.set({ from: i.uid }) : i.rack ? navigate(`/racks/${i.uid}`) : setPicked(i.uid));
  const pickShape = (id: string) => (route.to && !route.start ? route.set({ from: id }) : setPicked(id));
  const { pins, shapes, wanted } = drawn(v, layers, focus, open, pickShape);
  const mpp = v.metres_per_px ?? 0.1;
  const legs = route.answer.data?.found ? route.answer.data.legs.filter((l) => l.plan.uid === v.uid) : [];
  const way: PlanShape[] = legs.map((l, k) => ({ id: `route-${k}`, points: l.points.map(([x, z]) => [x / mpp, z / mpp]), closed: false, weight: 6,
                                                colour: "#2563eb", label: tr("The way there"), end: [l.points[l.points.length - 1][0] / mpp, l.points[l.points.length - 1][1] / mpp] }));
  const focusPoints = v.items.filter((i) => wanted.has(i.uid)).map((i) => ({ x: i.x, y: i.y }));
  const heldFocus = [...focus].filter((u) => v.held[u]);

  return (
    <div className="flex flex-col gap-3 p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">{v.name}</h1>
          <p className="text-sm text-slate-600">
            <Link to={`/assets/${v.place.uid}`} className="text-indigo-700 hover:underline">{v.place.name}</Link>
            {v.level && <span> · {v.level.name}</span>}
            {v.in_racks > 0 && <span className="text-slate-500">{" · "}{tr("{in_racks} unit(s) in racks, shown as their rack", { in_racks: v.in_racks })}</span>}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <p className="text-xs text-slate-500">{tr("The drawing is the plan as uploaded; the records are drawn over it.")}</p>
          <button type="button" aria-pressed={waysOpen} onClick={() => setWaysOpen(true)} disabled={waysOpen}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-40">{tr("Ways to walk")}</button>
          <Link to={`/plans/${v.uid}/3d${route.query ? `?${route.query}` : ""}`} className="rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50">{tr("3D view")}</Link>
        </div>
      </div>

      <fieldset className="flex flex-wrap gap-2" aria-label={tr("Layers")}>
        <legend className="sr-only">{tr("Layers")}</legend>
        {/* A layer with nothing in it on this plan is not offered: an IT building has no beamline. */}
        {v.layers.filter((l) => l.count > 0).map((l) => (
          <label key={l.id} className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
            layers.has(l.id) ? "border-slate-400 bg-white text-slate-900" : "border-slate-200 bg-slate-50 text-slate-500"}`}>
            <input type="checkbox" className="sr-only" checked={layers.has(l.id)} onChange={() => toggle(l.id)} />
            <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: LAYER_COLOUR[l.id], opacity: layers.has(l.id) ? 1 : 0.35 }} />
            {l.label}
            <span className="text-slate-400">{l.count}</span>
          </label>
        ))}
      </fieldset>

      <BeamLegend v={v} on={layers} />

      {heldFocus.length > 0 && (
        <p className="text-sm text-slate-700">
          {heldFocus.map((u) => {
            const rack = v.items.find((i) => i.uid === v.held[u]);
            return rack && (
              <span key={u} className="mr-3">
                <Tr text="In rack <a/> — open it to see where." tags={{ a: () => <Link to={`/racks/${rack.uid}?unit=${u}`} className="font-medium text-indigo-700 hover:underline">{rack.key || rack.name}</Link> }} />
              </span>
            );
          })}
        </p>
      )}

      {waysOpen ? <WaysEditor plan={v} onClose={() => setWaysOpen(false)} /> : <div className="grid gap-3 lg:grid-cols-[1fr_18rem]">
        <PlanView planUid={v.uid} width={v.width_px} height={v.height_px} pins={pins} shapes={[...shapes, ...way]} northDeg={v.north_deg}
                  focus={focusPoints.length ? focusPoints : undefined} className="h-[65vh] min-h-[20rem]" />
        <aside className="space-y-3 text-sm">
          <RoutePanel route={route} planUid={v.uid} view="" />
          <Picked v={v} uid={picked} onClose={() => setPicked(null)} route={route} />
          {layers.has("tickets") && (
            <section aria-label={tr("Open tickets")}>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr("Open tickets")}</h2>
              {v.tickets.length === 0 ? <p className="text-slate-500">{tr("None on what this plan shows.")}</p> : (
                <ul className="mt-1 space-y-1">
                  {v.tickets.map((t) => (
                    <li key={t.uid}>
                      <Link to={`/tickets/${t.uid}`} className="text-indigo-700 hover:underline">{t.key ?? tr("Ticket")}</Link>{" "}
                      {t.title} <span className="text-xs text-slate-500">({ticketState(t.state ?? "")})</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {layers.has("activities") && (
            <section aria-label={tr("Activities")}>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tr("Activities, next 30 days")}</h2>
              {v.activities.length === 0 ? <p className="text-slate-500">{tr("None planned on what this plan shows.")}</p> : (
                <ul className="mt-1 space-y-1">
                  {v.activities.map((a) => (
                    <li key={a.id}>{a.title} <span className="text-xs text-slate-500">
                      {a.planned_start ? new Date(a.planned_start).toLocaleDateString(locale()) : ""} · {word(a.status ?? "")}</span></li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </aside>
      </div>}
    </div>
  );
}

function Picked({ v, uid, onClose, route }: { v: PlanLayersView; uid: string | null; onClose: () => void; route: RouteState }) {
  if (!uid) return <p className="text-slate-500">{tr("Click a point or an area to see what it is. A rack opens its elevation.")}</p>;
  const item = v.items.find((i) => i.uid === uid);
  const shape = [...v.outlines, ...v.routes].find((s) => s.uid === uid);
  const rec = item ?? shape;
  if (!rec) return null;
  const tickets = v.tickets.filter((t) => t.shown_at === uid);
  return (
    <section aria-label={tr("Selected")} className="rounded border border-slate-200 bg-white p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Link to={`/assets/${rec.uid}`} className="font-medium text-indigo-700 hover:underline">{rec.key || rec.name}</Link>
          <div className="text-xs text-slate-500">{rec.name !== rec.key && rec.key ? `${rec.name} · ` : ""}{builtIn(rec.type)}</div>
        </div>
        <button type="button" onClick={onClose} className="text-xs text-slate-500 hover:underline">{tr("Close")}</button>
      </div>
      <button type="button" onClick={() => route.set({ to: rec.uid, from: null, at: null })} className="mt-2 text-xs text-indigo-700 underline">{tr("How do I get there?")}</button>
      {tickets.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs">
          {tickets.map((t) => <li key={t.uid}><Link to={`/tickets/${t.uid}`} className="text-red-700 hover:underline">{t.key ?? tr("Ticket")}</Link> {t.title}</li>)}
        </ul>
      )}
    </section>
  );
}
