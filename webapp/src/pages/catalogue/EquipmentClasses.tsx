/** §5.5: governing Other Equipment. The class vocabulary, the report the
 * catalogue reads monthly, promotion reviews and promotion. */
import { askText } from "../../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, catalogueApi, extensionsApi } from "../../api/client";
import type { ClassReview, EquipmentClassReport } from "../../api/ledgerTypes";
import { errorText } from "../../components/hub/LedgerPanels";
import { Card } from "../../components/hub/ui";
import { Tr, locale, tr, word } from "../../i18n";

const STATUS_TONE: Record<string, string> = {
  active: "bg-emerald-50 text-emerald-700",
  promoted: "bg-sky-50 text-sky-800",
  deprecated: "bg-slate-100 text-slate-500",
};

export function EquipmentClassesPage() {
  const queryClient = useQueryClient();
  const refresh = () => {
    for (const k of ["equipment-classes", "class-report", "class-reviews"]) queryClient.invalidateQueries({ queryKey: [k] });
  };
  const classes = useQuery({ queryKey: ["equipment-classes"], queryFn: catalogueApi.classes });
  // Refused outside the catalogue workspace: that refusal is how this page knows where it is.
  const report = useQuery({ queryKey: ["class-report"], queryFn: catalogueApi.report, retry: false,
                            meta: { expect403: true } });
  const reviews = useQuery({ queryKey: ["class-reviews"], queryFn: catalogueApi.reviews });
  const isCatalogue = !(report.error instanceof ApiError && report.error.status === 403);
  const [newClass, setNewClass] = useState("");
  const [ask, setAsk] = useState({ cls: "", attribute: "", reason: "" });
  const add = useMutation({ mutationFn: () => catalogueApi.addClass(newClass), onSuccess: () => { setNewClass(""); refresh(); } });
  const request = useMutation({
    mutationFn: () => catalogueApi.requestAttribute(ask.cls, ask.attribute, ask.reason || undefined),
    onSuccess: () => { setAsk({ cls: ask.cls, attribute: "", reason: "" }); refresh(); },
  });
  const run = useMutation({ mutationFn: catalogueApi.runThresholds, onSuccess: refresh });
  const active = (classes.data ?? []).filter((c) => c.status === "active");
  const error = [add, request, run].find((m) => m.isError)?.error;
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{tr("Equipment classes")}</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          <Tr text={"Equipment no type of its own describes is <i>Other Equipment</i>, with a class. A class that grows is promoted to a type: its assets are retyped in place and the class is no longer assignable."} tags={{ i: (c) => <em>{c}</em> }} />
        </p>
      </div>
      {error && <p className="text-sm text-red-600">{errorText(error)}</p>}

      {report.data && <ReportCard r={report.data} />}

      <Card title={tr("Promotion reviews")} action={isCatalogue ? (
        <button onClick={() => run.mutate()} className="rounded border border-slate-300 px-2 py-0.5 text-xs">{tr("Check the thresholds")}</button>
      ) : undefined}>
        <ul className="divide-y divide-slate-100 text-sm">
          {(reviews.data ?? []).map((r) => <ReviewRow key={r.id} r={r} canDecide={isCatalogue} onDone={refresh} />)}
          {reviews.data?.length === 0 && <li className="py-2 text-sm text-slate-500">{tr("No review yet.")}</li>}
        </ul>
      </Card>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card title={tr("Vocabulary")}>
          <ul className="divide-y divide-slate-100 text-sm">
            {(classes.data ?? []).map((c) => (
              <li key={c.name} className="flex items-center justify-between py-1.5">
                <span>{c.name}</span>
                <span className={`rounded px-2 py-0.5 text-xs ${STATUS_TONE[c.status]}`}>
                  {c.status === "promoted" ? tr("type: {promoted_type}", { promoted_type: c.promoted_type }) : c.status}
                </span>
              </li>
            ))}
          </ul>
          {isCatalogue && (
            <div className="mt-2 flex gap-2 text-xs">
              <input value={newClass} onChange={(e) => setNewClass(e.target.value)} placeholder={tr("New class")} className="flex-1 rounded border border-slate-300 px-2 py-1" />
              <button disabled={!newClass} onClick={() => add.mutate()} className="rounded bg-slate-900 px-2 py-1 font-medium text-white disabled:opacity-40">{tr("Add")}</button>
            </div>
          )}
        </Card>
        <Card title={tr("Ask for an attribute")}>
          <p className="py-1 text-xs text-slate-500">{tr("Three requested attributes open a promotion review.")}</p>
          <div className="space-y-2 text-xs">
            <select value={ask.cls} onChange={(e) => setAsk({ ...ask, cls: e.target.value })} className="w-full rounded border border-slate-300 px-2 py-1">
              <option value="">{tr("Class…")}</option>
              {active.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
            <input value={ask.attribute} onChange={(e) => setAsk({ ...ask, attribute: e.target.value })} placeholder={tr("Attribute (e.g. Bandwidth)")} className="w-full rounded border border-slate-300 px-2 py-1" />
            <input value={ask.reason} onChange={(e) => setAsk({ ...ask, reason: e.target.value })} placeholder={tr("What for (optional)")} className="w-full rounded border border-slate-300 px-2 py-1" />
            <button disabled={!ask.cls || !ask.attribute} onClick={() => request.mutate()} className="rounded bg-slate-900 px-2 py-1 font-medium text-white disabled:opacity-40">{tr("Ask")}</button>
          </div>
        </Card>
      </div>

      <ExtensionsCard canAdmit={isCatalogue} />
    </div>
  );
}

