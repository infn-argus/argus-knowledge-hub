import { ask } from "../lib/dialogs";
import "leaflet/dist/leaflet.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CircleMarker, MapContainer, Polygon, TileLayer, Tooltip, useMapEvents } from "react-leaflet";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, MAP_TILES, indoorApi, placesApi, racksApi, type ControlPoint, type FloorPlanView, type IndoorView, type PlanSpot, type PlaceLevel, type PlanLayersView, sitesApi, type PlacementEnding, type PlanOffer } from "../api/client";
import type { Asset } from "../api/types";
import { AffineImage } from "../lib/affineOverlay";
import { FitTo, pointsOf, type LatLng } from "../lib/geo";
import { PlanView, usePlanImage, type PlanPin, type PlanShape } from "./PlanView";
import { GroupedRecords } from "./GroupedRecords";
import { LAYER_COLOUR, drawn, initialLayers } from "../pages/map/PlanLayersPage";
import { FullPage, FullPageActions, useFullPage } from "./FullPage";
import { PlanDrawer } from "./PlanDrawer";
import { useMapHome } from "../lib/mapHome";
import { unitsOf } from "./RackCard";
import { builtIn, tr, Tr, trn, word } from "../i18n";

/** A plan or map's height: modest on the page, the screen's in a full-page window. */
function useTall(inline: string): string {
  return useFullPage() ? "h-[calc(100vh-11rem)] min-h-[20rem]" : inline;
}

function problem(e: unknown): string {
  if (e instanceof ApiError) {
    const d = (e.body as { detail?: unknown })?.detail;
    if (d && typeof d === "object" && "error" in d) return String((d as { error: string }).error);
    if (typeof d === "string") return d;
  }
  return e instanceof Error ? e.message : tr("It could not be saved.");
}

const levelName = (l: PlaceLevel | null | undefined) => (l ? l.name : "");

/** The indoor part of "Where it is" (WhereCard): where a record is inside — its place (a room, a hall), its floor, its point on a plan —
 *  and the places that place is in; for a place, its floors, its floor plans (placed on the map by control
 *  points) and what is placed in it. Not placed, it says what its "Located in" or its rack says. */
