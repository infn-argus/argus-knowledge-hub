import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, beamModelApi } from "../../api/client";
import type { BeamConversionReport, BeamImportReport, BeamModelCheck, BeamModelV2, CanonicalBeamModel } from "../../api/types";
import { downloadJson, EditorV2, emptyModelV2 } from "./BeamModelEditorV2";
import { Tr, tr, trn } from "../../i18n";

/** Bringing beam models into ARGUS (docs/beam-model.md): upload canonical JSON or simulator files — several models
 *  at once, checked before anything is written — or write one here. The editor writes the same argus.beam-model/2
 *  document an import reads, so editing a model is exporting it, changing it and importing it again: its history
 *  stays. */

const download = downloadJson;
export { downloadJson };

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const b = e.body as { detail?: unknown } | undefined;
    const d = b?.detail as { problems?: string[]; models?: BeamModelCheck[] } | string | undefined;
    if (typeof d === "string") return d;
    if (d?.problems) return d.problems.join("; ");
    if (d?.models) return d.models.filter((m) => !m.ok).map((m) => `${m.model ?? `#${m.index + 1}`}: ${m.problems.join("; ")}`).join(" · ");
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export function BeamModelEditorPage() {
  const { modelId } = useParams();
  const [tab, setTab] = useState<"upload" | "edit">(modelId ? "edit" : "upload");
  const existing = useQuery({
    queryKey: ["beam-model-export", modelId],
    queryFn: () => beamModelApi.exportV2(modelId!),
    enabled: !!modelId,
  });
  const [seed, setSeed] = useState<BeamModelV2 | null>(null);
  useEffect(() => {
    if (existing.data) setSeed(existing.data);
  }, [existing.data]);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{modelId ? tr("Edit beam model {modelId}", { modelId }) : tr("New beam model")}</h1>
          <p className="mt-1 text-sm text-slate-500">
            <Tr text="Machine models in the canonical <c>argus.beam-model/2</c> format (v1 files are read too), uploaded as they are or converted from PALS, MAD-X, TFS, Elegant, Bmad, Xsuite and Accelerator Toolbox files. What is along the beam, where, how it is connected, and what it does to or measures from the beam — never the hardware, which is bound to the components afterwards." tags={{ c: (c) => <code>{c}</code> }} />
          </p>
        </div>
        <Link to="/beam-model" className="text-sm text-indigo-700 hover:underline">{tr("← Beam model")}</Link>
      </div>
      {!modelId && (
        <div className="flex rounded border border-slate-300 text-sm w-fit">
          {([["upload", tr("Upload files")], ["edit", tr("Write a model")]] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
                    className={`px-3 py-1.5 ${tab === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50"}`}>{label}</button>
          ))}
        </div>
      )}
      {tab === "upload" && <Upload onEdit={(m) => { setSeed(m); setTab("edit"); }} />}
      {tab === "edit" && (modelId && !seed ? <p className="text-sm text-slate-400">{existing.isError ? errorText(existing.error) : tr("Loading the model…")}</p>
        : <EditorV2 key={seed?.model.id ?? "new"} initial={seed ?? emptyModelV2()} editing={!!modelId} />)}
    </div>
  );
}

// ------------------------------------------------------------------------- upload

interface ConvertOptions { topology: string; keep_markers: boolean; system_kind: string; beamline: string; same_element_suffixes: string }
interface UploadedFile { name: string; models: CanonicalBeamModel[]; error?: string; via?: string; report?: BeamConversionReport }

