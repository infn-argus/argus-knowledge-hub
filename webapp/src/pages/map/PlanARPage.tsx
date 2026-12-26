import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { indoorApi } from "../../api/client";
import { apart, farthest, fit, markables, median, missOf, scaleOf, type Alignment, type Markable, type Miss, type Sighting } from "../../scene/ar/align";
import { arSupported, startAr, type Aim, type ArView } from "../../scene/ar/session";
import { Tr, builtIn, locale, tr } from "../../i18n";

const cm = (m: number) => `${Math.round(m * 100)} cm`;
/** Marks farther apart than the plan says by more than this are worth a word. */
const DOUBT_M = 0.3;

/** What a trial found, kept in this browser until the next one: the session's own marks mean nothing after it. */
interface Outcome { at: string; anywhere: boolean; refs: string[]; planned: number; measured: number; scale: number | null;
                    checks: { name: string; again: boolean; right: number; down: number; off: number }[]; fitted: number | null }
const keyOf = (plan: string) => `argus.ar.${plan}`;
function kept(plan: string): Outcome | null {
  try { return JSON.parse(localStorage.getItem(keyOf(plan)) ?? "null") as Outcome | null; } catch { return null; }
}

export function textOf(plan: string, o: Outcome): string {
  const real = o.checks.filter((c) => !c.again);
  return [
    `AR trial · ${plan} · ${new Date(o.at).toLocaleString(locale())}`,
    tr("Marked: {refs}: {measured} m apart, {planned} m on the plan", { refs: o.refs.join(` ${tr("and")} `), measured: o.measured.toFixed(2), planned: o.planned.toFixed(2) }),
    ...(o.anywhere ? [tr("Laid from the first mark only (not in the real room)")] : []),
    ...o.checks.map((c) => c.again ? tr("{name} (marked again: the phone's drift): {off} off ({right} right, {down} down on the plan)", { name: c.name, off: cm(c.off), right: cm(c.right), down: cm(c.down) }) : tr("{name}: {off} off ({right} right, {down} down on the plan)", { name: c.name, off: cm(c.off), right: cm(c.right), down: cm(c.down) })),
    ...(real.length ? [`Middle ${cm(median(real.map((c) => c.off)))}, worst ${cm(Math.max(...real.map((c) => c.off)))}`] : []),
    ...(o.fitted !== null && o.scale !== null ? [tr("Best fit of all the marks: middle {fitted}; the room is {value}% larger than the plan", { fitted: cm(o.fitted), value: ((o.scale - 1) * 100).toFixed(1) })] : []),
  ].join("\n");
}

/** A trial of the plan over the camera (docs/3d-architecture.md §8, §10), on a phone whose browser can: two records
 *  marked on the real floor lay it, others marked afterwards say how far off it is. Nothing is saved on the server. */
