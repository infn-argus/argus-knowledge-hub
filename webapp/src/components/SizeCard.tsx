import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, geometryApi, type GeometrySize, type ModelCheck, type ModelUnit, type SizeLevel } from "../api/client";
import { locale, msg, tr } from "../i18n";

type Scope = "asset" | "product_model";
const MEASURES = [["w", msg("Width")], ["h", msg("Height")], ["d", msg("Depth")], ["bottom", msg("Underside above the floor")]] as const;

const cm = (m: number | null | undefined) => (m == null ? "" : String(Math.round(m * 1000) / 10));
/** Centimetres as typed ("60", "60,5") in metres; null when left empty, NaN when it is not a number. */
const metres = (text: string) => (text.trim() ? Number(text.trim().replace(",", ".")) / 100 : null);
const said = (s: GeometrySize) => [[s.w, s.h, s.d].some((x) => x != null) &&
  tr("{size} cm (width × height × depth)", { size: [s.w, s.h, s.d].map((x) => (x == null ? "?" : cm(x))).join(" × ") }),
  s.bottom != null && tr("{n} cm above the floor", { n: cm(s.bottom) })].filter(Boolean).join(", ") || tr("Colour only");

const PER: Record<ModelUnit, number> = { m: 100, cm: 1, mm: 0.1, in: 2.54 };
const UNITS: [ModelUnit, string][] = [["m", msg("metres")], ["cm", msg("centimetres")], ["mm", msg("millimetres")], ["in", msg("inches")]];
const said3 = (x: number[]) => tr("{size} cm (width × height × depth)", { size: x.map((n) => Math.round(n * 10) / 10).join(" × ") });

/** Choosing a GLB: read by the server first, so that its size and the way it faces are settled before it is used. */
function ModelForm({ uid, scope, onDone, onCancel }: { uid: string; scope: Scope; onCancel: () => void;
                                                      onDone: (data: Awaited<ReturnType<typeof geometryApi.size>>) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [unit, setUnit] = useState<ModelUnit>("m");
  const [turn, setTurn] = useState(0);
  const check = useMutation({ mutationFn: (f: File) => geometryApi.checkModel(uid, scope, f), onSuccess: (c: ModelCheck) => setUnit(c.unit) });
  const save = useMutation({ mutationFn: (f: File) => geometryApi.setModel(uid, scope, f, unit, turn), onSuccess: onDone });
  const c = check.data;
  const size = c && c.size.map((x) => x * PER[unit]);
  const failed = check.error ?? save.error;
  const detail = failed instanceof ApiError ? (failed.body as { detail?: unknown })?.detail : null;
  return (
    <form className="mt-2 space-y-2 text-xs text-slate-600" onSubmit={(e) => { e.preventDefault(); if (file && c) save.mutate(file); }}>
      <label className="block">{tr("3D model (.glb, up to 25 MB)")}
        <input type="file" accept=".glb,model/gltf-binary" className="mt-1 block text-sm"
               onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); save.reset(); check.reset(); setTurn(0); if (f) check.mutate(f); }} /></label>
      {check.isPending && <p>{tr("Reading it…")}</p>}
      {c && size && (
        <>
          <p className="text-sm text-slate-700">{tr("It measures {size}, {n} triangles.", { size: said3(turn % 2 ? [size[2], size[1], size[0]] : size), n: c.triangles.toLocaleString(locale()) })}</p>
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-0.5">{tr("Drawn in")}
              <select value={unit} onChange={(e) => setUnit(e.target.value as ModelUnit)} className="rounded border border-slate-300 px-2 py-1 text-sm">
                {UNITS.map(([u, name]) => <option key={u} value={u}>{tr(name)}</option>)}</select></label>
            <label className="flex flex-col gap-0.5">{tr("Turned")}
              <select value={turn} onChange={(e) => setTurn(Number(e.target.value))} className="rounded border border-slate-300 px-2 py-1 text-sm">
                {[[tr("as in the file"), 0], [tr("a quarter left"), 1], [tr("back to front"), 2], [tr("a quarter right"), 3]].map(([name, n]) => <option key={n} value={n}>{name}</option>)}</select></label>
          </div>
        </>
      )}
      {failed && <p role="alert" className="text-red-700">{typeof detail === "string" ? detail : tr("It could not be read.")}</p>}
      <div className="flex gap-3">
        <button type="submit" disabled={!file || !c || save.isPending} className="rounded bg-slate-900 px-2 py-1 text-white disabled:opacity-50">{save.isPending ? tr("Saving…") : tr("Use this model")}</button>
        <button type="button" onClick={onCancel} className="text-slate-600 underline">{tr("Cancel")}</button>
      </div>
    </form>
  );
}