/** §5.1, §13 S8: the areas the model grows into. Each enters only with an
 * owner, a source and a query that answers on its fixture. */
function ExtensionsCard({ canAdmit }: { canAdmit: boolean }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["extensions"], queryFn: () => extensionsApi.list(true), retry: false });
  const admit = useMutation({
    mutationFn: (v: { id: string; reason: string }) => extensionsApi.admit(v.id, v.reason),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  if (!q.data) return null;
  return (
    <Card title={tr("Extensions")}>
      <p className="py-1 text-sm text-slate-600">
        {tr("The areas the model grows into. An extension for one enters when it has an owner, a source and a query, and the query gives the expected answer on its fixture. Extensions are declared in code and reviewed; admitting one adds its types to this catalogue.")}
      </p>
      <ul className="divide-y divide-slate-100 text-sm">
        {q.data.triggers.map((t) => (
          <li key={t.trigger} className="py-2">
            <div className="flex items-center gap-2">
              <span className="w-56 font-medium text-slate-800">{t.label}</span>
              {t.extensions.length === 0 && <span className="text-xs text-slate-500">{tr("waiting for an owner, a source and a query")}</span>}
            </div>
            {t.extensions.map((e) => {
              const passes = e.problems.length === 0 && (e.fixture?.ok ?? true);
              return (
                <div key={e.id} className="ml-56 mt-1 space-y-0.5 text-xs text-slate-600">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-slate-800">{e.id}</span>
                    <span className={`rounded px-1.5 ${e.admitted ? "bg-emerald-50 text-emerald-700" : passes ? "bg-sky-50 text-sky-800" : "bg-red-50 text-red-700"}`}>
                      {e.admitted ? tr("admitted") : passes ? tr("passes the gate") : tr("refused by the gate")}
                    </span>
                    <span className="flex-1" />
                    {canAdmit && !e.admitted && passes && (
                      <button onClick={async () => { const why = await askText(tr("Why admit {id}?", { id: e.id })); if (why) admit.mutate({ id: e.id, reason: why }); }}
                              className="rounded-md border border-slate-300 px-2 py-0.5">{tr("Admit")}</button>
                    )}
                  </div>
                  <div>{tr("owner {owner}", { owner: e.owner || "—" })}{" · "}{tr("source {source}", { source: e.source || "—" })}</div>
                  {e.query && <div>{tr("asks: {question}", { question: e.query.question })}</div>}
                  {e.types.length > 0 && <div>{tr("types: {value}", { value: e.types.map((x) => `${x.name} (under ${x.parent})`).join(", ") })}</div>}
                  {e.relations.length > 0 && <div>{tr("connections: {value}", { value: e.relations.map((r) => `${r.name} (${r.layer}, ${r.flows})`).join(", ") })}</div>}
                  {e.problems.map((p) => <div key={p} className="text-red-700">{p}</div>)}
                  {e.fixture && !e.fixture.ok && <div className="text-red-700">{tr("its query does not give the expected answer on its fixture")}{e.fixture.error ? `: ${e.fixture.error}` : ""}</div>}
                  {e.admitted && <div className="text-slate-500">{tr("admitted by {by}: {reason}", { by: e.admitted.by, reason: e.admitted.reason })}</div>}
                </div>
              );
            })}
          </li>
        ))}
      </ul>
      {admit.isError && <p className="mt-1 text-xs text-red-600">{errorText(admit.error)}</p>}
    </Card>
  );
}

function ReportCard({ r }: { r: EquipmentClassReport }) {
  const rows = r.classes.filter((c) => c.objects > 0 || c.triggers.length > 0 || c.requested_attributes.length > 0);
  return (
    <Card title={tr("Report")} action={<span className="text-xs text-slate-400">{new Date(r.at).toLocaleString(locale())}</span>}>
      <p className={`mb-2 rounded px-3 py-2 text-sm ${r.unclassified.alert ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-600"}`}>
        {r.unclassified.alert ? tr("Alert: {count} Unclassified of {equipment} Equipment ({value} %). The alert is raised at {rule}.", { count: r.unclassified.count, equipment: r.equipment, value: (r.unclassified.share * 100).toFixed(1), rule: r.unclassified.rule }) : tr("{count} Unclassified of {equipment} Equipment ({value} %). The alert is raised at {rule}.", { count: r.unclassified.count, equipment: r.equipment, value: (r.unclassified.share * 100).toFixed(1), rule: r.unclassified.rule })}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-400">
            <tr>
              <th className="py-1 font-normal">{tr("Class")}</th>
              <th className="text-right font-normal">{tr("Assets")}</th>
              <th className="text-right font-normal">{tr("Workspaces")}</th>
              <th className="font-normal">{tr("Sources")}</th>
              <th className="text-right font-normal">{tr("In tickets")}</th>
              <th className="text-right font-normal">{tr("Causal")}</th>
              <th className="font-normal">{tr("Asked for / written in descriptions")}</th>
              <th className="font-normal">{tr("Thresholds met")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 align-top">
            {rows.map((c) => (
              <tr key={c.class}>
                <td className="py-1.5 pr-3">{c.class}</td>
                <td className="text-right tabular-nums">{c.objects}</td>
                <td className="text-right tabular-nums">{Object.keys(c.workspaces).length}</td>
                <td className="whitespace-nowrap pl-3 text-xs text-slate-500">{Object.entries(c.sources).map(([s, n]) => `${s} ${n}`).join(", ")}</td>
                <td className="text-right tabular-nums">{c.in_tickets || "·"}</td>
                <td className="text-right tabular-nums">{c.causal || "·"}</td>
                <td className="pl-3 text-xs text-slate-500">
                  {c.requested_attributes.join(", ")}
                  {c.description_keys.length > 0 && (
                    <span className="block text-slate-400">{c.description_keys.map((k) => `${k.key} ×${k.count}`).join(", ")}</span>
                  )}
                </td>
                <td className="text-xs text-amber-700">{c.triggers.map((t) => t.text).join("; ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function ReviewRow({ r, canDecide, onDone }: { r: ClassReview; canDecide: boolean; onDone: () => void }) {
  const [typeName, setTypeName] = useState(r.class);
  const promote = useMutation({
    mutationFn: (reason: string) => catalogueApi.promote(r.class, typeName, reason),
    onSuccess: onDone,
  });
  const decline = useMutation({ mutationFn: (reason: string) => catalogueApi.decline(r.id, reason), onSuccess: onDone });
  return (
    <li className="py-2">
      <div className="flex items-center gap-2">
        <span className="font-medium text-slate-800">{r.class}</span>
        <span className="text-xs text-slate-500">{word(r.status ?? "")}</span>
        <span className="ml-auto text-xs text-slate-400">{new Date(r.opened_at).toLocaleDateString(locale())}</span>
      </div>
      <p className="text-xs text-amber-700">{r.triggers.map((t) => t.text).join("; ")}</p>
      {r.reason && <p className="text-xs text-slate-500">{r.decided_by}: {r.reason}</p>}
      {canDecide && r.status === "open" && (
        <div className="mt-1 flex flex-wrap gap-2 text-xs">
          <input value={typeName} onChange={(e) => setTypeName(e.target.value)} placeholder={tr("New type name")} className="rounded border border-slate-300 px-2 py-1" />
          <button onClick={async () => { const why = await askText(tr("Why promote {class} to the type {typeName}?", { class: r.class, typeName })); if (why) promote.mutate(why); }}
                  className="rounded bg-slate-900 px-2 py-1 font-medium text-white">{tr("Promote")}</button>
          <button onClick={async () => { const why = await askText(tr("Why not now?")); if (why) decline.mutate(why); }}
                  className="rounded border border-slate-300 px-2 py-1">{tr("Decline")}</button>
        </div>
      )}
      {(promote.isError || decline.isError) && <p className="text-xs text-red-600">{errorText(promote.error ?? decline.error)}</p>}
      {promote.data && <p className="text-xs text-emerald-700">{tr("{retyped} asset(s) are now {type}.", { retyped: promote.data.retyped, type: promote.data.type })}</p>}
    </li>
  );
}