export default function PlanARPage() {
  const { uid = "" } = useParams();
  const q = useQuery({ queryKey: ["plan-scene3d", uid], queryFn: () => indoorApi.scene3d(uid), enabled: !!uid });
  const doc = q.data;
  const list = useMemo(() => (doc ? markables(doc) : []), [doc]);
  const byUid = useMemo(() => new Map(list.map((m) => [m.uid, m])), [list]);
  const [can, setCan] = useState<boolean | null>(null);
  const [chosen, setChosen] = useState<[string, string] | null>(null);
  const [anywhere, setAnywhere] = useState(false);
  const [view, setView] = useState<ArView | null>(null);
  const [aim, setAim] = useState<Aim>({ tracking: false, floor: false, over: null });
  const [refs, setRefs] = useState<Sighting[]>([]);
  const [checks, setChecks] = useState<Sighting[]>([]);
  const [target, setTarget] = useState<Markable | null>(null);
  const [walls, setWalls] = useState(false);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState("");
  const [starting, setStarting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(() => kept(uid));
  const overlay = useRef<HTMLDivElement>(null);

  useEffect(() => { void arSupported().then(setCan); }, []);
  const pair = useMemo(() => {
    const [a, b] = (chosen ?? []).map((id) => byUid.get(id));
    return a && b ? ([a, b] as [Markable, Markable]) : farthest(list);
  }, [chosen, byUid, list]);
  const planned = pair ? apart(pair[0].plan, pair[1].plan) : 0;

  const laid: Alignment | null = useMemo(() => fit(refs, anywhere), [refs, anywhere]);
  const misses: Miss[] = useMemo(() => (laid ? checks.map((c) => missOf(laid, c)) : []), [laid, checks]);
  const measured = refs.length === 2 ? apart(refs[0].seen, refs[1].seen) : 0;

  useEffect(() => { view?.lay(laid); }, [view, laid]);
  useEffect(() => {
    view?.show(!!target, refs.map((r) => r.uid), [...refs, ...checks].map((s) => s.seen));
  }, [view, target, refs, checks]);
  useEffect(() => { view?.walls(walls); }, [view, walls]);
  useEffect(() => () => view?.stop(), [view]);

  useEffect(() => {
    if (!laid || !checks.length || refs.length < 2) return;
    const isRef = new Set(refs.map((r) => r.uid));
    const real = checks.filter((c) => !isRef.has(c.uid)), every = [...refs, ...real], best = fit(every);
    const o: Outcome = {
      at: new Date().toISOString(), anywhere, refs: refs.map((r) => byUid.get(r.uid)?.name ?? r.uid), planned, measured,
      scale: real.length > 1 ? scaleOf(every) : null,
      checks: misses.map((m) => ({ name: byUid.get(m.uid)?.name ?? m.uid, again: isRef.has(m.uid), right: m.right, down: m.down, off: m.off })),
      fitted: real.length > 1 && best ? median(every.map((s) => missOf(best, s).off)) : null,
    };
    setOutcome(o);
    try { localStorage.setItem(keyOf(uid), JSON.stringify(o)); } catch { /* private mode: shown, not kept */ }
  }, [misses]); // eslint-disable-line react-hooks/exhaustive-deps

  const over = () => { setRefs([]); setChecks([]); setTarget(null); setNote(""); };
  const start = async () => {
    if (!doc || !overlay.current) return;
    setFailed("");
    setStarting(true);
    over();
    try {
      setView(await startAr(doc, overlay.current, {
        aim: setAim,
        jumped: () => setNote(tr("The phone lost its place and may have jumped: start over if the drawing moved.")),
        ended: () => setView(null),
      }));
    } catch (e) {
      setFailed((e as Error).name === "NotAllowedError" ? tr("The camera was not allowed: allow it for this site and try again.")
        : tr("AR did not start: {message}", { message: (e as Error).message }));
    } finally {
      setStarting(false);
    }
  };

  const wanted: Markable | null = refs.length < 2 ? pair?.[refs.length] ?? null : target;
  const mark = () => {
    if (!view || !wanted) return;
    const seen = view.mark();
    if (!seen) { setNote(tr("Hold the phone still on the spot, then mark it.")); return; }
    const s: Sighting = { uid: wanted.uid, plan: wanted.plan, seen };
    if (refs.length === 1 && apart(refs[0].seen, seen) < 0.5) { setNote(tr("That is too near the first mark: it says no direction.")); return; }
    setNote("");
    if (refs.length < 2) setRefs([...refs, s]);
    else { setChecks([...checks.filter((c) => c.uid !== s.uid), s]); setTarget(null); }
  };

  if (q.isLoading) return <p className="p-6 text-sm text-slate-500">{tr("Loading the plan…")}</p>;
  if (q.isError || !doc) return (
    <p className="p-6 text-sm text-red-600">{tr("The plan could not be loaded.")}{" "}
      <button type="button" onClick={() => q.refetch()} className="underline">{tr("Try again")}</button></p>
  );

  const choose = (k: 0 | 1, id: string) => {
    if (!pair) return;
    const now: [string, string] = [pair[0].uid, pair[1].uid];
    if (now[1 - k] === id) now[1 - k] = now[k];      // the other one: the two change places
    now[k] = id;
    setChosen(now);
  };
  const last = checks.length ? misses[misses.length - 1] : null;
  const seenOver = aim.over ? byUid.get(aim.over.uid) : undefined;
  const big = "rounded-lg px-4 py-3 text-sm font-medium";

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4 p-4 sm:p-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">{doc.scene.name}{" · "}{tr("AR trial")}</h1>
        <p className="text-sm text-slate-600"><Link to={`/plans/${uid}/3d`} className="text-indigo-700 hover:underline">{tr("Back to the 3D view")}</Link></p>
      </div>
      {!pair ? <p className="text-sm text-slate-600">{tr("This plan needs two records placed on it, at least half a metre apart, to be laid over the room.")}</p> : <>
        <p className="text-sm text-slate-700">{tr("Mark two of these on the real floor, and the plan is laid over the room at its real size. Then aim at others and mark where they really are: the page says how far off each is drawn. Nothing on the hub is changed.")}</p>
        {([0, 1] as const).map((k) => (
          <label key={k} className="block text-sm text-slate-700">{k ? tr("Second mark") : tr("First mark")}
            <select value={pair[k].uid} onChange={(e) => choose(k, e.target.value)} className="mt-1 block w-full rounded border border-slate-300 px-2 py-2">
              {list.map((m) => <option key={m.uid} value={m.uid}>{m.name} · {builtIn(m.type)}</option>)}
            </select>
          </label>
        ))}
        <p className="text-sm text-slate-600">{tr("They are {planned} m apart on the plan. The farther apart, the better.", { planned: planned.toFixed(2) })}</p>
        {doc.frame.scale.from !== "map" && <p className="text-sm text-amber-700">{tr("The plan is not placed on the map: its scale is a guess, and so will be what you see.")}</p>}
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={anywhere} onChange={(e) => setAnywhere(e.target.checked)} className="mt-1" />
          <span>{tr("I am not in that room, just trying it: the first mark is where it starts, the second only which way it goes.")}</span>
        </label>
        {can === false && <p role="alert" className="text-sm text-amber-700">{tr("This browser cannot do AR. Open this page in Chrome on an Android phone with Google Play Services for AR.")}</p>}
        {failed && <p role="alert" className="text-sm text-rose-700">{failed}</p>}
        <button type="button" disabled={!can || starting} onClick={() => void start()} className={`${big} bg-slate-900 text-white disabled:opacity-40`}>
          {starting ? tr("Starting…") : tr("Start AR")}</button>
      </>}
      {outcome && (
        <section aria-label={tr("Last trial")} className="rounded border border-slate-200 bg-white p-3">
          <h2 className="text-sm font-medium text-slate-900">{tr("Last trial in this browser")}</h2>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-xs text-slate-700">{textOf(doc.scene.name ?? "", outcome)}</pre>
          <button type="button" className="mt-2 text-xs text-indigo-700 underline"
                  onClick={() => void navigator.clipboard.writeText(textOf(doc.scene.name ?? "", outcome)).then(() => setCopied(true))}>{copied ? tr("Copied") : tr("Copy")}</button>
        </section>
      )}

      {/* Over the camera while the session runs. */}
      <div ref={overlay} aria-label={tr("AR controls")} className={view ? "fixed inset-0 z-50 flex flex-col justify-between p-4 text-white" : "hidden"}>
        <Panel>
          {!aim.tracking ? <p>{tr("Move the phone slowly, looking at the floor, until it finds its place.")}</p>
            : refs.length < 2 ? <>
              <p>{anywhere ? (refs.length ? tr("Walk a few steps the way it should go, and mark the floor there.")
                                         : tr("Mark the floor where it should start."))
                : <><Tr text="Put the ring on the floor right under <b/>, from close by, and mark it." tags={{ b: () => <b>{wanted?.name}</b> }} /></>}</p>
              <p className="mt-1 text-xs text-slate-300">{tr("Mark {n} of 2", { n: refs.length + 1 })}{aim.floor ? "" : " · " + tr("no floor found here yet")}</p>
            </> : target ? <p><Tr text="Put the ring on the floor under the real <b/>, from close by, and mark it." tags={{ b: () => <b>{target.name}</b> }} /></p>
              : <>
                <p>{seenOver ? <b>{seenOver.name}</b> : aim.over ? <b>{aim.over.name || aim.over.key}</b> : tr("Aim at something drawn to see its name.")}
                  {aim.over && <span className="text-slate-300"> · {builtIn(aim.over.type)}</span>}</p>
                {last && <p className="mt-1"><Tr text={"{name}: <b/> off"} values={{ name: byUid.get(last.uid)?.name }} tags={{ b: () => <b>{cm(last.off)}</b> }} /></p>}
                {!anywhere && Math.abs(measured - planned) > DOUBT_M && (
                  <p className="mt-1 text-xs text-amber-300">{tr("The two marks are {measured} m apart, {planned} m on the plan: a mark, or the plan, is off.", { measured: measured.toFixed(2), planned: planned.toFixed(2) })}</p>
                )}
              </>}
          {note && <p role="status" className="mt-2 text-xs text-amber-300">{note}</p>}
        </Panel>
        <div className="flex flex-wrap justify-center gap-2">
          {wanted && aim.tracking && <button type="button" disabled={!aim.floor} onClick={mark} className={`${big} w-full bg-amber-500 text-slate-900 disabled:opacity-40`}>{tr("Mark")}</button>}
          {refs.length === 2 && !target && seenOver && (
            <button type="button" onClick={() => { setNote(""); setTarget(seenOver); }} className={`${big} w-full bg-white text-slate-900`}>
              {refs.some((r) => r.uid === seenOver.uid) ? tr("Mark {name} again", { name: seenOver.name }) : tr("Check {name}", { name: seenOver.name })}</button>
          )}
          {target && <button type="button" onClick={() => setTarget(null)} className={`${big} bg-slate-900/80`}>{tr("Cancel")}</button>}
          {refs.length > 0 && !target && <button type="button" onClick={over} className={`${big} bg-slate-900/80`}>{tr("Start over")}</button>}
          {laid && !target && doc.layers.some((l) => l.id === "walls") && (
            <button type="button" aria-pressed={walls} onClick={() => setWalls(!walls)} className={`${big} ${walls ? "bg-white text-slate-900" : "bg-slate-900/80"}`}>{tr("Walls")}</button>
          )}
          <button type="button" onClick={() => view?.stop()} className={`${big} bg-slate-900/80`}>{tr("Finish")}</button>
        </div>
      </div>
    </div>
  );
}

const Panel = ({ children }: { children: ReactNode }) => <div className="rounded-lg bg-slate-900/80 p-3 text-sm">{children}</div>;
