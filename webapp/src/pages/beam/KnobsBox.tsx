import { useState } from "react";
import { beamModelApi } from "../../api/client";
import type { BeamEvaluation, BeamModelV2, V2Control, V2Controller, V2Variable } from "../../api/types";
import { tr, trn } from "../../i18n";
import { Box, Cell, Icon, Small, errorText } from "./BeamModelEditorV2";

type Update = (fn: (d: BeamModelV2) => void) => void;

/** Every formula in the model, rewritten: values', variables', controllers'. */
export function inFormulas(d: BeamModelV2, fn: (f: string) => string) {
  const bag = (o: { expressions?: unknown; [k: string]: unknown }) => {
    const e = o.expressions as Record<string, string> | undefined;
    if (e) for (const k of Object.keys(e)) e[k] = fn(e[k]);
  };
  d.components.forEach(bag);
  (d.definitions ?? []).forEach(bag);
  (d.datasets ?? []).forEach((ds) => Object.values(ds.values ?? {}).forEach(bag));
  (d.variables ?? []).forEach((v) => { if (v.expression) v.expression = fn(v.expression); });
  (d.controllers ?? []).forEach((c) => {
    (c.variables ?? []).forEach((v) => { if (v.expression) v.expression = fn(v.expression); });
    (c.controls ?? []).forEach((x) => { x.expression = fn(x.expression); });
  });
}

/** A variable's name inside formulas; a component's (`name>k1`) stays. */
export function renameVariable(d: BeamModelV2, old: string, name: string) {
  d.variables!.find((v) => v.id === old)!.id = name;
  const word = new RegExp(`"[^"]*"|[A-Za-z_][\\w.$]*(?:#\\d+)?>?`, "g");
  inFormulas(d, (f) => f.replace(word, (w) => (w === old ? name : w)));
}

const NAME = /^[A-Za-z_][\w.$]*$/;
const free = (taken: string[], base: string) => {
  let n = 1;
  while (taken.includes(`${base}${n}`)) n++;
  return `${base}${n}`;
};

/** The numbers values may be formulas of, and the knobs that drive several values together. Changing one works
 *  the whole model out again (on the server, nothing is saved) and says which values moved. */
