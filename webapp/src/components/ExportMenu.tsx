import { useEffect, useRef, useState } from "react";
import { exportApi, type ExportKind } from "../api/client";
import { tr } from "../i18n";

/** Export ▾ — the record as a Markdown file, as a PDF, or on paper.
 *
 * All three come from the same Markdown the server writes, so the file, the
 * PDF and the printout say the same thing. The PDF is laid out by the server
 * and downloads at once (no print dialog to find on a tablet); Print opens the
 * print view in a new tab.
 */
export function ExportMenu({
  kind,
  uid,
  revisionUid,
  className = "rounded border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50",
  inMenu = false,
}: {
  kind: ExportKind;
  uid: string;
  /** For a document: the revision on screen, rather than the current one. */
  revisionUid?: string | null;
  className?: string;
  /** Its three choices alone, for a "More" menu. */
  inMenu?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const printView = () => {
    const params = new URLSearchParams();
    if (revisionUid) params.set("revision", revisionUid);
    const query = params.toString();
    window.open(`/print/${kind}/${encodeURIComponent(uid)}${query ? `?${query}` : ""}`, "_blank");
    setOpen(false);
  };

  const download = (save: typeof exportApi.downloadMarkdown) => {
    setError(null);
    setOpen(false);
    save(kind, uid, revisionUid).catch(() => setError(tr("Could not export.")));
  };

  const item = "block w-full px-3 py-1.5 text-left text-sm hover:bg-slate-50";
  const choices = (
    <>
      <button type="button" role="menuitem" onClick={() => download(exportApi.downloadMarkdown)} className={item}>
        {tr("Markdown (.md)")}
      </button>
      <button type="button" role="menuitem" onClick={() => download(exportApi.downloadPdf)} className={item}>
        {tr("PDF")}
      </button>
      <button type="button" role="menuitem" onClick={printView} className={item}>
        {tr("Print")}
      </button>
    </>
  );
  if (inMenu) {
    return (
      <div role="group" aria-label={tr("Export")} className="border-b border-slate-100 py-1">
        <p className="px-3 pt-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{tr("Export")}</p>
        {choices}
        {error && <p className="px-3 text-xs text-red-600">{error}</p>}
      </div>
    );
  }
  return (
    <div ref={box} className="relative inline-block">
      <button type="button" onClick={() => setOpen((v) => !v)} className={className} aria-haspopup="menu">
        {tr("Export ▾")}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-44 rounded border border-slate-200 bg-white py-1 shadow-lg">
          {choices}
        </div>
      )}
      {error && <p className="absolute right-0 mt-1 whitespace-nowrap text-xs text-red-600">{error}</p>}
    </div>
  );
}
