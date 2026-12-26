import { tr } from "../../i18n";
/** Source-selection notes are not attribute constraint violations. */
export function ImportWarnings({ warnings }: { warnings: string[] }) {
  const notes=warnings.filter((s)=>s.startsWith("partial_import:"));
  const other=warnings.filter((s)=>!s.startsWith("partial_import:"));
  return <>
    {notes.length>0&&<section aria-label={tr("Import information")} className="mt-4 rounded-lg border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
      <h2 className="font-medium">{tr("Selected import scope")}</h2>
      {notes.map((s,i)=><p key={i} className="mt-1 text-xs">{s.slice("partial_import:".length).trim()}</p>)}
    </section>}
    {other.length>0&&<section aria-label={tr("Import warnings")} className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4">
      <h2 className="text-sm font-medium text-amber-800">{tr("{n} import warning", { n: other.length })}{other.length===1?"":"s"}</h2>
      <p className="mt-1 text-xs text-amber-700">{tr("Review these messages for source, enrichment or attribute validation issues.")}</p>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto text-xs text-amber-900">{other.map((s,i)=><li key={i}>{s}</li>)}</ul>
    </section>}
  </>;
}
