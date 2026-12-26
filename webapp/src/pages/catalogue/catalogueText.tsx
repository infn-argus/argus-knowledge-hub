import { ApiError, type CatalogueValueSource } from "../../api/client";
import { tr } from "../../i18n";

/** A value as a person reads it. */
export function shown(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function problem(e: unknown): string {
  if (e instanceof ApiError) {
    const d = (e.body as { detail?: unknown })?.detail;
    if (d && typeof d === "object" && "error" in d) {
      const details = (d as { details?: string[] }).details ?? [];
      return [String((d as { error: string }).error), ...details].join("\n");
    }
    if (typeof d === "string") return d;
    if (e.status === 403) return tr("Only the catalogue workspace's owners and administrators may do this.");
  }
  return tr("It could not be done.");
}

export const SOURCE: Record<CatalogueValueSource, { label: string; hint: string; cls: string }> = {
  collection: { label: tr("from the collection"), hint: tr("Managed: a new release updates it"),
                cls: "bg-sky-50 text-sky-800 border-sky-200" },
  edited: { label: tr("edited here"), hint: tr("Managed, but changed here since the release: say what it is"),
            cls: "bg-amber-50 text-amber-900 border-amber-300" },
  local: { label: tr("local override"), hint: tr("This workspace's value: releases leave it"),
           cls: "bg-slate-50 text-slate-700 border-slate-300" },
  correction: { label: tr("proposed to Git"), hint: tr("Kept here, and proposed back as a correction"),
                cls: "bg-violet-50 text-violet-800 border-violet-200" },
  record: { label: tr("record"), hint: tr("The collection does not state it"), cls: "bg-white text-slate-500 border-slate-200" },
};

export function SourceBadge({ source }: { source: CatalogueValueSource }) {
  const s = SOURCE[source];
  return <span title={s.hint} className={`rounded border px-1.5 py-0.5 text-xs ${s.cls}`}>{s.label}</span>;
}

export const CATEGORY: Record<string, string> = {
  add: tr("New"), change: tr("Changed"), link: tr("Already here: link or create"), conflict: tr("Kept local (review)"),
  transfer: tr("Moved between collections"), retire: tr("Retired"), unchanged: tr("Unchanged"),
};