export function KnobsBox({ doc, update, replace }: { doc: BeamModelV2; update: Update; replace: (d: BeamModelV2) => void }) {
  const [last, setLast] = useState<BeamEvaluation | null>(null);
  const [error, setError] = useState("");
  const variables = doc.variables ?? [];
  const controllers = doc.controllers ?? [];
  const work = async (model: BeamModelV2, settings: Record<string, number> = {}) => {
    setError("");
    try {
      const out = await beamModelApi.evaluate(model, settings);
      replace(out.model);
      setLast(out);
    } catch (e) {
      setError(errorText(e));
    }
  };
  /** A formula changed: take it, then work everything out. */
  const changed = (fn: (d: BeamModelV2) => void) => {
    const next = JSON.parse(JSON.stringify(doc)) as BeamModelV2;
    fn(next);
    replace(next);
    void work(next);
  };
  const set = (name: string, raw: string) => { const n = Number(raw); if (raw.trim() && !Number.isNaN(n)) void work(doc, { [name]: n }); };

  return (
    <Box title={tr("Variables and controllers")} action={
      <span className="flex gap-1">
        {(variables.length > 0 || controllers.length > 0) && <Small onClick={() => void work(doc)}>{tr("Work out the values")}</Small>}
        <Small onClick={() => update((d) => { (d.variables ??= []).push({ id: free(variables.map((v) => v.id), "var"), value: 0 }); })}>{tr("+ variable")}</Small>
        <Small onClick={() => update((d) => { (d.controllers ??= []).push({ id: free(controllers.map((c) => c.id), "knob"), type: "absolute", variables: [{ id: "value", value: 0 }], controls: [] }); })}>{tr("+ controller")}</Small>
      </span>}>
      {!variables.length && !controllers.length && (
        <p className="text-xs text-slate-400">
          {tr("None. A variable is a number that values can be formulas of; a controller drives several values at once, like a power supply or an orbit bump.")}
        </p>
      )}
      {variables.length > 0 && (
        <table className="w-full text-xs">
          <thead><tr className="text-left text-slate-500"><th>{tr("Variable")}</th><th>{tr("Value")}</th><th>{tr("Formula")}</th><th>{tr("Constant")}</th><th>{tr("Unit")}</th><th>{tr("Description")}</th><th /></tr></thead>
          <tbody>
            {variables.map((v, i) => (
              <tr key={v.id} className="border-t border-slate-100">
                <td><Cell mono value={v.id} onCommit={(x) => { const n = x.trim(); if (NAME.test(n) && !variables.some((o) => o.id === n)) update((d) => renameVariable(d, v.id, n)); }} /></td>
                <td><Cell narrow value={String(v.value ?? "")} onCommit={(x) => set(v.id, x)} /></td>
                <td><Cell mono value={v.expression ?? ""} placeholder={tr("e.g. {example}", { example: "2 * kq" })} onCommit={(x) => changed((d) => { const o = d.variables![i]; if (x.trim()) o.expression = x.trim(); else delete o.expression; })} /></td>
                <td><input type="checkbox" aria-label={tr("Constant")} checked={!!v.constant} onChange={(e) => update((d) => { const o = d.variables![i]; if (e.target.checked) o.constant = true; else delete o.constant; })} /></td>
                <td><Cell narrow value={v.unit ?? ""} onCommit={(x) => update((d) => put(d.variables![i], "unit", x))} /></td>
                <td><Cell value={v.description ?? ""} onCommit={(x) => update((d) => put(d.variables![i], "description", x))} /></td>
                <td><Icon title={tr("remove")} onClick={() => update((d) => { d.variables!.splice(i, 1); if (!d.variables!.length) delete d.variables; })}>✕</Icon></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {controllers.map((c, i) => (
        <ControllerCard key={c.id} doc={doc} c={c} set={set}
                        edit={(fn) => update((d) => fn(d.controllers![i]))} changed={(fn) => changed((d) => fn(d.controllers![i]))}
                        rename={(id) => { if (NAME.test(id) && !controllers.some((o) => o.id === id)) update((d) => {
                          d.controllers![i].id = id;
                          d.controllers!.forEach((o) => (o.controls ?? []).forEach((x) => { if (x.controller === c.id) x.controller = id; }));
                        }); }}
                        remove={() => update((d) => { d.controllers!.splice(i, 1); if (!d.controllers!.length) delete d.controllers; })} />
      ))}
      {error && <p className="mt-2 text-xs text-rose-700">{error}</p>}
      {last && (
        <div className="mt-2 text-xs" role="status">
          {last.problems.length > 0 && <ul className="list-disc pl-5 text-rose-700">{last.problems.slice(0, 8).map((p) => <li key={p}>{p}</li>)}</ul>}
          {last.changes.length === 0 ? !last.problems.length && <p className="text-slate-500">{tr("No value of the model changed.")}</p> : (
            <>
              <p className="text-slate-600">{trn(last.changes.length, "{n} value changed (not saved yet):", "{n} values changed (not saved yet):")}</p>
              <ul className="font-mono text-slate-600">
                {last.changes.slice(0, 12).map((x, i) => <li key={i}>{x.component} {x.parameter}: {short(x.before)} → {short(x.after)}</li>)}
                {last.changes.length > 12 && <li>…</li>}
              </ul>
            </>
          )}
        </div>
      )}
    </Box>
  );
}

function put(o: V2Variable, key: "unit" | "description", raw: string) {
  if (raw.trim()) o[key] = raw.trim(); else delete o[key];
}

function short(x: unknown): string {
  return typeof x === "number" ? String(Number(x.toPrecision(7))) : x === null || x === undefined ? "—" : String(x);
}

function ControllerCard({ doc, c, set, edit, changed, rename, remove }: {
  doc: BeamModelV2; c: V2Controller; set: (name: string, raw: string) => void; edit: (fn: (c: V2Controller) => void) => void;
  changed: (fn: (c: V2Controller) => void) => void; rename: (id: string) => void; remove: () => void;
}) {
  const controls = c.controls ?? [];
  const target = (x: V2Control) => (x.controller ? `>${x.controller}` : x.component ?? "");
  return (
    <div className="mt-3 rounded border border-slate-200 p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-600">{tr("Controller")}</span>
        <span className="w-36"><Cell mono value={c.id} onCommit={(x) => rename(x.trim())} /></span>
        <select value={c.type ?? "absolute"} aria-label={tr("What it does")} className="rounded border border-slate-300 px-1 py-0.5"
                onChange={(e) => changed((k) => { k.type = e.target.value as "absolute" | "relative"; })}>
          <option value="absolute">{tr("sets the values")}</option><option value="relative">{tr("adds to the values")}</option>
        </select>
        {(c.variables ?? []).map((v) => (
          <span key={v.id} className="flex items-center gap-1"><span className="font-mono text-slate-500">{v.id} =</span>
            <Cell narrow value={String(v.value ?? "")} onCommit={(x) => set(`${c.id}>${v.id}`, x)} /></span>
        ))}
        <Small onClick={() => edit((k) => { (k.variables ??= []).push({ id: free(k.variables.map((v) => v.id), "v"), value: 0 }); })}>{tr("+ variable")}</Small>
        <Icon title={tr("remove")} onClick={remove}>✕</Icon>
      </div>
      <table className="mt-1 w-full">
        <thead><tr className="text-left text-slate-500"><th>{tr("Drives")}</th><th>{tr("Parameter")}</th><th>{tr("Formula")}</th><th /></tr></thead>
        <tbody>
          {controls.map((x, i) => (
            <tr key={i} className="border-t border-slate-100">
              <td>
                <select value={target(x)} aria-label={tr("Drives")} className="max-w-40 rounded border border-slate-300 px-1 py-0.5"
                        onChange={(e) => changed((k) => {
                          const y = k.controls![i];
                          delete y.component; delete y.controller; delete y.dataset;
                          if (e.target.value.startsWith(">")) y.controller = e.target.value.slice(1); else y.component = e.target.value;
                        })}>
                  {doc.components.map((o) => <option key={o.id} value={o.id}>{o.id}</option>)}
                  {(doc.controllers ?? []).filter((o) => o.id !== c.id).map((o) => <option key={`>${o.id}`} value={`>${o.id}`}>{tr("controller {id}", { id: o.id })}</option>)}
                </select>
              </td>
              <td><Cell mono value={x.parameter} onCommit={(v) => { if (v.trim()) changed((k) => { k.controls![i].parameter = v.trim(); }); }} /></td>
              <td><Cell mono value={x.expression} onCommit={(v) => { if (v.trim()) changed((k) => { k.controls![i].expression = v.trim(); }); }} /></td>
              <td><Icon title={tr("remove")} onClick={() => changed((k) => { k.controls!.splice(i, 1); })}>✕</Icon></td>
            </tr>
          ))}
        </tbody>
      </table>
      {doc.components.length > 0 && <Small onClick={() => edit((k) => {
        (k.controls ??= []).push({ component: doc.components[0].id, parameter: "k1", expression: k.variables?.[0]?.id ?? "0" });
      })}>{tr("+ value it drives")}</Small>}
    </div>
  );
}
