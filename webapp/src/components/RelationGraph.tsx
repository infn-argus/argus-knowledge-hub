import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { graphApi } from "../api/client";
import { GraphCanvas, IN, OUT } from "./graph/GraphCanvas";
import { edgeKey, nodeId, STEP, type GEdge, type GNode } from "./graph/model";
import { useBranches } from "./graph/useBranches";
import { builtIn, tr } from "../i18n";

/* An asset's relations as a directed graph that grows on demand: what points at a node to its left, what it
   points at to its right. Double-clicking a node opens its branches on the same rule, and folds them again;
   many neighbours of one kind arrive as one group that opens on demand. */
export function RelationGraph({ assetUid, onClose }: { assetUid: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [rootUid, setRootUid] = useState(assetUid);
  const graph = useBranches({ kind: "asset", uid: rootUid }, ["asset"]);
  const [selected, setSelected] = useState<string | null>(null);
  const [showIn, setShowIn] = useState(true);
  const [showOut, setShowOut] = useState(true);
  const [byMeaning, setByMeaning] = useState(false);
  const semantic = useQuery({
    queryKey: ["semantic", "asset", rootUid],
    queryFn: () => graphApi.semantic("asset", rootUid),
    enabled: byMeaning,
    staleTime: 60_000,
  });
  const current = selected && graph.nodes.has(selected) ? selected : graph.rootId;
  const sel = current ? (graph.nodes.get(current) ?? undefined) : undefined;

  // Related by meaning: drawn in a column of their own, right of everything else, joined by dashed lines.
  const { nodes, extra } = useMemo(() => {
    if (!byMeaning || !semantic.data || !graph.rootId) return { nodes: graph.nodes, extra: [] as GEdge[] };
    const all = new Map(graph.nodes);
    const col = Math.max(0, ...[...graph.nodes.values()].map((n) => n.col)) + 1;
    const fresh = semantic.data.edges.filter((e) => !all.has(nodeId(e.to_kind, e.to_uid)));
    fresh.forEach((e, i) => {
      const n = semantic.data!.nodes.find((x) => x.kind === e.to_kind && x.uid === e.to_uid);
      all.set(nodeId(e.to_kind, e.to_uid), {
        id: nodeId(e.to_kind, e.to_uid), kind: e.to_kind as GNode["kind"], uid: e.to_uid, label: n?.label ?? e.to_uid,
        sub: n?.sublabel ?? null, col, y: (i - (fresh.length - 1) / 2) * STEP, parent: graph.rootId, seq: 10_000 + i,
      });
    });
    const extra = semantic.data.edges.map((e): GEdge => ({
      from: graph.rootId!, to: nodeId(e.to_kind, e.to_uid), relation: e.score.toFixed(2), via: "semantic",
    }));
    return { nodes: all, extra };
  }, [byMeaning, semantic.data, graph.nodes, graph.rootId]);
  const edges = [...graph.edges.filter((e) => (e.to === current ? showIn : e.from === current ? showOut : true)), ...extra];
  const selIn = graph.edges.filter((e) => e.to === current && graph.nodes.has(e.from));
  const selOut = graph.edges.filter((e) => e.from === current && graph.nodes.has(e.to));
  const name = (id: string) => graph.nodes.get(id)?.label ?? id;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="flex h-full max-h-[90vh] w-full max-w-7xl flex-col rounded-lg bg-white shadow-xl"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2">
          <h2 className="text-sm font-semibold text-slate-900">{tr("Relations of {name}", { name: graph.rootId ? name(graph.rootId) : "" })}</h2>
          <DirectionLegend />
          <label className="flex items-center gap-1 text-xs text-slate-600">
            <input type="checkbox" checked={showIn} onChange={(e) => setShowIn(e.target.checked)} />{" "}{tr("inbound")}
          </label>
          <label className="flex items-center gap-1 text-xs text-slate-600">
            <input type="checkbox" checked={showOut} onChange={(e) => setShowOut(e.target.checked)} />{" "}{tr("outbound")}
          </label>
          <label className="flex items-center gap-1 text-xs text-teal-700" title={tr("From the knowledge index: records whose written knowledge is about the same thing")}>
            <input type="checkbox" checked={byMeaning} onChange={(e) => setByMeaning(e.target.checked)} /> {tr("related by meaning")}
            {byMeaning && semantic.isFetching && " …"}
          </label>
          <span className="text-xs text-slate-400">{tr("Click to select · double-click to open or fold · drag to pan · scroll to zoom")}</span>
          {/* This view is the object's relations; its tickets and documents are in the knowledge graph. */}
          <button onClick={() => { onClose(); navigate(`/graph?kind=asset&uid=${encodeURIComponent(assetUid)}&label=${encodeURIComponent(name(nodeId("asset", assetUid)))}`); }}
                  className="ml-auto rounded px-2 py-1 text-sm text-indigo-600 hover:bg-indigo-50">
            {tr("With tickets and documents →")}
          </button>
          <button onClick={onClose} className="rounded px-2 py-1 text-sm text-slate-500 hover:bg-slate-100">{tr("Close")}</button>
        </div>
        {graph.error && <p className="px-4 py-2 text-sm text-red-600">{graph.error}</p>}
        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1">
            <GraphCanvas nodes={nodes} edges={edges} rootId={graph.rootId} selected={current}
                         onSelect={setSelected} onOpen={graph.toggle} open={graph.open} loading={graph.loading} />
          </div>
          {sel && (
            <aside className="w-72 shrink-0 overflow-y-auto border-l border-slate-200 p-3 text-sm">
              <div className="font-semibold text-slate-900">{sel.restricted ? tr("Restricted") : sel.label}</div>
              <div className="text-xs text-slate-500">{sel.bundle ? tr("grouped by “{sub}”", { sub: builtIn(sel.sub ?? "") }) : builtIn(sel.sub ?? "")}</div>
              {sel.bundle ? (
                <button onClick={() => graph.toggle(sel)} className="mt-2 rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                  {tr("Show all {n}", { n: sel.bundle.members.length })}
                </button>
              ) : !sel.restricted && (
                <div className="mt-2 flex flex-wrap gap-1">
                  <button onClick={() => { onClose(); navigate(`/assets/${sel.uid}`); }}
                          className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">{tr("Open")}</button>
                  <button onClick={() => graph.toggle(sel)}
                          className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                    {graph.open.has(sel.id) ? tr("Fold branches") : tr("Open branches")}
                  </button>
                  {sel.id !== graph.rootId && (
                    <button onClick={() => { setSelected(null); setRootUid(sel.uid); }}
                            className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">{tr("Centre here")}</button>
                  )}
                </div>
              )}
              <RelationList title={tr("Inbound")} color={IN} edges={selIn} side="in" name={name} onPick={setSelected} />
              <RelationList title={tr("Outbound")} color={OUT} edges={selOut} side="out" name={name} onPick={setSelected} />
              {!graph.open.has(sel.id) && !sel.bundle && (
                <p className="mt-3 text-xs text-slate-400">{tr("Only the relations already drawn are listed: open its branches to see all.")}</p>
              )}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}

export function DirectionLegend() {
  return (
    <span className="flex items-center gap-3 text-xs text-slate-600">
      <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-5" style={{ background: IN }} /> {tr("inbound (points at the selected)")}</span>
      <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-5" style={{ background: OUT }} /> {tr("outbound (the selected points at)")}</span>
    </span>
  );
}

export function RelationList({
  title, color, edges, side, name, onPick,
}: {
  title: string; color: string; edges: GEdge[]; side: "in" | "out";
  name: (id: string) => string; onPick: (id: string) => void;
}) {
  return (
    <div className="mt-3">
      <div className="text-xs font-semibold uppercase tracking-wide" style={{ color }}>{title} ({edges.length})</div>
      {edges.length === 0 ? (
        <div className="text-xs text-slate-400">{tr("none shown")}</div>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {edges.map((e) => {
            const other = side === "in" ? e.from : e.to;
            return (
              <li key={edgeKey(e)} className="text-xs">
                <button onClick={() => onPick(other)} className="text-left hover:underline">
                  {side === "in" ? (
                    <><span className="text-slate-900">{name(other)}</span> <span className="text-slate-500">{builtIn(e.relation)} →</span> {tr("this")}</>
                  ) : (
                    <>{tr("this")} <span className="text-slate-500">{builtIn(e.relation)} →</span> <span className="text-slate-900">{name(other)}</span></>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
