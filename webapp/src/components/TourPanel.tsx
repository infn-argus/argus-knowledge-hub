import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { canSpeak, langOf, quiet, speak } from "../lib/speech";
import { VoiceChoice } from "./VoiceChoice";
import { ApiError, toursApi, type Tour, type TourMode, type TourStop } from "../api/client";

/** What the 3D page shows now, to keep as a stop. */
export interface TourView { mode: TourMode; camera: TourStop["camera"]; record: { uid: string; name: string } | null }

const button = "rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-40";
const field = "w-full rounded border border-slate-300 px-2 py-1 text-xs";
const why = (e: unknown) => {
  const d = e instanceof ApiError ? (e.body as { detail?: unknown } | null)?.detail : null;
  return typeof d === "string" ? d : "It could not be saved.";
};

/** The tours of the workspace: followed by whoever may read them, made here by who may change records. */
export function TourList({ planUid, mayEdit, viewNow, onPlay, onShow, onEditing }: {
  planUid: string; mayEdit: boolean; viewNow: () => TourView | null; onPlay: (t: Tour) => void; onShow: (s: TourStop) => void;
  onEditing?: (editing: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["tours"], queryFn: toursApi.list, retry: false });
  const [edited, setEdited] = useState<(Omit<Tour, "uid"> & { uid: string | null }) | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  useEffect(() => { onEditing?.(!!edited); }, [!!edited]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = () => { void queryClient.invalidateQueries({ queryKey: ["tours"] }); setEdited(null); setAsked(false); };
  const save = useMutation({ mutationFn: (t: NonNullable<typeof edited>) => {
    const body = { name: t.name.trim(), description: t.description || null, published: t.published, version: t.version,
                   stops: t.stops.map(({ record: _r, plan_name: _p, ...s }) => s) };
    return t.uid ? toursApi.change(t.uid, body) : toursApi.create(body);
  }, onSuccess: done });
  const remove = useMutation({ mutationFn: (uid: string) => toursApi.remove(uid), onSuccess: done });
  const tours = q.data ?? [];
  if (!tours.length && !mayEdit) return null;

  if (edited) {
    const set = (x: Partial<Tour>) => setEdited({ ...edited, ...x });
    const stop = (id: string, x: Partial<TourStop>) => set({ stops: edited.stops.map((s) => (s.id === id ? { ...s, ...x } : s)) });
    const unread = edited.stops.filter((s) => s.origin === "ask").length;
    const move = (k: number, by: number) => {
      const stops = [...edited.stops];
      const [s] = stops.splice(k, 1);
      stops.splice(k + by, 0, s);
      set({ stops });
    };
    const add = () => {
      const v = viewNow();
      if (!v) return;
      const s: TourStop = { id: crypto.randomUUID(), title: v.record?.name ?? `Stop ${edited.stops.length + 1}`, text: "", plan_uid: planUid,
                            record_uid: v.record?.uid ?? null, mode: v.mode, camera: v.camera, dwell_s: 8 };
      set({ stops: [...edited.stops, s] });
      setOpen(s.id);
    };
    return (
      <section aria-label="Tour being edited" className="space-y-2 rounded border border-indigo-200 bg-white p-3 text-xs">
        <label className="block text-slate-600">Name<input value={edited.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} className={field} /></label>
        <label className="block text-slate-600">What it is about<textarea value={edited.description ?? ""} rows={2} onChange={(e) => set({ description: e.target.value })} className={field} /></label>
        <button type="button" onClick={add} className="w-full rounded border border-dashed border-indigo-300 px-2 py-1.5 text-indigo-700 hover:bg-indigo-50">+ Add the view shown now as a stop</button>
        <p className="text-slate-500">Go where the stop should be, select what it is about, then add it.</p>
        <ol className="max-h-[45vh] space-y-1 overflow-y-auto">
          {edited.stops.map((s, k) => (
            <li key={s.id} className="rounded border border-slate-200 p-2">
              <div className="flex items-center gap-1">
                <button type="button" aria-expanded={open === s.id} onClick={() => { setOpen(open === s.id ? null : s.id); if (s.plan_uid === planUid) onShow(s); }}
                        className="min-w-0 flex-1 truncate text-left font-medium text-slate-800">{k + 1}. {s.title}{s.origin === "ask" && <span className="ml-1 font-normal text-amber-800">to read</span>}</button>
                <button type="button" aria-label={`Move ${s.title} earlier`} disabled={k === 0} onClick={() => move(k, -1)} className={button}>↑</button>
                <button type="button" aria-label={`Move ${s.title} later`} disabled={k === edited.stops.length - 1} onClick={() => move(k, 1)} className={button}>↓</button>
                <button type="button" aria-label={`Remove ${s.title}`} onClick={() => set({ stops: edited.stops.filter((x) => x.id !== s.id) })} className={button}>×</button>
              </div>
              {open === s.id && (
                <div className="mt-2 space-y-2">
                  <label className="block text-slate-600">Title<input value={s.title} maxLength={200} onChange={(e) => stop(s.id, { title: e.target.value })} className={field} /></label>
                  <label className="block text-slate-600">What to say here<textarea autoFocus value={s.text} rows={4} maxLength={5000} onChange={(e) => stop(s.id, { text: e.target.value, ...(s.origin ? { origin: "ask_read" as const } : {}) })} className={field} /></label>
                  {s.origin && <p className={s.origin === "ask" ? "text-amber-800" : "text-slate-500"}>
                    {s.origin === "ask" ? "Written by Ask ARGUS, not read by anyone yet." : "Written by Ask ARGUS, read by a person."}
                    {!!s.basis?.length && <> From {s.basis.join(", ")}.</>}
                    {s.origin === "ask" && <button type="button" onClick={() => stop(s.id, { origin: "ask_read" })} className="ml-1 underline">I have read it</button>}</p>}
                  <label className="flex items-center gap-1 text-slate-600">Stays
                    <input type="number" min={2} max={600} value={s.dwell_s} onChange={(e) => stop(s.id, { dwell_s: Math.min(600, Math.max(2, Number(e.target.value) || 8)) })} className="w-16 rounded border border-slate-300 px-1 py-0.5" /> seconds when it plays by itself</label>
                  {s.plan_uid === planUid
                    ? <button type="button" className={button} onClick={() => { const v = viewNow(); if (v) stop(s.id, { camera: v.camera, mode: v.mode, ...(v.record ? { record_uid: v.record.uid } : {}) }); }}>Use the view shown now</button>
                    : <p className="text-slate-500">On the plan {s.plan_name ?? "of another floor"}: open that plan to change its view.</p>}
                </div>
              )}
            </li>
          ))}
        </ol>
        {unread > 0 && <p className="text-amber-800">Ask ARGUS wrote what is said at {unread} stop{unread === 1 ? "" : "s"}: read {unread === 1 ? "it" : "them"} before publishing.</p>}
        <label className="flex items-center gap-1 text-slate-700"><input type="checkbox" checked={edited.published} disabled={unread > 0 && !edited.published} onChange={(e) => set({ published: e.target.checked })} /> Shown to everyone who can read this workspace</label>
        {(save.error || remove.error) && <p role="alert" className="text-red-700">{why(save.error ?? remove.error)}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={save.isPending || (edited.published && unread > 0) || !edited.name.trim() || edited.stops.some((s) => !s.title.trim())} onClick={() => save.mutate(edited)}
                  className="rounded bg-slate-900 px-2 py-1 text-white disabled:opacity-50">{save.isPending ? "Saving…" : "Save the tour"}</button>
          <button type="button" onClick={() => { setEdited(null); setAsked(false); }} className="text-slate-600 underline">Cancel</button>
          {edited.uid && (asked
            ? <button type="button" disabled={remove.isPending} onClick={() => remove.mutate(edited.uid!)} className="ml-auto text-red-700 underline">Delete it for good</button>
            : <button type="button" onClick={() => setAsked(true)} className="ml-auto text-slate-600 underline">Delete…</button>)}
        </div>
      </section>
    );
  }
  return (
    <section aria-label="Tours" className="rounded border border-slate-200 bg-white p-3 text-xs">
      <h2 className="font-semibold text-slate-900">Tours</h2>
      <ul className="mt-1 space-y-1">
        {tours.map((t) => (
          <li key={t.uid} className="flex items-baseline gap-2">
            <button type="button" disabled={!t.stops.length} onClick={() => onPlay(t)} className="text-left text-indigo-700 hover:underline disabled:text-slate-500">▶ {t.name}</button>
            <span className="text-slate-500">{t.stops.length} stop{t.stops.length === 1 ? "" : "s"}{t.published ? "" : ", draft"}</span>
            {t.may_edit && <button type="button" onClick={() => { save.reset(); remove.reset(); setEdited(t); }} className="ml-auto text-slate-600 underline">Edit</button>}
          </li>
        ))}
      </ul>
      {mayEdit && <button type="button" className="mt-2 text-indigo-700 underline"
        onClick={() => { save.reset(); remove.reset(); setEdited({ uid: null, name: "", description: null, published: false, version: 0, stops: [], may_edit: true, left_out: 0 }); }}>New tour</button>}
    </section>
  );
}

/** A tour being followed: the stop's words over the scene, read aloud when asked, and the way on. It can play by itself.
 * `away`: the view has left the stop (somebody walked off, or the guide showed something). */
export function TourPlayer({ tour, at, onStop, onLeave, away = false, onReturn }: {
  tour: Tour; at: number; onStop: (k: number) => void; onLeave: () => void; away?: boolean; onReturn?: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [aloud, setAloud] = useState(false);
  const [voice, setVoice] = useState(0);        // another voice chosen: the stop is read again with it
  const s = tour.stops[at], last = at === tour.stops.length - 1;
  // Read aloud, a stop lasts as long as its words; if the voice fails, its own time.
  useEffect(() => {
    if (!s) return;
    let gone = false, timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => { if (gone || !playing) return; if (last) setPlaying(false); else onStop(at + 1); };
    if (aloud) void speak(`${s.title}. ${s.text}`).then((said) => { if (!gone) timer = setTimeout(next, said ? 1200 : s.dwell_s * 1000); });
    else if (playing) timer = setTimeout(next, last ? 0 : s.dwell_s * 1000);
    return () => { gone = true; clearTimeout(timer); quiet(); };
  }, [playing, aloud, voice, at, s, last]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return null;
  const dark = "rounded bg-white/15 px-2.5 py-1 text-xs hover:bg-white/25 disabled:opacity-40";
  return (
    <section aria-label={`Tour ${tour.name}`} className="absolute inset-x-3 bottom-3 z-10 mx-auto max-w-2xl rounded-lg bg-slate-900/85 p-3 text-white shadow-lg">
      <p className="text-[11px] uppercase tracking-wide text-slate-300">{tour.name} · {at + 1} of {tour.stops.length}{tour.published ? "" : " · draft"}</p>
      <div aria-live={aloud ? "off" : "polite"}>
        <h2 className="text-base font-semibold">{s.title}</h2>
        {s.text && <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-line text-sm text-slate-100">{s.text}</p>}
        {s.origin === "ask" && <p className="mt-1 text-xs text-amber-200">Written by Ask ARGUS, not read by anyone yet.</p>}
        {s.record && <Link to={`/assets/${s.record.uid}`} className="mt-1 inline-block text-xs text-sky-300 underline">{s.record.key || s.record.name}</Link>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={at === 0} onClick={() => onStop(at - 1)} className={dark}>Back</button>
        <button type="button" disabled={last} onClick={() => onStop(at + 1)} className={dark}>Next</button>
        <button type="button" disabled={last && !playing} aria-pressed={playing} onClick={() => setPlaying(!playing)} className={dark}>{playing ? "Pause" : "Play"}</button>
        {canSpeak() && <button type="button" aria-pressed={aloud} onClick={() => setAloud(!aloud)} className={dark}>{aloud ? "Stop reading" : "Read aloud"}</button>}
        {aloud && <VoiceChoice lang={langOf(`${s.title}. ${s.text}`)} onChange={() => setVoice((n) => n + 1)} className="bg-slate-700 text-white" />}
        {away && onReturn && <button type="button" onClick={onReturn} className={dark}>Return to this stop</button>}
        <button type="button" onClick={onLeave} className={`${dark} ml-auto`}>Leave the tour</button>
      </div>
    </section>
  );
}
