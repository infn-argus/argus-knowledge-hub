import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, geometryApi, type GeometrySize, type SizeLevel } from "../api/client";

type Scope = "asset" | "product_model";
const MEASURES = [["w", "Width"], ["h", "Height"], ["d", "Depth"], ["bottom", "Underside above the floor"]] as const;

const cm = (m: number | null | undefined) => (m == null ? "" : String(Math.round(m * 1000) / 10));
/** Centimetres as typed ("60", "60,5") in metres; null when left empty, NaN when it is not a number. */
const metres = (text: string) => (text.trim() ? Number(text.trim().replace(",", ".")) / 100 : null);
const said = (s: GeometrySize) => [[s.w, s.h, s.d].some((x) => x != null) &&
  `${[s.w, s.h, s.d].map((x) => (x == null ? "?" : cm(x))).join(" × ")} cm (width × height × depth)`,
  s.bottom != null && `${cm(s.bottom)} cm above the floor`].filter(Boolean).join(", ") || "Colour only";

/** The real size a record is drawn with in 3D: its own, or its product model's, which every unit of that model has. */
export function SizeCard({ uid }: { uid: string }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["asset-size", uid], queryFn: () => geometryApi.size(uid), retry: false });
  const [editing, setEditing] = useState<Scope | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const done = (data: Awaited<ReturnType<typeof geometryApi.size>>) => {
    queryClient.setQueryData(["asset-size", uid], data);
    queryClient.invalidateQueries({ queryKey: ["asset-size"] });      // other units of the same model
    queryClient.invalidateQueries({ queryKey: ["plan-scene3d"] });
    setEditing(null);
  };
  const save = useMutation({ mutationFn: (scope: Scope) => geometryApi.setSize(uid, {
    scope, ...Object.fromEntries(MEASURES.map(([k]) => [k, metres(form[k] ?? "")])),
    colour: form.colour || null, source: form.source?.trim() || null }), onSuccess: done });
  const remove = useMutation({ mutationFn: (scope: Scope) => geometryApi.removeSize(uid, scope), onSuccess: done });
  if (!q.data?.sizable) return null;
  const levels = ([["asset", q.data.asset, "This record"], ["product_model", q.data.product_model, "Every unit of"]] as [Scope, SizeLevel | null, string][])
    .filter((x): x is [Scope, SizeLevel, string] => !!x[1]);
  // For what a plan shows, and for product models: a size on anything else would be drawn nowhere.
  if (!q.data.placed && q.data.asset && !levels.some(([, l]) => l.size)) return null;
  if (!levels.some(([, l]) => l.size || l.may_edit)) return null;
  const wrong = MEASURES.some(([k]) => { const m = metres(form[k] ?? ""); return m != null && !(k === "bottom" ? m >= 0 && m <= 100 : m > 0.001 && m <= 100); });
  const empty = !form.colour && MEASURES.every(([k]) => !form[k]?.trim());
  const start = (scope: Scope, s: GeometrySize | null) => {
    save.reset();
    setForm({ w: cm(s?.w), h: cm(s?.h), d: cm(s?.d), bottom: cm(s?.bottom), colour: s?.colour ?? "", source: s?.source ?? "" });
    setEditing(scope);
  };
  const failed = save.error ?? remove.error;
  const detail = failed instanceof ApiError ? (failed.body as { detail?: unknown })?.detail : null;

  return (
    <section aria-label="Size in 3D" className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Size in 3D</h2>
        <p className="text-xs text-slate-500">Without a size it is drawn with a usual one for its type.</p>
      </div>
      {levels.map(([scope, l, label]) => (
        <div key={scope} className="text-sm">
          <p className="text-slate-700">{label}{scope === "product_model" && <> <b>{l.name}</b></>}: {l.size ? said(l.size) : "no size given"}
            {l.size?.source && <span className="text-xs text-slate-500"> · from {l.size.source}</span>}</p>
          {editing === scope ? (
            <form className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); save.mutate(scope); }}>
              {MEASURES.map(([k, name]) => (
                <label key={k} className="flex flex-col gap-0.5 text-slate-600">{name} (cm)
                  <input inputMode="decimal" value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                         className="rounded border border-slate-300 px-2 py-1 text-sm" /></label>
              ))}
              <label className="flex flex-col gap-0.5 text-slate-600 sm:col-span-3 col-span-2">Where the measures come from
                <input value={form.source ?? ""} maxLength={300} placeholder="Datasheet, measured on site…" onChange={(e) => setForm({ ...form, source: e.target.value })}
                       className="rounded border border-slate-300 px-2 py-1 text-sm" /></label>
              <div className="flex items-end gap-2 text-slate-600">
                <label className="flex flex-col gap-0.5">Colour
                  <input type="color" value={form.colour || "#94a3b8"} onChange={(e) => setForm({ ...form, colour: e.target.value })} className="h-8 w-10" /></label>
                {form.colour ? <button type="button" className="pb-2 underline" onClick={() => setForm({ ...form, colour: "" })}>Usual colour</button>
                  : <span className="pb-2">usual</span>}
              </div>
              <div className="col-span-2 flex items-center gap-3 sm:col-span-4">
                <button type="submit" disabled={save.isPending || wrong || empty} className="rounded bg-slate-900 px-2 py-1 text-white disabled:opacity-50">{save.isPending ? "Saving…" : "Save"}</button>
                <button type="button" onClick={() => setEditing(null)} className="text-slate-600 underline">Cancel</button>
                {wrong && <span className="text-red-700">Measures are numbers in centimetres, up to 100 m.</span>}
              </div>
            </form>
          ) : l.may_edit && (
            <div className="mt-1 flex gap-3 text-xs">
              <button type="button" onClick={() => start(scope, l.size)} className="text-indigo-700 underline">{l.size ? "Change" : "Give its size"}</button>
              {l.size && <button type="button" disabled={remove.isPending} onClick={() => remove.mutate(scope)} className="text-slate-600 underline">Use the usual size</button>}
            </div>
          )}
        </div>
      ))}
      {failed && <p role="alert" className="text-xs text-red-700">{typeof detail === "string" ? detail : "It could not be saved."}</p>}
    </section>
  );
}
