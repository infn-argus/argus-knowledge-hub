import { useEffect, useRef, useState } from "react";
import { tr } from "../i18n";

/** A line of a "More" menu. */
export const MENU_ITEM = "block w-full px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50";

/** "⋯": what is done now and then with a record (export, copy, delete), kept away from what is done every day, so that
 *  Delete is never beside Edit. A click elsewhere, or Escape, closes it. */
export function MoreMenu({ children, className = "rounded border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50", label }: {
  children: (close: () => void) => React.ReactNode; className?: string; /** What is in it, when not "More actions". */ label?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div ref={box} className="relative inline-block">
      <button type="button" onClick={() => setOpen((v) => !v)} className={className} aria-haspopup="menu" aria-expanded={open}
              aria-label={label ?? tr("More actions")} title={label ?? tr("More actions")}>⋯</button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-56 rounded border border-slate-200 bg-white py-1 shadow-lg">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
