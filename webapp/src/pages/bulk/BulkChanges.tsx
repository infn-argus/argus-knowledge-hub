/** Changing many records at once, safely: always previewed first, approved by
 * a second person above the threshold, applied as one ledger batch, and
 * undone as one. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { bulkApi } from "../../api/client";
import type { BulkChangeView } from "../../api/ledgerTypes";
import { errorText } from "../../components/hub/LedgerPanels";
import { Card, Empty } from "../../components/hub/ui";
import { tr } from "../../i18n";

const STATE_TEXT: Record<BulkChangeView["state"], string> = {
  previewed: tr("previewed — nothing changed yet"),
  awaiting_approval: tr("waiting for a second person"),
  applied: tr("applied"),
  undone: tr("undone"),
};

function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  return typeof v === "string" ? v : JSON.stringify(v);
}

export function BulkChangesPage() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ["bulk-changes"], queryFn: bulkApi.list });
  const [selected, setSelected] = useState<string | null>(null);
  const [type, setType] = useState("");
  const [attribute, setAttribute] = useState("");
  const [equals, setEquals] = useState("");
  const [mode, setMode] = useState<"set" | "retire">("set");
  const [setName, setSetName] = useState("");
  const [setValue, setSetValue] = useState("");
  const [description, setDescription] = useState("");
  const refresh = (c: BulkChangeView) => {
    setSelected(c.id);
    queryClient.invalidateQueries({ queryKey: ["bulk-changes"] });
    queryClient.setQueryData(["bulk-change", c.id], c);
  };
  const preview = useMutation({
    mutationFn: () => {
      const targets: Record<string, unknown> = {};
      if (type) targets.type = type;
      if (attribute) targets.where = equals ? { attribute, equals } : { attribute };
      const spec =
        mode === "retire"
          ? { targets, retire: true }
          : { targets, set: [{ predicate: `attr:${setName}`, value: setValue }] };
      return bulkApi.preview(spec, description || undefined);
    },
    onSuccess: refresh,
  });
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{tr("Change many at once")}</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          {tr("Preview first; nothing is written until you apply. Above the threshold a second person approves. An applied change is one ledger batch and can be undone as one.")}
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[22rem_1fr]">
        <div className="space-y-4">
          <Card title={tr("New change")}>
            <div className="space-y-2 py-1 text-xs text-slate-600">
              <label className="block">
                {tr("Records of type")}
                <input value={type} onChange={(e) => setType(e.target.value)} placeholder={tr("e.g. Ion Pump")} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm" />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  {tr("where attribute")}
                  <input value={attribute} onChange={(e) => setAttribute(e.target.value)} placeholder={tr("argus_location")} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm" />
                </label>
                <label className="block">
                  {tr("equals")}
                  <input value={equals} onChange={(e) => setEquals(e.target.value)} placeholder={tr("(any value)")} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm" />
                </label>
              </div>
              <div className="flex gap-3 pt-1">
                <label className="flex items-center gap-1">
                  <input type="radio" checked={mode === "set"} onChange={() => setMode("set")} />{" "}{tr("set an attribute")}
                </label>
                <label className="flex items-center gap-1">
                  <input type="radio" checked={mode === "retire"} onChange={() => setMode("retire")} />{" "}{tr("retire them")}
                </label>
              </div>
              {mode === "set" && (
                <div className="grid grid-cols-2 gap-2">
                  <input value={setName} onChange={(e) => setSetName(e.target.value)} placeholder={tr("attribute")} className="rounded border border-slate-300 px-2 py-1 text-sm" />
                  <input value={setValue} onChange={(e) => setSetValue(e.target.value)} placeholder={tr("new value")} className="rounded border border-slate-300 px-2 py-1 text-sm" />
                </div>
              )}
              <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={tr("Why (kept with every decision)")} className="block w-full rounded border border-slate-300 px-2 py-1 text-sm" />
              {preview.isError && <p className="text-red-600">{errorText(preview.error)}</p>}
              <button
                disabled={(!type && !attribute) || (mode === "set" && !setName) || preview.isPending}
                onClick={() => preview.mutate()}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              >
                {tr("Preview")}
              </button>
            </div>
          </Card>
          <Card title={tr("Recent changes")}>
            {(list.data ?? []).length === 0 ? (
              <Empty>{tr("None yet.")}</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {list.data!.map((c) => (
                  <li key={c.id}>
                    <button onClick={() => setSelected(c.id)} className="w-full py-2 text-left text-sm">
                      <span className="font-medium text-slate-900">{c.description ?? tr("Change to many records")}</span>
                      <span className="block text-xs text-slate-500">
                        {tr("{count} record(s)", { count: c.count })}{" · "}{STATE_TEXT[c.state]}{" · "}{c.actor}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        {selected ? <ChangePanel id={selected} onChanged={refresh} /> : <Empty>{tr("Preview a change to see it here.")}</Empty>}
      </div>
    </div>
  );
}

function ChangePanel({ id, onChanged }: { id: string; onChanged: (c: BulkChangeView) => void }) {
  const change = useQuery({ queryKey: ["bulk-change", id], queryFn: () => bulkApi.get(id) });
  const apply = useMutation({ mutationFn: () => bulkApi.apply(id), onSuccess: onChanged });
  const approve = useMutation({ mutationFn: () => bulkApi.approve(id), onSuccess: onChanged });
  const undo = useMutation({ mutationFn: () => bulkApi.undo(id), onSuccess: onChanged });
  if (!change.data) return <Empty>{tr("Loading…")}</Empty>;
  const c = change.data;
  const error = [apply, approve, undo].find((m) => m.isError)?.error;
  return (
    <Card title={c.description ?? tr("Change to many records")} action={<span className="text-xs text-slate-500">{STATE_TEXT[c.state]}</span>}>
      <p className="text-sm text-slate-700">
        {tr("{count} record(s) would change.", { count: c.count })}{" "}
        {c.needs_approval && (
          <span className="text-amber-800">{tr("More than {threshold}: a second person must approve it.", { threshold: c.threshold })}</span>
        )}
        {c.approved_by && <span className="text-emerald-700">{tr("Approved by {approved_by}.", { approved_by: c.approved_by })}</span>}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {c.state === "previewed" && (
          <button onClick={() => apply.mutate()} className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white">
            {c.needs_approval ? tr("Submit for approval") : tr("Apply to {count} record(s)", { count: c.count })}
          </button>
        )}
        {c.state === "awaiting_approval" && (
          <button onClick={() => approve.mutate()} className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white">
            {tr("Approve and apply")}
          </button>
        )}
        {c.state === "applied" && (
          <button onClick={() => undo.mutate()} className="rounded-md border border-red-200 px-3 py-1.5 text-xs text-red-700">
            {tr("Undo the whole change")}
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{errorText(error)}</p>}
      <table className="mt-3 w-full text-sm">
        <thead>
          <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
            <th className="py-1.5 font-medium">{tr("Record")}</th>
            <th className="py-1.5 font-medium">{tr("Field")}</th>
            <th className="py-1.5 font-medium">{tr("Before")}</th>
            <th className="py-1.5 font-medium">{tr("After")}</th>
          </tr>
        </thead>
        <tbody>
          {c.preview.flatMap((r) =>
            r.changes.map((ch, i) => (
              <tr key={`${r.uid}-${i}`} className="border-b border-slate-50">
                <td className="py-1.5">
                  <Link to={`/assets/${r.uid}`} className="text-slate-900 hover:underline">
                    {r.name}
                  </Link>
                  <span className="ml-1 font-mono text-xs text-slate-400">{r.key}</span>
                </td>
                <td className="py-1.5 font-mono text-xs">{ch.predicate.replace(/^attr:/, "")}</td>
                <td className="py-1.5 text-slate-500">{show(ch.before)}</td>
                <td className="py-1.5 font-medium text-slate-900">{show(ch.after)}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </Card>
  );
}
