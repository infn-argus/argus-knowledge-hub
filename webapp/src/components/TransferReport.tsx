import type { TransferPreview } from "../api/client";
import { tr, trn } from "../i18n";

/** The reconciliation report of a transfer (POST /v1/transfers/preview): what goes, what stays where it is, what
 *  would no longer resolve. Read before the transfer runs; nothing has changed. */
export function TransferReport({ report }: { report: TransferPreview }) {
  const plans = report.indoors.plans;
  const attributeRefs = report.references.filter((r) => r.kind === "attribute");
  const relations = report.references.filter((r) => r.kind === "relation");
  const global = report.records.filter((r) => r.is_global);
  const notIfLocal = attributeRefs.filter((r) => r.resolves_after && r.resolves_if_not_global === false);
  return (
    <section aria-label={tr("Transfer report")} className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
      <p className={report.clean ? "font-medium text-emerald-700" : "font-medium text-amber-800"}>
        {report.clean ? tr("Nothing would break.") : trn(report.problems.length, "{n} thing to look at before it runs.", "{n} things to look at before it runs.")}
      </p>
      <p>
        {report.mode === "move" ? trn(report.records.length, "Moves {n} record", "Moves {n} records") : trn(report.records.length, "Copies {n} record", "Copies {n} records")}
        {report.mode === "move" && " " + tr("— the same records, with the same ids and keys, so references to them hold")}:{" "}
        {report.records.map((r) => r.name).join(", ")}.
        {report.mode === "move" && report.records.some((r) => r.site_shared_after) &&
          " " + tr("Its places become the site's, shared with its facilities.")}
      </p>
      {(report.indoors.levels.length > 0 || plans.length > 0) && (
        <p>
          {report.indoors.levels.length === 1 ? plans.some((p) => p.placed_on_map) ? trn(plans.length, "With {count} floor and {n} plan, kept where they are on the map", "With {count} floor and {n} plans, kept where they are on the map", { count: report.indoors.levels.length }) : trn(plans.length, "With {count} floor and {n} plan", "With {count} floor and {n} plans", { count: report.indoors.levels.length }) : plans.some((p) => p.placed_on_map) ? trn(plans.length, "With {count} floors and {n} plan, kept where they are on the map", "With {count} floors and {n} plans, kept where they are on the map", { count: report.indoors.levels.length }) : trn(plans.length, "With {count} floors and {n} plan", "With {count} floors and {n} plans", { count: report.indoors.levels.length })}
          {plans.some((p) => !p.files_present) && <span className="text-red-700">{tr("— a plan's file is missing")}</span>}.
        </p>
      )}
      {report.placements.length > 0 && (
        <p>
          {tr("Placements of these records: {n} carried", { n: report.placements.filter((p) => p.eligible).length })}
          {report.placements.some((p) => !p.eligible) &&
            <span className="text-amber-800">{tr(", {n} would end", { n: report.placements.filter((p) => !p.eligible).length })}</span>}.
        </p>
      )}
      {report.placed_inside.length > 0 && (
        <div>
          <p>{tr("Records of other workspaces placed in them:")}</p>
          <ul className="ml-4 list-disc">
            {report.placed_inside.map((x) => (
              <li key={x.record.uid} className={x.keeps_placement ? "" : "text-amber-800"}>
                {x.record.name} <span className="text-slate-500">({x.record.workspace_id})</span>
                {x.keeps_placement ? " " + tr("— stays placed") : " " + tr("— would lose its placement: {why}", { why: x.why })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {attributeRefs.length > 0 && (
        <div>
          <p>{tr("Records naming them:")}</p>
          <ul className="ml-4 list-disc">
            {attributeRefs.map((r) => (
              <li key={`${r.from?.uid}:${r.to}`} className={r.resolves_after ? "" : "text-red-700"}>
                {r.from?.name} <span className="text-slate-500">({r.from?.workspace_id}, {r.attributes?.join(", ")})</span>
                {r.resolves_after ? " " + tr("— still resolves") : " " + tr("— would no longer resolve: {why}", { why: r.why })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {relations.length > 0 && (
        <p className={report.mode === "move" ? "text-amber-800" : ""}>
          {report.mode === "move" ? trn(relations.length, "{n} connection with records staying behind would be dropped (a move does not keep a connection across workspaces): {value}.", "{n} connections with records staying behind would be dropped (a move does not keep a connection across workspaces): {value}.", { value: relations.map((r) => `${r.relation_type} ${r.from?.name}`).join(", ") }) : trn(relations.length, "{n} relation with records staying behind stay with the originals: {value}.", "{n} connections with records staying behind stay with the originals: {value}.", { value: relations.map((r) => `${r.relation_type} ${r.from?.name}`).join(", ") })}
        </p>
      )}
      {global.length > 0 && report.mode === "move" && (
        <p className="text-slate-600">
          {notIfLocal.length === 0 ? trn(global.length, "{value} is global: every workspace sees it. Every record naming them would still reach them through the site if they stopped being global.", "{value} are global: every workspace sees them. Every record naming them would still reach them through the site if they stopped being global.", { value: global.map((r) => r.name).join(", ") }) : trn(global.length, "{value} is global: every workspace sees it. If they stopped being global, {value2} would no longer reach them.", "{value} are global: every workspace sees them. If they stopped being global, {value2} would no longer reach them.", { value: global.map((r) => r.name).join(", "), value2: notIfLocal.map((r) => `${r.from?.name} (${r.from?.workspace_id})`).join(", ") })}
        </p>
      )}
      {report.labels_carried > 0 && <p>{trn(report.labels_carried, "{n} label go with them.", "{n} labels go with them.")}</p>}
    </section>
  );
}
