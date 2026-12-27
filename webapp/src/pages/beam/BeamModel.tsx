import { ask } from "../../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { LayoutView, LineView, place } from "./LatticeViews";
// three.js only when the 3D view is opened.
const Lattice3DView = lazy(() => import("./Lattice3DView"));
import { Link, useSearchParams } from "react-router-dom";
import { beamModelApi } from "../../api/client";
import { downloadJson } from "./BeamModelEditor";
import { PalsExport } from "./PalsExport";
import type { BeamElementContext, BeamNode, BeamPathGraph, BeamRecord } from "../../api/types";
import { Tr, builtIn, ticketState, tr, word } from "../../i18n";

/** The beam model (docs/beam-model.md): a path drawn as the machine is laid out, or unrolled along `s`, with
 *  its branches as edges; and, for a selected position, both what the physics model says and what the facility
 *  knows behind it — hardware installed and its history, power, controls (signal identities, never values),
 *  documentation and tickets. ARGUS is not the viewer of record: this page shows what the API gives one. */

export function BeamModelPage() {
  const [params, setParams] = useSearchParams();
  const systems = useQuery({ queryKey: ["beam-systems"], queryFn: beamModelApi.systems });
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: beamModelApi.removeModel,
    onSuccess: () => {
      setParams({});
      void queryClient.invalidateQueries({ queryKey: ["beam-systems"] });
    },
  });
  // The first system's main path (its largest) when none is chosen: the ring, not its extraction line.
  const pathUid = params.get("path") ?? mainPath(systems.data?.[0]?.paths ?? []) ?? null;
  const [dataset, setDataset] = useState<string | null>(null);
  const [pals, setPals] = useState<string | null>(null);          // the model being written as PALS
  const [view, setView] = useState<"layout" | "unrolled" | "3d">("layout");
  const selected = params.get("element");

  const graph = useQuery({
    queryKey: ["beam-graph", pathUid, dataset],
    queryFn: () => beamModelApi.pathGraph(pathUid!, dataset),
    enabled: !!pathUid,
  });
  const datasets = useQuery({
    queryKey: ["beam-datasets", pathUid],
    queryFn: () => beamModelApi.datasets(pathUid!),
    enabled: !!pathUid,
  });
  const context = useQuery({
    queryKey: ["beam-context", selected, dataset],
    queryFn: () => beamModelApi.context(selected!, dataset),
    enabled: !!selected,
  });

  // Laid out from the dataset's geometry, or the survey of its lengths and bends; never from some elements only.
  const placed = useMemo(() => (graph.data ? place(graph.data) : null), [graph.data]);
  const hasLayout = !!placed;
  useEffect(() => {
    setView(hasLayout ? "layout" : "unrolled");
  }, [pathUid, hasLayout]);
  useEffect(() => setDataset(null), [pathUid]);

  const go = (path: string | null, element?: string | null) => {
    const next: Record<string, string> = {};
    if (path) next.path = path;
    if (element) next.element = element;
    setParams(next);
  };

  return (
    // On a phone the panels stack: side by side, the element panel was squeezed off the right edge.
    <div className="-m-6 flex h-[calc(100vh-3.5rem)] min-h-0 flex-col md:flex-row">
      <aside className="max-h-[35%] w-full shrink-0 overflow-y-auto border-b border-slate-200 bg-white p-3 text-sm md:max-h-none md:w-64 md:border-b-0 md:border-r">
        <h1 className="text-base font-semibold text-slate-900">{tr("Beam model")}</h1>
        <p className="mt-1 text-xs text-slate-500">{tr("Physics positions linked to the equipment, controls and documentation behind them.")}</p>
        <div className="mt-2 flex flex-wrap gap-1">
          <Link to="/beam-model/new" className="rounded bg-slate-900 px-2 py-1 text-xs text-white">{tr("New / import")}</Link>
          {(systems.data ?? []).length > 0 && (
            <button type="button" className="rounded border border-slate-300 px-2 py-1 text-xs"
                    onClick={() => void beamModelApi.exportAll().then((b) => downloadJson("beam-models.json", b))}>{tr("Export all")}</button>
          )}
        </div>
        {remove.isError && (
          <p className="mt-2 text-xs text-rose-700">{String((remove.error as Error).message ?? remove.error)}</p>
        )}
        {systems.data?.length === 0 && (
          <p className="mt-4 text-xs text-slate-500">
            <Tr text="No beam model in this workspace yet. The beam model is the accelerator's lattice — its elements in beam order, with the equipment that realises each — and an administrator imports it from the lattice file. See <a>Help</a> → <i>The beam model</i>." tags={{ a: (c) => <Link to="/help" className="underline">{c}</Link>, i: (c) => <em>{c}</em> }} />
          </p>
        )}
        {(systems.data ?? []).map((s) => (
          <div key={s.uid} className="mt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-medium text-slate-900">{s.name}</span>
              {s.model_id && (
                <span className="flex flex-wrap gap-x-1.5 text-xs">
                  <Link to={`/beam-model/edit/${encodeURIComponent(s.model_id)}`} className="text-indigo-700 hover:underline">{tr("edit")}</Link>
                  <Link to={`/beam-model/${encodeURIComponent(s.model_id)}/assets`} className="text-indigo-700 hover:underline"
                        title={tr("Match the model's components to physical assets")}>{tr("assets")}</Link>
                  <button type="button" className="text-indigo-700 hover:underline"
                          onClick={() => void beamModelApi.exportModel(s.model_id!).then((m) => downloadJson(`${s.model_id}.json`, m))}>{tr("export")}</button>
                  <button type="button" className="text-indigo-700 hover:underline" title={tr("Export as a PALS file (.pals.yaml)")}
                          aria-expanded={pals === s.model_id} onClick={() => setPals(pals === s.model_id ? null : s.model_id!)}>{tr("PALS")}</button>
                  <button type="button" className="text-rose-700 hover:underline" disabled={remove.isPending}
                          title={tr("Remove the whole model from this workspace")}
                          onClick={async () => {
                            if (await ask(tr("Remove the beam model {model_id} from this workspace?\n\nIts systems, paths, elements and datasets are retired (their history, tickets and installations stay); its values, stored documents and asset bindings are deleted. Importing the model again brings it back.", { model_id: s.model_id }), { danger: true })) remove.mutate(s.model_id!);
                          }}>{tr("remove")}</button>
                </span>
              )}
            </div>
            {pals && pals === s.model_id && <PalsExport key={pals} model={pals} onClose={() => setPals(null)} />}
            <div className="text-xs text-slate-500">
              {s.system_kind}
              {s.beams.map((b) => ` · ${beamLabel(b)}`).join("")}
            </div>
            <ul className="mt-1">
              {s.paths.map((p) => (
                <li key={p.uid}>
                  <button type="button" onClick={() => go(p.uid)}
                          className={`w-full rounded px-2 py-1 text-left ${p.uid === pathUid ? "bg-slate-900 text-white" : "hover:bg-slate-50"}`}>
                    {p.name} <span className={p.uid === pathUid ? "text-slate-300" : "text-slate-400"}>· {shape(p.topology)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>

      <section className="flex min-w-0 flex-1 flex-col bg-slate-50">
        {graph.data && (
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2 text-sm">
            <span className="font-medium text-slate-900">{graph.data.path.name}</span>
            <Link to={`/tunnel/${graph.data.path.uid}`} className="text-xs text-indigo-700 hover:underline">{tr("Tunnel with the hardware →")}</Link>
            <span className="text-xs text-slate-500">
              {shape(graph.data.topology)}{" · "}{tr("{n} elements", { n: graph.data.nodes.length })}
              {graph.data.length ? " · " + (graph.data.topology === "closed" ? tr("circumference {n} m", { n: graph.data.length }) : tr("length {n} m", { n: graph.data.length })) : ""}
            </span>
            <div className="flex rounded border border-slate-300 text-xs">
              {(["layout", "unrolled", "3d"] as const).map((v) => (
                <button key={v} type="button" disabled={v !== "unrolled" && !hasLayout} onClick={() => setView(v)}
                        className={`px-2 py-1 ${view === v ? "bg-slate-900 text-white" : "text-slate-600 disabled:opacity-40"}`}>
                  {v === "layout" ? tr("Layout") : v === "3d" ? "3D" : tr("Unrolled")}
                </button>
              ))}
            </div>
            <select value={dataset ?? graph.data.dataset_uid ?? ""} onChange={(e) => setDataset(e.target.value || null)}
                    className="rounded border border-slate-300 px-2 py-1 text-xs">
              {(datasets.data ?? []).length === 0 && <option value="">{tr("no dataset")}</option>}
              {(datasets.data ?? []).map((d) => <option key={d.uid} value={d.uid}>{d.name} ({word(d.dataset_kind ?? "")})</option>)}
            </select>
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {graph.data && (view === "3d" && hasLayout
            ? <Suspense fallback={<p className="p-4 text-sm text-slate-400">{tr("Loading the 3D view…")}</p>}>
                <Lattice3DView placed={placed!} selected={selected} onPick={(u) => go(pathUid, u)} />
              </Suspense>
            : view === "layout" && hasLayout
            ? <LayoutView g={graph.data} placed={placed!} selected={selected} onPick={(u) => go(pathUid, u)} />
            : <LineView g={graph.data} selected={selected} onPick={(u) => go(pathUid, u)} />)}
        </div>
        {graph.data && (graph.data.branches_out.length > 0 || graph.data.branches_in.length > 0) && (
          <div className="flex flex-wrap gap-3 border-t border-slate-200 bg-white px-4 py-2 text-xs">
            {graph.data.branches_out.map((b) => (
              <button key={`o${b.to}`} type="button" onClick={() => b.to_path && go(b.to_path.uid)}
                      className="rounded border border-violet-300 bg-violet-50 px-2 py-1 text-violet-800">
                {tr("{value} branches to → {name}", { value: nodeName(graph.data!, b.from), name: b.to_path?.name })}
              </button>
            ))}
            {graph.data.branches_in.map((b) => (
              <button key={`i${b.from}`} type="button" onClick={() => b.from_path && go(b.from_path.uid)}
                      className="rounded border border-violet-300 bg-violet-50 px-2 py-1 text-violet-800">
                {tr("← branched from {name}", { name: b.from_path?.name })}
              </button>
            ))}
          </div>
        )}
      </section>

      <aside className="max-h-[45%] w-full shrink-0 overflow-y-auto border-t border-slate-200 bg-white p-4 text-sm md:max-h-none md:w-96 md:border-l md:border-t-0">
        {!selected && <p className="text-slate-500">{tr("Select an element to see its physics and what the facility knows behind it.")}</p>}
        {context.isLoading && <p className="text-slate-400">{tr("Loading…")}</p>}
        {context.data && <ElementPanel c={context.data} onPick={(u) => go(pathUid, u)} />}
      </aside>
    </div>
  );
}

function mainPath(paths: BeamRecord[]): string | undefined {
  // Paths carry no element count here; a closed path is a ring's main path, otherwise the first listed.
  return (paths.find((p) => p.topology === "closed") ?? paths[0])?.uid;
}

/** Whether a path closes on itself. */
const shape = (topology?: string | null) => (topology === "closed" ? tr("closed path") : tr("open path"));

function beamLabel(b: BeamRecord) {
  const a = b.attributes ?? {};
  if (b.type === "Photon Beam") return tr("{wavelength} nm photons", { wavelength: String(a.wavelength ?? "?") });
  return `${word(String(a.species ?? "particles"))}${a.reference_energy ? ` ${a.reference_energy} GeV` : ""}`;
}

function nodeName(g: BeamPathGraph, uid: string) {
  return g.nodes.find((n) => n.uid === uid)?.name ?? "";
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</div>
      <div className="mt-1 space-y-1 text-xs text-slate-700">{children}</div>
    </div>
  );
}

function KV({ data }: { data: Record<string, unknown> }) {
  const rows = Object.entries(data ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!rows.length) return <div className="text-slate-400">—</div>;
  return (
    <table className="w-full">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}><td className="w-1/2 text-slate-500">{k}</td><td className="font-mono">{typeof v === "object" ? JSON.stringify(v) : String(v)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

function AssetLink({ a }: { a: BeamRecord | null }) {
  if (!a) return <span className="text-slate-400">—</span>;
  return (
    <Link to={`/assets/${a.uid}`} className="text-indigo-700 hover:underline">
      {a.name}{a.serial ? ` · s/n ${a.serial}` : ""}
    </Link>
  );
}

function when(v: unknown): string {
  if (!v || typeof v !== "object") return "";
  const o = v as Record<string, unknown>;
  if (o.kind === "open") return "now";
  return String(o.nominal ?? o.bound ?? o.kind ?? "").slice(0, 10);
}

function ElementPanel({ c, onPick }: { c: BeamElementContext; onPick: (uid: string) => void }) {
  const e = c.element;
  const p = c.physics;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold text-slate-900">{e.name}</h2>
        <Link to={`/assets/${e.uid}`} className="text-xs text-indigo-700 hover:underline">{tr("record")}</Link>
      </div>
      <div className="text-xs text-slate-500">{builtIn(e.type ?? "")} · {word(e.element_kind ?? "")}{c.path ? ` · ${c.path.name}` : ""}</div>
      {e.capabilities && (
        <div className="mt-1 flex flex-wrap gap-1">
          {e.capabilities.map((k) => <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{word(k)}</span>)}
        </div>
      )}

      <Section title={p ? tr("Physics · {name}", { name: p.name }) : tr("Physics")}>
        {p ? <KV data={{ s: p.s, ...p.physics, ...(p.geometry ?? {}) }} /> : <div className="text-slate-400">{tr("no dataset has values for it")}</div>}
        {p?.native?.type && (
          <div className="text-xs text-slate-500">{tr("native {source}:", { source: p.native.source })}{" "}<span className="font-mono">{p.native.type} {JSON.stringify(p.native.parameters ?? {})}</span></div>
        )}
      </Section>
      {p && Object.keys(p.optics ?? {}).length > 0 && <Section title={tr("Optics")}><KV data={p.optics} /></Section>}

      <Section title={tr("Physical asset")}>
        {(c.asset_bindings ?? []).filter((b) => b.status !== "confirmed" || b.relation !== "implemented_by").map((b, n) => (
          <div key={n}>
            {word(b.relation)}: {b.asset && "uid" in b.asset ? <AssetLink a={b.asset as BeamRecord} /> : b.target.name}
            <span className={`ml-1 rounded px-1 text-xs ${b.status === "confirmed" ? "bg-emerald-100 text-emerald-800" : "bg-sky-100 text-sky-800"}`}>
              {word(b.status ?? "")}{b.confidence != null ? ` ${Math.round(b.confidence * 100)}%` : ""}</span>
          </div>
        ))}
        {(c.asset_bindings ?? []).filter((b) => b.status === "confirmed" && b.relation === "implemented_by").map((b, n) => (
          <div key={`c${n}`} className="text-xs text-slate-500">{tr("binding: CONFIRMED")}{" · "}{(b.authority && word(b.authority))}
            {b.source?.matcher ? ` · ${b.source.matcher} ${b.source.matcher_version ?? ""}` : ""}</div>
        ))}
        {c.equipment.installed.length === 0 && <div className="text-slate-400">{tr("nothing confirmed installed")}</div>}
        {c.equipment.installed.map((i, n) => <div key={n}>{tr("installed:")}{" "}<AssetLink a={i.asset} />{" "}{tr("since {valid_from}", { valid_from: when(i.valid_from) })}</div>)}
        {c.equipment.history.length > 1 && (
          <div className="text-slate-500">{tr("history:")}
            <ul className="ml-3 list-disc">
              {c.equipment.history.map((h, n) => (
                <li key={n}><AssetLink a={h.asset} /> {when(h.valid_from)} → {when(h.valid_until) || tr("now")} <span className="text-slate-400">({word(h.status ?? "")})</span></li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      {c.power.length > 0 && <Section title={tr("Power")}>{c.power.map((x) => <div key={x.uid}><AssetLink a={x} /></div>)}</Section>}

      <Section title={tr("Control")}>
        {c.controls.connected_electronics.map((x) => <div key={x.uid}>{tr("electronics:")}{" "}<AssetLink a={x} /></div>)}
        {c.controls.control_devices.map((x) => <div key={x.uid}>{tr("device:")}{" "}<AssetLink a={x} /></div>)}
        {c.controls.iocs.map((x) => <div key={x.uid}>{tr("IOC:")}{" "}<AssetLink a={x} /></div>)}
        {c.controls.signals.length > 0 && (
          <table className="mt-1 w-full">
            <tbody>
              {c.controls.signals.map((s) => (
                <tr key={s.uid}><td className="text-slate-500">{s.role}</td><td className="font-mono">{s.address}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        {c.controls.signals.length > 0 && <div className="text-xs text-slate-400">{tr("signal identities; values stay in the control system")}</div>}
        {!c.controls.control_devices.length && !c.controls.signals.length && <div className="text-slate-400">—</div>}
      </Section>

      {c.observables.length > 0 && (
        <Section title={tr("Observes")}>
          {c.observables.map((o) => (
            <div key={o.uid}><span className="font-mono">{o.name}</span>{o.measured_by.length > 0 && <> ← <span className="font-mono">{o.measured_by.map((s) => s.address).join(", ")}</span></>}</div>
          ))}
        </Section>
      )}

      <Section title={tr("Documentation")}>
        {c.documentation.length === 0 ? <div className="text-slate-400">—</div> : c.documentation.map((d) => (
          <div key={d.uid}><Link to={`/documents/${d.uid}`} className="text-indigo-700 hover:underline">{d.code} {d.title}</Link> <span className="text-slate-400">({d.for})</span></div>
        ))}
      </Section>
      <Section title={tr("Tickets")}>
        {c.tickets.length === 0 ? <div className="text-slate-400">—</div> : c.tickets.map((t) => (
          <div key={t.uid}><Link to={`/tickets/${t.uid}`} className="text-indigo-700 hover:underline">{t.title}</Link> <span className="text-slate-400">{ticketState(t.state ?? "")}</span></div>
        ))}
      </Section>

      <Section title={tr("Along the beam")}>
        <div className="flex flex-wrap gap-1">
          {c.upstream.map((u) => <button key={u.uid} type="button" onClick={() => onPick(u.uid)} className="rounded border border-slate-300 px-1.5 py-0.5 hover:bg-slate-50">← {u.name}</button>)}
          {c.downstream.map((d) => <button key={d.uid} type="button" onClick={() => onPick(d.uid)} className="rounded border border-slate-300 px-1.5 py-0.5 hover:bg-slate-50">{d.name}{d.via === "branches to" ? " " + tr("(branch)") : ""} →</button>)}
        </div>
      </Section>
    </div>
  );
}