/** The real size a record is drawn with in 3D: its own, or its product model's, which every unit of that model has. */
export function SizeCard({ uid }: { uid: string }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["asset-size", uid], queryFn: () => geometryApi.size(uid), retry: false });
  const [editing, setEditing] = useState<Scope | null>(null);
  const [choosing, setChoosing] = useState<Scope | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const done = (data: Awaited<ReturnType<typeof geometryApi.size>>) => {
    queryClient.setQueryData(["asset-size", uid], data);
    queryClient.invalidateQueries({ queryKey: ["asset-size"] });      // other units of the same model
    queryClient.invalidateQueries({ queryKey: ["plan-scene3d"] });
    setEditing(null);
    setChoosing(null);
  };
  const removeModel = useMutation({ mutationFn: (scope: Scope) => geometryApi.removeModel(uid, scope), onSuccess: done });
  const save = useMutation({ mutationFn: (scope: Scope) => geometryApi.setSize(uid, {
    scope, ...Object.fromEntries(MEASURES.map(([k]) => [k, metres(form[k] ?? "")])),
    colour: form.colour || null, source: form.source?.trim() || null }), onSuccess: done });
  const remove = useMutation({ mutationFn: (scope: Scope) => geometryApi.removeSize(uid, scope), onSuccess: done });
  if (!q.data?.sizable) return null;
  const levels = ([["asset", q.data.asset, tr("This record")], ["product_model", q.data.product_model, tr("Every unit of")]] as [Scope, SizeLevel | null, string][])
    .filter((x): x is [Scope, SizeLevel, string] => !!x[1]);
  // For what a plan shows, and for product models: a size on anything else would be drawn nowhere.
  if (!q.data.placed && q.data.asset && !levels.some(([, l]) => l.size || l.model)) return null;
  if (!levels.some(([, l]) => l.size || l.model || l.may_edit)) return null;
  const wrong = MEASURES.some(([k]) => { const m = metres(form[k] ?? ""); return m != null && !(k === "bottom" ? m >= 0 && m <= 100 : m > 0.001 && m <= 100); });
  const empty = !form.colour && MEASURES.every(([k]) => !form[k]?.trim());
  const start = (scope: Scope, s: GeometrySize | null) => {
    save.reset();
    setForm({ w: cm(s?.w), h: cm(s?.h), d: cm(s?.d), bottom: cm(s?.bottom), colour: s?.colour ?? "", source: s?.source ?? "" });
    setChoosing(null);
    setEditing(scope);
  };
  const failed = save.error ?? remove.error ?? removeModel.error;
  const detail = failed instanceof ApiError ? (failed.body as { detail?: unknown })?.detail : null;

  return (
    <section aria-label={tr("Size in 3D")} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-900">{tr("Size in 3D")}</h2>
        <p className="text-xs text-slate-500">{tr("Without a size it is drawn with a usual one for its type.")}</p>
      </div>
      {levels.map(([scope, l, label]) => (
        <div key={scope} className="text-sm">
          <p className="text-slate-700">{label}{scope === "product_model" && <> <b>{l.name}</b></>}: {l.size ? said(l.size) : tr("no size given")}
            {l.size?.source && <span className="text-xs text-slate-500">{tr("· from {source}", { source: l.size.source })}</span>}</p>
          {l.model && <p className="text-xs text-slate-500">{tr("Drawn with the model {name}, {value} of its own.", { name: l.model.name, value: said3([l.model.w * 100, l.model.h * 100, l.model.d * 100]) })}</p>}
          {choosing === scope ? <ModelForm uid={uid} scope={scope} onDone={done} onCancel={() => setChoosing(null)} /> : editing === scope ? (
            <form className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); save.mutate(scope); }}>
              {MEASURES.map(([k, name]) => (
                <label key={k} className="flex flex-col gap-0.5 text-slate-600">{tr("{name} (cm)", { name: tr(name) })}
                  <input inputMode="decimal" value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                         className="rounded border border-slate-300 px-2 py-1 text-sm" /></label>
              ))}
              <label className="flex flex-col gap-0.5 text-slate-600 sm:col-span-3 col-span-2">{tr("Where the measures come from")}
                <input value={form.source ?? ""} maxLength={300} placeholder={tr("Datasheet, measured on site…")} onChange={(e) => setForm({ ...form, source: e.target.value })}
                       className="rounded border border-slate-300 px-2 py-1 text-sm" /></label>
              <div className="flex items-end gap-2 text-slate-600">
                <label className="flex flex-col gap-0.5">{tr("Colour")}
                  <input type="color" value={form.colour || "#94a3b8"} onChange={(e) => setForm({ ...form, colour: e.target.value })} className="h-8 w-10" /></label>
                {form.colour ? <button type="button" className="pb-2 underline" onClick={() => setForm({ ...form, colour: "" })}>{tr("Usual colour")}</button>
                  : <span className="pb-2">{tr("usual")}</span>}
              </div>
              <div className="col-span-2 flex items-center gap-3 sm:col-span-4">
                <button type="submit" disabled={save.isPending || wrong || empty} className="rounded bg-slate-900 px-2 py-1 text-white disabled:opacity-50">{save.isPending ? tr("Saving…") : tr("Save")}</button>
                <button type="button" onClick={() => setEditing(null)} className="text-slate-600 underline">{tr("Cancel")}</button>
                {wrong && <span className="text-red-700">{tr("Measures are numbers in centimetres, up to 100 m.")}</span>}
              </div>
            </form>
          ) : l.may_edit && (
            <div className="mt-1 flex flex-wrap gap-3 text-xs">
              <button type="button" onClick={() => start(scope, l.size)} className="text-indigo-700 underline">{l.size ? tr("Change") : tr("Give its size")}</button>
              {l.size && <button type="button" disabled={remove.isPending} onClick={() => remove.mutate(scope)} className="text-slate-600 underline">{tr("Use the usual size")}</button>}
              <button type="button" onClick={() => { setEditing(null); setChoosing(scope); }} className="text-indigo-700 underline">{l.model ? tr("Change its 3D model") : tr("Upload a 3D model")}</button>
              {l.model && <button type="button" disabled={removeModel.isPending} onClick={() => removeModel.mutate(scope)} className="text-slate-600 underline">{tr("Use the usual drawing")}</button>}
            </div>
          )}
        </div>
      ))}
      {failed && <p role="alert" className="text-xs text-red-700">{typeof detail === "string" ? detail : tr("It could not be saved.")}</p>}
    </section>
  );
}