function Upload({ onEdit }: { onEdit: (m: BeamModelV2) => void }) {
  const qc = useQueryClient();
  const [raw, setRaw] = useState<{ name: string; text: string }[]>([]);
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [opts, setOpts] = useState<ConvertOptions>({ topology: "auto", keep_markers: true, system_kind: "", beamline: "", same_element_suffixes: "" });
  const formats = useQuery({ queryKey: ["beam-formats"], queryFn: beamModelApi.formats });
  const docs = files.flatMap((f) => f.models);
  const check = useQuery({
    queryKey: ["beam-validate", JSON.stringify(docs.map((d) => [d.model?.id, (d as { elements?: unknown[] }).elements?.length,
                                                               (d as { components?: unknown[] }).components?.length]))],
    queryFn: () => beamModelApi.validate(docs),
    enabled: docs.length > 0,
  });
  const run = useMutation({
    mutationFn: () => beamModelApi.importModels(docs),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["beam-systems"] }),
  });
  const reports: BeamImportReport[] = run.data ? ("models" in run.data ? run.data.models : [run.data]) : [];
  const allOk = check.data?.models.every((m) => m.ok);

  const read = async (list: FileList | null) => {
    setRaw(await Promise.all(Array.from(list ?? []).map(async (f) => ({ name: f.name, text: await f.text() }))));
    run.reset();
  };
  // Canonical JSON is read as it is; any other file goes through the converter for its simulator, again
  // whenever the options change. Nothing is written until Import.
  useEffect(() => {
    let live = true;
    void Promise.all(raw.map(async ({ name, text }): Promise<UploadedFile> => {
      if (name.toLowerCase().endsWith(".json")) {
        try {
          const parsed = JSON.parse(text);
          const bundle = parsed?.format === "argus.beam-model-bundle/1" || parsed?.schema_version === "argus.beam-model-bundle/2";
          const models: CanonicalBeamModel[] = Array.isArray(parsed) ? parsed : bundle ? parsed.models : [parsed];
          return { name, models, via: "argus" };
        } catch (e) {
          return { name, models: [], error: e instanceof Error ? tr("not JSON: {message}", { message: e.message }) : tr("not JSON: {e}", { e: String(e) }) };
        }
      }
      try {
        const out = await beamModelApi.convert(name, text, {
          topology: opts.topology, keep_markers: opts.keep_markers, ...(opts.system_kind ? { system_kind: opts.system_kind } : {}),
          ...(opts.beamline ? { beamline: opts.beamline } : {}),
          ...(opts.same_element_suffixes.trim() ? { same_element_suffixes: opts.same_element_suffixes } : {}),
        });
        return { name, models: [out.model], via: out.report.converter, report: out.report };
      } catch (e) {
        return { name, models: [], error: errorText(e) };
      }
    })).then((r) => { if (live) setFiles(r); });
    return () => { live = false; };
  }, [raw, opts]);
  const simulators = raw.some((f) => !f.name.toLowerCase().endsWith(".json"));
  const sequences = [...new Set(files.flatMap((f) => f.report?.sequences ?? []))];

  return (
    <div className="space-y-3 rounded border border-slate-200 bg-white p-4">
      <label className="block text-sm text-slate-700">
        {tr("Model files — ARGUS canonical JSON (one model, or a bundle as exported here) or PALS and simulator files, converted on upload and shown before anything is imported")}
        <input type="file" multiple onChange={(e) => void read(e.target.files)} className="mt-2 block text-sm"
               accept={(formats.data ?? []).flatMap((f) => f.extensions).join(",") || ".json"} />
      </label>
      <p className="text-xs text-slate-500">
        {tr("Read: {value}. The format is described in", { value: (formats.data ?? []).map((f) => f.label).join(" · ") })}{" "}
        <button type="button" className="text-indigo-700 hover:underline"
                onClick={() => void beamModelApi.schema().then((x) => download("argus.beam-model-2.schema.json", x))}>{tr("its JSON Schema")}</button>{" "}
        {tr("and docs/beam-model-format.md.")}
      </p>
      {simulators && (
        <div className="flex flex-wrap items-end gap-3 rounded bg-slate-50 p-2 text-xs">
          <span className="font-medium text-slate-600">{tr("PALS and simulator files:")}</span>
          <label>{tr("Topology")}{" "}
            <select value={opts.topology} onChange={(e) => setOpts({ ...opts, topology: e.target.value })} className="rounded border border-slate-300 px-1 py-0.5">
              <option value="auto">{tr("from the bends (a full turn is a ring)")}</option><option value="closed">{tr("closed (ring)")}</option><option value="open">{tr("open (line)")}</option>
            </select>
          </label>
          <label>{tr("System kind")}{" "}
            <input value={opts.system_kind} placeholder={tr("e.g. Accumulator")} onChange={(e) => setOpts({ ...opts, system_kind: e.target.value })}
                   className="w-36 rounded border border-slate-300 px-1 py-0.5" />
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={opts.keep_markers} onChange={(e) => setOpts({ ...opts, keep_markers: e.target.checked })} />
            {tr("keep markers")}
          </label>
          {sequences.length > 1 && (
            <label>{tr("Sequences")}{" "}
              <select value={opts.beamline} onChange={(e) => setOpts({ ...opts, beamline: e.target.value })} className="rounded border border-slate-300 px-1 py-0.5">
                <option value="">{tr("all, a path each")}</option>
                {sequences.map((s) => <option key={s} value={s}>{tr("only {s}", { s: s.toUpperCase() })}</option>)}
              </select>
            </label>
          )}
          <label title={tr("Name endings that mark one physical element in several configurations: DHPTT001_IN and DHPTT001_OUT become DHPTT001, each path keeping its own values.")}>
            {tr("Same element, name endings")}{" "}
            <input value={opts.same_element_suffixes} placeholder={tr("e.g. _IN, _OUT")} onChange={(e) => setOpts({ ...opts, same_element_suffixes: e.target.value })}
                   className="w-28 rounded border border-slate-300 px-1 py-0.5" />
          </label>
        </div>
      )}
      {files.some((f) => f.error) && (
        <ul className="text-sm text-rose-700">{files.filter((f) => f.error).map((f) => <li key={f.name}>{f.name}: {f.error}</li>)}</ul>
      )}
      {files.some((f) => f.report) && (
        <ul className="space-y-0.5 text-xs text-slate-600">
          {files.filter((f) => f.report).map((f) => (
            <li key={f.name}>
              {f.report!.from_argus ? <><span className="font-medium">{f.name}</span>{" "}{tr("read as PALS: {elements} elements", { elements: f.report!.elements })}</> : f.report!.paths ? <Tr text={"<s/> read as {via}: {elements} elements, placed {placements} times on {n} paths"} values={{ via: f.via, elements: f.report!.elements, placements: f.report!.placements, n: f.report!.paths.length }} tags={{ s: () => <span className="font-medium">{f.name}</span> }} /> : f.report!.ring ? <Tr text={"<s/> read as {via}: {elements} elements, a ring (bends total {value}°, layout closes within {survey_closure_m} m)"} values={{ via: f.via, elements: f.report!.elements, value: (f.report!.total_bend * 180 / Math.PI).toFixed(1), survey_closure_m: f.report!.survey_closure_m?.toFixed(3) }} tags={{ s: () => <span className="font-medium">{f.name}</span> }} /> : <Tr text={"<s/> read as {via}: {elements} elements, a line"} values={{ via: f.via, elements: f.report!.elements }} tags={{ s: () => <span className="font-medium">{f.name}</span> }} />}
              {f.report!.chosen && f.report!.sequences ? <span className="text-amber-700">{" · "}{tr("only {chosen} of {n} sequences", { chosen: f.report!.chosen.toUpperCase(), n: f.report!.sequences.length })}</span> : null}
              {f.report!.conflicts?.length ? <span className="text-rose-700">{" · "}{tr("{n} name(s) with two types, the first stays: {value}", { n: f.report!.conflicts.length, value: f.report!.conflicts.slice(0, 5).map((c) => `${c.component} (${c.kept}, ${c.also})`).join("; ") })}</span> : null}
              {f.report!.differs?.length ? <span className="text-amber-700">{" · "}{tr("{n} element(s) with different values per path: {value}", { n: new Set(f.report!.differs.map((d) => d.component)).size, value: [...new Set(f.report!.differs.map((d) => d.component))].slice(0, 8).join(", ") })}</span> : null}
              {f.report!.variables || f.report!.controllers ? <span>{" · "}{tr("kept live: variables {variables}, controllers {controllers}", { variables: f.report!.variables ?? 0, controllers: f.report!.controllers ?? 0 })}</span> : null}
              {f.report!.from_argus ? <span className="text-emerald-700">{" · "}{f.report!.changed ? trn(f.report!.changed, "written by ARGUS, {n} change since", "written by ARGUS, {n} changes since") : tr("written by ARGUS, unchanged")}</span> : null}
              {f.report!.changes?.length ? <ul className="list-disc pl-5">{f.report!.changes.slice(0, 20).map((x) => <li key={x}>{x}</li>)}{f.report!.changes.length > 20 && <li>…</li>}</ul> : null}
              {f.report!.notes?.length ? <ul className="list-disc pl-5 text-amber-700">{f.report!.notes.map((x) => <li key={x}>{x}</li>)}</ul> : null}
              {f.report!.not_executed?.length ? <span className="text-amber-700">{" · "}{tr("not executed: {not_executed}", { not_executed: f.report!.not_executed.join("; ") })}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {check.data && (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-slate-500"><th>{tr("Model")}</th><th>{tr("Systems")}</th><th>{tr("Paths")}</th><th>{tr("Components")}</th><th>{tr("Datasets")}</th><th>{tr("Check")}</th><th /></tr></thead>
          <tbody>
            {check.data.models.map((m) => (
              <tr key={m.index} className="border-t border-slate-100 align-top">
                <td className="py-1 font-medium">{m.model ?? `#${m.index + 1}`}</td>
                <td>{m.summary?.systems ?? "—"}</td><td>{m.summary?.paths ?? "—"}</td>
                <td>{m.summary?.elements ?? "—"}</td><td>{m.summary?.datasets ?? "—"}</td>
                <td className={m.ok ? "text-emerald-700" : "text-rose-700"}>
                  {m.ok ? m.levels ? m.format === "1" ? tr("ok · {levels} · v1, upgraded", { levels: m.levels.join(", ") }) : tr("ok · {levels}", { levels: m.levels.join(", ") }) : m.format === "1" ? tr("ok · v1, upgraded") : tr("ok") : m.problems.join("; ")}
                  {(m.warnings ?? []).length > 0 && <div className="text-xs text-amber-700">{tr("{n} warning(s): {value}", { n: m.warnings!.length, value: m.warnings!.slice(0, 2).join("; ") })}</div>}
                </td>
                <td>
                  <button type="button" onClick={() => void beamModelApi.upgrade(docs[m.index]).then(onEdit)}
                          className="text-xs text-indigo-700 hover:underline">{tr("open in editor")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {docs.length > 0 && (
        <div className="flex items-center gap-3">
          <button type="button" disabled={!allOk || run.isPending || reports.length > 0} onClick={() => run.mutate()}
                  className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:bg-slate-300">
            {run.isPending ? tr("Importing…") : trn(docs.length, "Import {n} model", "Import {n} models")}
          </button>
          {!allOk && check.data && <span className="text-xs text-slate-500">{tr("All must pass: nothing is imported while one fails.")}</span>}
          {run.isError && <span className="text-sm text-rose-700">{errorText(run.error)}</span>}
        </div>
      )}
      <ImportReports reports={reports} />
    </div>
  );
}

export function ImportReports({ reports }: { reports: BeamImportReport[] }) {
  if (!reports.length) return null;
  return (
    <div className="rounded bg-emerald-50 p-3 text-sm text-emerald-900">
      {reports.map((r) => (
        <div key={r.model}>
          <b>{r.model}</b>: {r.state === "published"
            ? <>{tr("{state} — {elements} elements, {values} dataset values", { state: r.state, elements: r.elements, values: r.values })}</>
            : <span className="text-amber-800"><Tr text={"not applied yet — it removes records that need a person's approval, so nothing has changed. <a>Approve it under To check</a>, then import again."} tags={{ a: (c) => <Link to="/review" className="underline">{c}</Link> }} /></span>}
          {r.awaiting_policy && <span className="text-amber-800">{" · "}{tr("waiting for the authority policy to cover this source")}</span>}
        </div>
      ))}
      <Link to="/beam-model" className="mt-1 inline-block text-indigo-700 hover:underline">{tr("Open the beam model →")}</Link>
    </div>
  );
}

// The editor itself is BeamModelEditorV2.tsx (argus.beam-model/2).