export function IndoorCard({ uid, editable }: { uid: string; editable: boolean }) {
  const queryClient = useQueryClient();
  const loc = useQuery({ queryKey: ["asset-location", uid], queryFn: () => placesApi.location(uid), retry: false });
  const view = useQuery({ queryKey: ["asset-indoors", uid], queryFn: () => indoorApi.indoors(uid), retry: false });
  const floors = useQuery({ queryKey: ["asset-levels", uid], queryFn: () => indoorApi.levels(uid), retry: false });
  const mounted = useQuery({ queryKey: ["rack-of", uid], queryFn: () => racksApi.of(uid), retry: false });
  const [editing, setEditing] = useState(false);
  // Put on the plan of the place it is said to be in (the offer below, or the question asked once it is created).
  const [offered, setOffered] = useState<PlanOffer | null>(null);
  // ?plan=1 (from "Show on the floor plan" in an Ask answer) opens the plan straight away.
  const [params, setParams] = useSearchParams();
  const [seeing, setSeeing] = useState(params.get("plan") === "1");
  const offer = editable ? view.data?.plan_offer ?? null : null;
  // Just created (?onplan=ask) in a place that has a floor plan: ask once whether to put it on it now.
  useEffect(() => {
    if (params.get("onplan") !== "ask" || !view.data) return;
    const next = new URLSearchParams(params);
    next.delete("onplan");
    setParams(next, { replace: true });
    if (!offer) return;
    void ask(offer.plans.length === 1
      ? tr("{place} has a floor plan. Put it on the floor plan {plan} now?", { place: offer.place.name, plan: offer.plans[0].name })
      : tr("{place} has floor plans. Put it on one of its {n} floor plans now?", { place: offer.place.name, n: offer.plans.length }))
      .then((yes) => { if (yes) { setOffered(offer); setEditing(true); } });
  }, [params, view.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => {
    // Where a record is, is also its "Located in", a relation and one of its connections.
    for (const k of [["asset-indoors"], ["asset-levels"], ["asset-location"], ["asset-location-context"], ["asset-history"],
      ["relations"], ["hub-asset"], ["assets", uid]]) queryClient.invalidateQueries({ queryKey: k });
  };
  const remove = useMutation({ mutationFn: () => indoorApi.removeIndoors(uid), onSuccess: refresh });
  if (!view.data || loc.data?.hidden) return null;
  const v = view.data;
  const p = v.placement;
  const spot = v.spot ?? null;
  const rack = mounted.data ?? null;
  const said = v.said_in && v.said_in.uid !== rack?.rack.uid ? v.said_in : null;
  const known = !!(p || said || rack);
  const isPlace = loc.data?.map_layer === "places" || (floors.data?.levels.length ?? 0) > 0 ||
    (floors.data?.plans.length ?? 0) > 0 || v.contents.length > 0;

  return (
    <div className="space-y-4">
      <div>
        {p ? (
          <div className="text-sm">
            <p>
              {p.place ? <Tr text="In <a>{name}</a>" values={{ name: p.place.name }}
                tags={{ a: (c) => <Link to={`/assets/${p.place!.uid}`} className="text-indigo-700 hover:underline">{c}</Link> }} /> : tr("Placed")}
              {p.level && <>, {p.level.name}</>}
              {p.plan && <Tr text=" — on the plan <b>{name}</b>" values={{ name: p.plan.name }} tags={{ b: (c) => <span className="font-medium">{c}</span> }} />}
            </p>
            {v.in.length > 1 && (
              <p className="text-xs text-slate-500">
                {tr("which is in")} {v.in.slice(1).map((c, i) => (
                  <span key={c.uid}>{i > 0 && " → "}<Link to={`/assets/${c.uid}`} className="hover:underline">{c.name}</Link></span>
                ))}
              </p>
            )}
          </div>
        ) : said ? (
          <p className="text-sm">
            <Tr text="In <a>{name}</a>" values={{ name: said.name }}
                tags={{ a: (c) => <Link to={`/assets/${said.uid}`} className="text-indigo-700 hover:underline">{c}</Link> }} />
          </p>
        ) : spot?.via && !rack ? (
          <p className="text-sm text-slate-500">
            <Tr text="Not placed itself, but it is in <a>{name}</a>." values={{ name: spot.path[0].name }}
                tags={{ a: (c) => <Link to={`/assets/${spot.path[0].uid}`} className="text-indigo-700 hover:underline">{c}</Link> }} />
          </p>
        ) : null}
        {rack && (
          <p className="text-sm">
            <Tr text="In the rack <a>{name}</a>" values={{ name: rack.rack.name }}
                tags={{ a: (c) => <Link to={`/racks/${rack.rack.uid}`} className="text-indigo-700 hover:underline">{c}</Link> }} />
            {" · "}{unitsOf(rack)} · {word(rack.face)}
          </p>
        )}
        {spot && (
          <div id="on-the-plan" className="mt-2 max-w-xl text-sm">
            {/* With the offer below, which says it too, not twice. */}
            {spot.via && !offer && (
              <p className="mb-1 text-xs text-slate-600">
                <Tr text="No point of its own on a plan: shown where <a>{name}</a> ({type}) is, on the plan <b>{plan}</b>."
                    values={{ name: spot.via.name || spot.via.key, type: spot.via.type.toLowerCase(),
                              plan: spot.plan.name + (spot.level ? ` (${spot.level.name})` : "") }}
                    tags={{ a: (c) => <Link to={`/assets/${spot.via!.uid}`} className="text-indigo-700 hover:underline">{c}</Link>,
                            b: (c) => <span className="font-medium">{c}</span> }} />
              </p>
            )}
            <FullPage open={seeing} title={(spot.via ? `${spot.via.name || spot.via.key} — ` : "") + tr("on the plan {name}", { name: spot.plan.name })}
                      onClose={() => setSeeing(false)}>
              <HerePlan plan={spot.plan} x={spot.x} y={spot.y} uid={uid}
                        label={spot.via ? tr("here, in {name}", { name: spot.via.name || spot.via.key }) : tr("here")}
                        inside={spot.via ? [] : v.contents.filter((c) => c.plan_uid === spot.plan.uid).map((c) => c.uid)} />
            </FullPage>
            {!seeing && (
              <button type="button" onClick={() => setSeeing(true)}
                      className="mt-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700 hover:bg-indigo-100">
                {tr("Show on the floor plan")}
              </button>
            )}
            {!seeing && (
              <Link to={`/plans/${spot.plan.uid}/3d?focus=${encodeURIComponent(uid)}${spot.via ? `&in=${encodeURIComponent(spot.via.uid)}` : ""}`}
                    className="ml-2 mt-1 inline-block rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700 hover:bg-indigo-100">
                {tr("See it in 3D")}
              </Link>
            )}
          </div>
        )}
        {offer && !editing && (
          <div className="mt-2 rounded border border-indigo-200 bg-indigo-50 p-2 text-xs text-indigo-950" data-plan-offer="">
            <Tr text={offer.plans.length === 1
              ? "It is in <b>{name}</b>, which has a floor plan, but it is not on it yet."
              : "It is in <b>{name}</b>, which has {n} floor plans, but it is on none of them yet."}
                values={{ name: offer.place.name, n: offer.plans.length }} tags={{ b: (c) => <b>{c}</b> }} />{" "}
            <button type="button" onClick={() => { setOffered(offer); setEditing(true); }}
                    className="ml-1 rounded bg-indigo-700 px-2 py-0.5 font-medium text-white hover:bg-indigo-800">{tr("Put it on the plan")}</button>
          </div>
        )}
        {editable && !editing && (
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => setEditing(true)} className="rounded border border-slate-300 px-3 py-1 text-xs hover:bg-slate-50">
              {known ? tr("Move it") : tr("Say where it is")}
            </button>
            {p && <button type="button" onClick={async () => await ask(tr("Take it out of its place?"), { danger: true }) && remove.mutate()}
                          className="text-xs text-red-600 underline">{tr("remove")}</button>}
          </div>
        )}
        {editing && (
          <FullPage open title={known ? tr("Move it") : tr("Say where it is")} onClose={() => setEditing(false)}>
            <PlacementEditor uid={uid} current={v} start={offered}
                             onDone={() => { setEditing(false); setOffered(null); refresh(); }}
                             onCancel={() => { setEditing(false); setOffered(null); }} />
          </FullPage>
        )}
      </div>

      {isPlace && floors.data && (
        <FloorsAndPlans placeUid={uid} levels={floors.data.levels} plans={floors.data.plans} contents={v.contents}
                        editable={editable} onChanged={refresh} within={spot} />
      )}
      {isPlace && editable && <SiteSharing uid={uid} />}
    </div>
  );
}

/** A site's place (docs/sites.md): shared with the facilities at the site — they see it, its floors and plans,
 *  and place their own equipment in it — or withheld, with every place inside it. Withholding is previewed: the
 *  facilities' placements there end (their records keep the position the plan gave them). */
export function SiteSharing({ uid }: { uid: string }) {
  const queryClient = useQueryClient();
  const sharing = useQuery({ queryKey: ["site-sharing", uid], queryFn: () => sitesApi.sharing(uid), retry: false });
  const [preview, setPreview] = useState<{ withhold: number; ending: PlacementEnding[] } | null>(null);
  const set = useMutation({
    mutationFn: (v: { shared: boolean; confirm: boolean }) => sitesApi.setSharing(uid, v.shared, v.confirm),
    onSuccess: (r) => {
      if (r.preview) { setPreview({ withhold: r.would_withhold ?? 0, ending: r.would_end ?? [] }); return; }
      setPreview(null);
      for (const k of ["site-sharing", "asset-indoors", "asset-levels"]) queryClient.invalidateQueries({ queryKey: [k] });
    },
  });
  const s = sharing.data;
  if (!s) return null;                                   // not a site's place
  const byWorkspace = (preview?.ending ?? []).reduce<Record<string, string[]>>((m, x) => {
    (m[x.workspace_id] ??= []).push(x.record.name);
    return m;
  }, {});
  return (
    <div aria-label={tr("Shared with the facilities")} role="group" className="border-t border-slate-100 pt-3 text-sm">
      <p className="text-xs font-semibold uppercase text-slate-500">{tr("Shared with the facilities")}</p>
      {s.facilities.length === 0 ? (
        <p className="text-xs text-slate-500">{tr("No facility is at this site yet.")}</p>
      ) : s.withheld_by ? (
        <p className="text-xs text-slate-600"><Tr text="Not shared: it is inside <a>{name}</a>, which is withheld." values={{ name: s.withheld_by.name }}
           tags={{ a: (c) => <Link to={`/assets/${s.withheld_by!.uid}`} className="text-indigo-700 hover:underline">{c}</Link> }} /></p>
      ) : s.shared ? (
        <p className="text-xs text-slate-600">
          {s.inside > 0
            ? trn(s.inside, "{who} see it and the {n} place inside it, its floors and plans, and place their own equipment in it.",
                  "{who} see it and the {n} places inside it, its floors and plans, and place their own equipment in it.", { who: s.facilities.join(", ") })
            : tr("{who} see it, its floors and plans, and place their own equipment in it.", { who: s.facilities.join(", ") })}{" "}
          <button type="button" disabled={set.isPending} onClick={() => set.mutate({ shared: false, confirm: false })}
                  className="text-red-700 underline">{tr("Stop sharing it")}</button>
        </p>
      ) : (
        <p className="text-xs text-slate-600">
          {s.inside > 0
            ? trn(s.inside, "Withheld from {who}, with the {n} place inside it.", "Withheld from {who}, with the {n} places inside it.", { who: s.facilities.join(", ") })
            : tr("Withheld from {who}.", { who: s.facilities.join(", ") })}{" "}
          <button type="button" disabled={set.isPending} onClick={() => set.mutate({ shared: true, confirm: false })}
                  className="text-indigo-700 underline">{tr("Share it again")}</button>
        </p>
      )}
      {preview && (
        <div role="alert" className="mt-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
          <p>{trn(preview.withhold, "Stops sharing {n} place (this one and those inside it), their floors and plans.",
            "Stops sharing {n} places (this one and those inside it), their floors and plans.")}</p>
          {preview.ending.length === 0 ? <p>{tr("No facility has equipment placed there.")}</p> : (
            <>
              <p className="mt-1">{tr("These placements end — the records keep the position their plan gave them:")}</p>
              <ul className="ml-4 list-disc">
                {Object.entries(byWorkspace).map(([w, names]) => (
                  <li key={w}><b>{w}</b>: {names.slice(0, 8).join(", ")}{names.length > 8 ? tr(" and {n} more", { n: names.length - 8 }) : ""}</li>
                ))}
              </ul>
            </>
          )}
          <button type="button" onClick={() => set.mutate({ shared: false, confirm: true })}
                  className="mt-1 rounded bg-slate-900 px-2 py-0.5 font-medium text-white">{tr("Stop sharing")}</button>
          <button type="button" onClick={() => setPreview(null)} className="ml-2 text-slate-600">{tr("Cancel")}</button>
        </div>
      )}
      {set.isError && <p className="text-xs text-red-600">{problem(set.error)}</p>}
    </div>
  );
}

/** The record's point on a plan; for a place, also what is placed in it on the same plan — a rack opens its
 *  elevation, anything else its record. */
function HerePlan({ plan, x, y, uid, label = "here", inside = [] }: {
  plan: { uid: string; width_px: number; height_px: number; north_deg?: number | null };
  x: number; y: number; uid: string; label?: string; inside?: string[] }) {
  const navigate = useNavigate();
  const tall = useTall("h-56");
  const layers = useQuery({ queryKey: ["plan-layers", plan.uid], queryFn: () => indoorApi.layers(plan.uid),
                            enabled: inside.length > 0 });
  const wanted = new Set(inside);
  const items = (layers.data?.items ?? []).filter((i) => wanted.has(i.uid));
  const pins: PlanPin[] = [
    ...items.map((i) => ({ id: i.uid, x: i.x, y: i.y, label: i.key ? `${i.key} · ${i.name}` : i.name,
                           colour: LAYER_COLOUR[i.layer], square: !!i.rack,
                           onClick: () => navigate(i.rack ? `/racks/${i.uid}` : `/assets/${i.uid}`) })),
  ];
  // A place drawn with what is in it: its own point would sit on top of them (and take their clicks).
  if (items.length === 0) pins.push({ id: uid, x, y, label, colour: "#dc2626", highlight: true });
  return <PlanView planUid={plan.uid} width={plan.width_px} height={plan.height_px} className={tall}
                   northDeg={plan.north_deg} pins={pins}
                   focus={items.length > 0 ? [{ x, y }, ...items.map((i) => ({ x: i.x, y: i.y }))] : [{ x, y }]} />;
}

/** Choose the place (a room, a hall) by searching, optionally a plan of it (or of a place it is in) and the
 *  point on it. */
function PlacementEditor({ uid, current, start = null, onDone, onCancel }: {
  uid: string; current: IndoorView;
  /** Start in the place it is said to be in, on that place's first floor plan (the plan offer). */
  start?: PlanOffer | null;
  onDone: () => void; onCancel: () => void;
}) {
  const [q, setQ] = useState("");
  const [place, setPlace] = useState<{ uid: string; name: string } | null>(
    current.placement?.place ?? (start ? { uid: start.place.uid, name: start.place.name }
      : current.said_in ? { uid: current.said_in.uid, name: current.said_in.name } : null));
  const [planUid, setPlanUid] = useState<string | null>(current.placement?.plan?.uid ?? start?.plans[0]?.uid ?? null);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(
    current.placement?.x != null ? { x: current.placement.x, y: current.placement.y ?? 0 } : null);
  const [facing, setFacing] = useState<number>(current.placement?.rotation ?? 0);
  const found = useQuery({ queryKey: ["place-search", q], queryFn: () => indoorApi.searchRecords(q), enabled: q.trim().length >= 2 });
  const placeIndoors = useQuery({ queryKey: ["asset-indoors", place?.uid], queryFn: () => indoorApi.indoors(place!.uid), enabled: !!place });
  // The plans of the place, and of the places it is in (a room's floor plan is usually the building's).
  const owners = place ? [place.uid, ...(placeIndoors.data?.in.map((c) => c.uid) ?? [])] : [];
  const indoors = useQuery({
    queryKey: ["plans-of", owners.join(",")],
    queryFn: async () => {
      const all = await Promise.all(owners.map((o) => indoorApi.levels(o)
        .catch(() => ({ plans: [] as FloorPlanView[], levels: [] as PlaceLevel[] }))));
      return { plans: all.flatMap((r) => r.plans), levels: all.flatMap((r) => r.levels ?? []) };
    },
    enabled: owners.length > 0,
  });
  const plans = { data: indoors.data?.plans };
  const plan = plans.data?.find((x) => x.uid === planUid) ?? null;
  // The floor: the plan's own, else chosen here (a plan of the whole building holds every floor's rooms).
  const [levelUid, setLevelUid] = useState<string | null>(current.placement?.level?.uid ?? null);
  const floors = indoors.data?.levels ?? [];
  const tall = useTall("h-72");
  const save = useMutation({
    mutationFn: () => indoorApi.setIndoors(uid, { place_uid: place?.uid ?? null, plan_uid: planUid,
                                                   level_uid: plan?.level?.uid ?? levelUid,
                                                   x: planUid && point ? point.x : null, y: planUid && point ? point.y : null,
                                                   rotation: planUid && point ? facing : null }),
    onSuccess: onDone,
  });
  return (
    <div className="mt-2 space-y-2 rounded border border-slate-200 p-3 text-sm">
      <div>
        <p className="text-xs font-semibold uppercase text-slate-500">{tr("The place it is in")}</p>
        {place ? (
          <p>{place.name} <button type="button" onClick={() => { setPlace(null); setPlanUid(null); setPoint(null); }}
                                  className="ml-2 text-xs text-slate-500 underline">{tr("change")}</button></p>
        ) : (
          <>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Search a room, a hall, a building…")}
                   className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-sm" />
            <ul className="mt-1 max-h-40 overflow-y-auto">
              {(found.data ?? []).filter((a: Asset) => a.uid !== uid).map((a: Asset) => (
                <li key={a.uid}>
                  <button type="button" onClick={() => setPlace({ uid: a.uid, name: a.name })}
                          className="w-full rounded px-2 py-1 text-left text-xs hover:bg-slate-100">
                    {a.name} <span className="text-slate-500">· {builtIn(a.type)} · {a.key}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {place && floors.length > 0 && !plan?.level && (
        <div>
          <p className="text-xs font-semibold uppercase text-slate-500">{tr("On the floor (optional)")}</p>
          <select aria-label={tr("Floor")} value={levelUid ?? ""} onChange={(e) => setLevelUid(e.target.value || null)}
                  className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs">
            <option value="">{tr("No floor said")}</option>
            {floors.map((l) => <option key={l.uid} value={l.uid}>{l.name}</option>)}
          </select>
        </div>
      )}
      {place && (
        <div>
          <p className="text-xs font-semibold uppercase text-slate-500">{tr("On a plan (optional)")}</p>
          <select value={planUid ?? ""} onChange={(e) => { setPlanUid(e.target.value || null); setPoint(null); }}
                  className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs">
            <option value="">{tr("No plan: just in {name}", { name: place.name })}</option>
            {(plans.data ?? []).map((pl) => (
              <option key={pl.uid} value={pl.uid}>{pl.name}{pl.level ? ` (${pl.level.name})` : ""} · {pl.place.name}</option>
            ))}
          </select>
          {plan && (
            <>
              <p className="mt-1 text-xs text-slate-500">{plan.corners ? tr("Click the plan where it is; the plan is placed on the map, so this gives it its position too.") : tr("Click the plan where it is.")}</p>
              <PlanView planUid={plan.uid} width={plan.width_px} height={plan.height_px} pick={point}
                        onPick={(x, y) => setPoint({ x, y })} className={`mt-1 ${tall}`} northDeg={plan.north_deg} />
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                {tr("Point")}
                {(["x", "y"] as const).map((axis) => (
                  <input key={axis} type="number" step="any" min={0} max={axis === "x" ? plan.width_px : plan.height_px}
                         aria-label={tr("Point {axis}, pixels", { axis })} placeholder={axis}
                         value={point ? Math.round(point[axis] * 10) / 10 : ""}
                         onChange={(e) => {
                           const n = Number(e.target.value);
                           if (e.target.value === "" || !Number.isFinite(n)) return;
                           setPoint({ x: axis === "x" ? n : point?.x ?? 0, y: axis === "y" ? n : point?.y ?? 0 });
                         }}
                         className="w-24 rounded border border-slate-300 px-2 py-1" />
                ))}
                <span className="text-slate-400">{tr("pixels of the plan ({width_px} × {height_px}): click it, or type the point", { width_px: plan.width_px, height_px: plan.height_px })}</span>
              </div>
              {point && (
                <label className="mt-2 flex items-center gap-2 text-xs text-slate-600">
                  {tr("Facing")}
                  <input type="number" min={0} max={359} step={15} value={facing} aria-label={tr("Facing, degrees")}
                         onChange={(e) => setFacing(((Number(e.target.value) % 360) + 360) % 360)}
                         className="w-20 rounded border border-slate-300 px-2 py-1" />
                  <span className="text-slate-400">{tr("degrees clockwise from the plan's up (a desk's front, a rack's door) — shown in 3D")}</span>
                </label>
              )}
            </>
          )}
        </div>
      )}
      {save.isError && <p className="text-xs text-red-600">{problem(save.error)}</p>}
      <FullPageActions>
        <button type="button" disabled={!place || save.isPending || (!!planUid && !point)} onClick={() => save.mutate()}
                className="rounded bg-slate-900 px-3 py-1 text-xs text-white disabled:opacity-40">{tr("Save")}</button>
        <button type="button" onClick={onCancel} className="text-xs text-slate-500 underline">{tr("cancel")}</button>
      </FullPageActions>
    </div>
  );
}

/** A place's floors and plans, and what is placed in it. */
function FloorsAndPlans({ placeUid, levels, plans, contents, editable, onChanged, within }: {
  placeUid: string; levels: PlaceLevel[]; plans: FloorPlanView[]; contents: IndoorView["contents"]; editable: boolean;
  onChanged: () => void;
  /** Where this place is itself drawn (an area on its building's plan): its floors and plan are that building's. */
  within?: PlanSpot | null;
}) {
  // An area on a building's plan has no plan or floors of its own: say whose they are, not "None yet".
  const theirs = within && (
    <span data-within-plan>
      {" "}<Tr text="It is on the plan <a>{name}</a>: what is placed in it is shown there"
        values={{ name: within.plan.name + (within.level ? ` (${within.level.name})` : "") }}
        tags={{ a: (c) => <Link to={`/plans/${within.plan.uid}`} className="text-indigo-700 underline">{c}</Link> }} />
      {" · "}<Link to={`/plans/${within.plan.uid}/3d`} className="text-indigo-700 underline">3D</Link>.
    </span>
  );
  const [form, setForm] = useState({ name: "", ordinal: "0", elevation: "", height: "" });
  const [upload, setUpload] = useState<{ file: File | null; name: string; level: string }>({ file: null, name: "", level: "" });
  const [fileField, setFileField] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  // "Draw a plan": "new", or the plan whose drawing is being changed.
  const [drawing, setDrawing] = useState<string | null>(null);
  const roomsHere = contents.filter((c) => /room|hall|area|office|lab|gallery|bunker|corridor/i.test(c.type));
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const addLevel = useMutation({
    mutationFn: () => indoorApi.addLevel(placeUid, { name: form.name, ordinal: Number(form.ordinal) || 0,
                                                     elevation_m: num(form.elevation), height_m: num(form.height) }),
    onSuccess: () => { setForm({ name: "", ordinal: "0", elevation: "", height: "" }); onChanged(); },
  });
  const removeLevel = useMutation({ mutationFn: indoorApi.removeLevel, onSuccess: onChanged });
  const addPlan = useMutation({
    mutationFn: () => indoorApi.addPlan(placeUid, upload.file!, upload.name, upload.level || null),
    // The file field is emptied too: it kept the last file's name, as if it were still to be added.
    onSuccess: () => { setUpload({ file: null, name: "", level: "" }); setFileField((n) => n + 1); onChanged(); },
  });
  const removePlan = useMutation({ mutationFn: indoorApi.removePlan, onSuccess: onChanged });
  return (
    <div className="space-y-4 border-t border-slate-100 pt-3 text-sm">
      <div>
        <p className="text-xs font-semibold uppercase text-slate-500">{tr("Floors")}</p>
        {levels.length === 0 && <p className="text-xs text-slate-500">{within ? tr("None of its own — its building's floors.") : tr("None yet.")}</p>}
        <ul className="mt-1 space-y-0.5">
          {levels.map((l) => (
            <li key={l.uid} className="text-xs">
              <span className="font-medium">{l.name}</span> <span className="text-slate-500">({tr("order {n}", { n: l.ordinal })}
              {l.elevation_m != null && tr(", at {elevation_m} m", { elevation_m: l.elevation_m })}{l.height_m != null && tr(", {height_m} m high", { height_m: l.height_m })})</span>
              {editable && <button type="button" onClick={async () => await ask(tr("Remove the floor {name}?", { name: l.name }), { danger: true }) && removeLevel.mutate(l.uid)}
                                   className="ml-2 text-red-600 underline">{tr("remove")}</button>}
            </li>
          ))}
        </ul>
        {editable && (
          <form className="mt-2 flex flex-wrap items-center gap-1 text-xs" onSubmit={(e) => { e.preventDefault(); addLevel.mutate(); }}>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={tr("Ground floor")}
                   className="w-32 rounded border border-slate-300 px-2 py-1" />
            <input value={form.ordinal} onChange={(e) => setForm({ ...form, ordinal: e.target.value })} title={tr("0 ground, 1 first, -1 basement")}
                   className="w-14 rounded border border-slate-300 px-2 py-1" />
            <input value={form.elevation} onChange={(e) => setForm({ ...form, elevation: e.target.value })} placeholder={tr("at m")}
                   className="w-16 rounded border border-slate-300 px-2 py-1" />
            <input value={form.height} onChange={(e) => setForm({ ...form, height: e.target.value })} placeholder={tr("high m")}
                   className="w-16 rounded border border-slate-300 px-2 py-1" />
            <button type="submit" disabled={!form.name.trim() || addLevel.isPending} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">{tr("Add a floor")}</button>
            {addLevel.isError && <span className="text-red-600">{problem(addLevel.error)}</span>}
          </form>
        )}
      </div>

      <div>
        <p className="text-xs font-semibold uppercase text-slate-500">{tr("Floor plans")}</p>
        {plans.length === 0 && <p className="text-xs text-slate-500">{within ? <>{tr("None of its own.")}{theirs}</> : tr("None yet.")}</p>}
        <ul className="mt-1 space-y-1">
          {plans.map((pl) => (
            <li key={pl.uid} className="text-xs">
              <span className="font-medium">{pl.name}</span>
              <span className="text-slate-500"> · {levelName(pl.level) || tr("the whole place")} · {word(pl.source_kind ?? "")}
                {pl.corners ? tr(" · placed on the map (±{m} m)", { m: (pl.residual_m ?? 0).toFixed(2) }) : tr(" · not on the map")}</span>
              <button type="button" onClick={() => setOpen(open === pl.uid ? null : pl.uid)} className="ml-2 text-indigo-700 underline">
                {open === pl.uid ? tr("hide") : tr("show")}</button>
              {editable && <button type="button" onClick={() => setPlacing(placing === pl.uid ? null : pl.uid)} className="ml-2 text-indigo-700 underline">
                {pl.corners ? tr("re-place on the map") : tr("place on the map")}</button>}
              {editable && pl.mime_type === "image/svg+xml" && (
                <button type="button" onClick={() => setDrawing(pl.uid)} className="ml-2 text-indigo-700 underline">{tr("edit drawing")}</button>
              )}
              {editable && <button type="button" onClick={async () => await ask(tr("Remove the plan {name}?", { name: pl.name }), { danger: true }) && removePlan.mutate(pl.uid)}
                                   className="ml-2 text-red-600 underline">{tr("remove")}</button>}
              {open === pl.uid && <OpenPlan uid={pl.uid} />}
              {placing === pl.uid && (
                <FullPage open title={tr("Place the plan {name} on the map", { name: pl.name })} onClose={() => setPlacing(null)}>
                  <PlanPlacer plan={pl} onDone={() => { setPlacing(null); onChanged(); }} />
                </FullPage>
              )}
            </li>
          ))}
        </ul>
        {editable && (
          <form className="mt-2 flex flex-wrap items-center gap-1 text-xs" onSubmit={(e) => { e.preventDefault(); addPlan.mutate(); }}>
            <input key={fileField} type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.bmp,.tif,.tiff,.svg,.pdf,.dxf,.dwg"
                   onChange={(e) => setUpload({ ...upload, file: e.target.files?.[0] ?? null })} />
            <input value={upload.name} onChange={(e) => setUpload({ ...upload, name: e.target.value })} placeholder={tr("name")}
                   className="w-32 rounded border border-slate-300 px-2 py-1" />
            <select value={upload.level} onChange={(e) => setUpload({ ...upload, level: e.target.value })}
                    className="rounded border border-slate-300 px-2 py-1">
              <option value="">{tr("the whole place")}</option>
              {levels.map((l) => <option key={l.uid} value={l.uid}>{l.name}</option>)}
            </select>
            <button type="submit" disabled={!upload.file || addPlan.isPending} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">
              {addPlan.isPending ? tr("Uploading…") : tr("Add a plan")}</button>
            <span className="w-full text-slate-500">{tr("An image, an SVG, a PDF (its first page) or a DXF/DWG drawing — or, with none to hand,")}{" "}<button type="button" onClick={() => setDrawing("new")} className="text-indigo-700 underline">{tr("draw a plan")}</button>
              {" "}{tr("from the building's size and its rooms.")}</span>
            {addPlan.isError && <span className="text-red-600">{problem(addPlan.error)}</span>}
          </form>
        )}
      </div>

      {drawing && (
        <FullPage open title={drawing === "new" ? tr("Draw a plan") : tr("Change the drawing")} onClose={() => setDrawing(null)}>
          <PlanDrawer placeUid={placeUid} levels={levels} planUid={drawing === "new" ? undefined : drawing}
                      roomsHere={roomsHere} onDone={() => { setDrawing(null); onChanged(); }} />
        </FullPage>
      )}
      {contents.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase text-slate-500">{tr("Placed here ({n})", { n: contents.length })}</p>
          <GroupedRecords items={contents} />
        </div>
      )}
    </div>
  );
}

/** A plan with what is on it, by layer as on its own page: rooms, beamline, racks (one square each) and the main
 *  plant; a click opens the record, or the rack's elevation. Everything else is one click away. */
function OpenPlan({ uid }: { uid: string }) {
  const layers = useQuery({ queryKey: ["plan-layers", uid], queryFn: () => indoorApi.layers(uid) });
  const navigate = useNavigate();
  const [full, setFull] = useState(false);
  if (!layers.data) return null;
  const v = layers.data;
  const on = initialLayers(v);
  const { pins, shapes } = drawn(v, on, new Set(), (i) => navigate(i.rack ? `/racks/${i.uid}` : `/assets/${i.uid}`), () => {});
  const shown = v.layers.filter((l) => on.has(l.id) && l.count > 0);
  const hidden = v.items.filter((i) => !on.has(i.layer)).length;
  return (
    <div className="mt-1 max-w-3xl">
      <FullPage open={full} title={tr("Plan {name}", { name: v.name })} onClose={() => setFull(false)}>
        <LayeredPlan v={v} pins={pins} shapes={shapes} />
      </FullPage>
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-500">
        {shown.map((l) => (
          <span key={l.id} className="inline-flex items-center gap-1">
            <span aria-hidden="true" className="inline-block h-2 w-2 rounded-sm" style={{ background: LAYER_COLOUR[l.id] }} />
            {l.label} {l.count}
          </span>
        ))}
        {hidden > 0 && <span>{tr("· {hidden} more on other layers", { hidden })}</span>}
        {v.in_racks > 0 && <span>{tr("· {in_racks} in racks", { in_racks: v.in_racks })}</span>}
      </p>
      <p className="mt-1 text-slate-500">
        {!full && <button type="button" onClick={() => setFull(true)} className="text-indigo-700 underline">{tr("Full page")}</button>}
        <Link to={`/plans/${v.uid}`} className="ml-3 text-indigo-700 underline">{tr("All layers")}</Link>
        <Link to={`/plans/${v.uid}/3d`} className="ml-3 text-indigo-700 underline">3D</Link>
      </p>
    </div>
  );
}

function LayeredPlan({ v, pins, shapes }: { v: PlanLayersView; pins: PlanPin[]; shapes: PlanShape[] }) {
  return <PlanView planUid={v.uid} width={v.width_px} height={v.height_px} className={useTall("h-96")} northDeg={v.north_deg}
                   pins={pins} shapes={shapes} />;
}

function WorldClicks({ onPick }: { onPick: (lat: number, lon: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) });
  return null;
}

/** Where a place is on the map, to start a map from: its outline, else its position, else where what it is in is. */
export function placeStart(l: import("../api/client").AssetLocationView | undefined): LatLng[] {
  if (!l) return [];
  if (l.outline) return pointsOf(l.outline.geometry);
  if (l.location) return pointsOf(l.location.geometry);
  if (l.derived) return l.derived.outline ? pointsOf(l.derived.outline) : [[l.derived.latitude, l.derived.longitude]];
  return [];
}

/** Placing a plan on the map: click a point of the plan, then where it is on the map — two pairs at least,
 *  three or more to see each one's residual (a large one is a point clicked in the wrong place). */
function PlanPlacer({ plan, onDone }: { plan: FloorPlanView; onDone: () => void }) {
  const [points, setPoints] = useState<ControlPoint[]>(plan.control_points ?? []);
  const [pixel, setPixel] = useState<{ x: number; y: number } | null>(null);
  const [result, setResult] = useState<FloorPlanView | null>(null);
  const image = usePlanImage(plan.uid);
  const tall = useTall("h-80");
  const save = useMutation({ mutationFn: () => indoorApi.placePlan(plan.uid, points), onSuccess: (r) => setResult(r) });
  const unplace = useMutation({ mutationFn: () => indoorApi.unplacePlan(plan.uid), onSuccess: onDone });
  const shown = result ?? plan;
  // The map goes to the plan once placed, or to the points it was placed by — never to a point just clicked, which
  // would move the map under the pointer while the next one is being chosen.
  // Not placed yet: the map starts where the plan's place is (its position or outline, or the place it is in), not
  // at a fixed spot — a plan of a building in Măgurele is placed on Măgurele.
  // Its place's outline is drawn too: its corners are the points to click on the map.
  const place = useQuery({ queryKey: ["asset-location", plan.place.uid], queryFn: () => placesApi.location(plan.place.uid) });
  const outline = place.data?.outline ? pointsOf(place.data.outline.geometry)
    : place.data?.derived?.outline ? pointsOf(place.data.derived.outline) : [];
  const home = useMapHome(!plan.corners && !(plan.control_points ?? []).length);
  const fit: LatLng[] = shown.corners ? pointsOf({ type: "Polygon", coordinates: [[...shown.corners, shown.corners[0]]] })
    : (plan.control_points ?? []).length ? (plan.control_points ?? []).map((p) => [p.latitude, p.longitude] as LatLng)
    : placeStart(place.data).length ? placeStart(place.data) : home;
  return (
    <div className="mt-2 space-y-2 rounded border border-indigo-100 bg-indigo-50/40 p-2">
      <p className="text-slate-600">
        {pixel ? tr("Now click the same place on the map.") : tr("Click a point you can recognise on the plan (a corner, a column), then the same place on the map.")}
      </p>
      <div className="grid gap-2 lg:grid-cols-2">
        <PlanView planUid={plan.uid} width={plan.width_px} height={plan.height_px} className={tall} pick={pixel}
                  northDeg={shown.north_deg}
                  pins={points.map((p, i) => ({ id: String(i), x: p.x, y: p.y, label: tr("point {i}", { i: i + 1 }), colour: "#7c3aed" }))}
                  onPick={(x, y) => setPixel({ x, y })} />
        <div className={`${tall} overflow-hidden rounded border border-slate-200`}>
          <MapContainer center={[41.8217, 12.6726]} zoom={17} className="h-full w-full">
            <TileLayer url={MAP_TILES.url} attribution={MAP_TILES.attribution} maxNativeZoom={MAP_TILES.maxNativeZoom} maxZoom={21} />
            <FitTo points={fit} maxZoom={20} />
            {outline.length > 2 && (
              <Polygon positions={outline} interactive={false} data-testid="plan-placer-outline"
                       pathOptions={{ color: "#0f766e", weight: 2, dashArray: "6 4", fillOpacity: 0.05 }} />
            )}
            {image.data && shown.corners && <AffineImage url={image.data} width={plan.width_px} height={plan.height_px} corners={shown.corners} opacity={0.6} />}
            {points.map((p, i) => (
              <CircleMarker key={i} center={[p.latitude, p.longitude]} radius={6} pathOptions={{ color: "#7c3aed", fillOpacity: 0.8 }}>
                <Tooltip>{tr("point {i}", { i: i + 1 })}</Tooltip>
              </CircleMarker>
            ))}
            <WorldClicks onPick={(lat, lon) => {
              if (!pixel) return;
              setPoints([...points, { x: pixel.x, y: pixel.y, longitude: Number(lon.toFixed(8)), latitude: Number(lat.toFixed(8)) }]);
              setPixel(null);
            }} />
          </MapContainer>
        </div>
      </div>
      <ul className="space-y-0.5">
        {points.map((p, i) => (
          <li key={i}>
            {tr("point {i}: plan {x}, {y}", { i: i + 1, x: Math.round(p.x), y: Math.round(p.y) })} → {p.latitude.toFixed(6)}, {p.longitude.toFixed(6)}
            {result?.residuals_m?.[i] != null && (
              <span className={result.residuals_m[i] > 1 ? " font-medium text-red-700" : " text-slate-500"}>{tr("· off by {value} m", { value: result.residuals_m[i].toFixed(2) })}</span>
            )}
            <button type="button" onClick={() => { setPoints(points.filter((_, j) => j !== i)); setResult(null); }} className="ml-2 text-red-600 underline">{tr("remove")}</button>
          </li>
        ))}
      </ul>
      {result && (
        <p className="text-slate-600">{tr("Placed: {scale} m a pixel, turned {deg}°, fit within ±{m} m.", { scale: result.metres_per_px?.toFixed(4), deg: result.rotation_deg, m: (result.residual_m ?? 0).toFixed(2) })}</p>
      )}
      {save.isError && <p className="text-red-600">{problem(save.error)}</p>}
      <FullPageActions>
        <button type="button" disabled={points.length < 2 || save.isPending} onClick={() => save.mutate()}
                className="rounded bg-slate-900 px-3 py-1 text-white disabled:opacity-40">{result ? tr("Place it again") : tr("Place it")}</button>
        {result && <button type="button" onClick={onDone} className="rounded border border-slate-300 px-3 py-1">{tr("Done")}</button>}
        {plan.corners && <button type="button" onClick={async () => await ask(tr("Take the plan off the map?"), { danger: true }) && unplace.mutate()} className="text-red-600 underline">{tr("take it off the map")}</button>}
      </FullPageActions>
    </div>
  );
}
