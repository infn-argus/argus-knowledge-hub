import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { beamModelApi } from "../../api/client";
import type { PalsExport as Written } from "../../api/types";
import { tr } from "../../i18n";

/** A beam model written as a PALS file (.pals.yaml), and what PALS has no place for. The ARGUS model rides along
 *  in the file unless the person says not to: it holds links to equipment, which an outside reader should not get. */
export function PalsExport({ model, onClose }: { model: string; onClose: () => void }) {
  const [argus, setArgus] = useState(true);
  const [done, setDone] = useState<Written | null>(null);
  const write = useMutation({
    mutationFn: () => beamModelApi.exportPals(model, argus),
    onSuccess: (out) => { setDone(out); downloadText(out.filename, out.content, "application/yaml"); },
  });
  const lost = done?.report.lost ?? [];
  return (
    <div className="mt-1 space-y-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
      <p>{tr("PALS is an open standard for describing accelerator lattices, made to be shared between simulation programs.")}</p>
      <label className="flex items-start gap-1.5">
        <input type="checkbox" checked={argus} onChange={(e) => { setArgus(e.target.checked); setDone(null); }} className="mt-0.5" />
        <span>{tr("Keep the whole ARGUS model inside, so nothing is lost when the file comes back.")}{" "}
          <span className="text-slate-500">{tr("It includes the links to equipment: leave it out for people outside.")}</span></span>
      </label>
      <div className="flex gap-2">
        <button type="button" disabled={write.isPending} onClick={() => write.mutate()}
                className="rounded bg-slate-900 px-2 py-1 font-medium text-white disabled:bg-slate-300">
          {write.isPending ? tr("Writing…") : tr("Download PALS file")}</button>
        <button type="button" onClick={onClose} className="rounded border border-slate-300 px-2 py-1">{tr("Close")}</button>
      </div>
      {write.isError && <p className="text-rose-700">{String((write.error as Error).message ?? write.error)}</p>}
      {done && (
        <div role="status">
          <p className="text-emerald-700">{tr("{filename} downloaded: {elements} elements.", { filename: done.filename, elements: done.report.elements })}</p>
          {lost.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer">{argus ? tr("What other programs will not see ({n})", { n: lost.length }) : tr("What the file does not say ({n})", { n: lost.length })}</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-600">
                {lost.map((x) => (
                  <li key={x.what}>{lostText(x)}{x.count > 1 ? ` ×${x.count}` : ""}
                    {x.examples.length > 0 && <span className="text-slate-500">: {x.examples.join(", ")}{x.count > x.examples.length ? "…" : ""}</span>}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** The server's codes for what PALS has no place for, in the person's language. */
export function lostText(x: Written["report"]["lost"][number]): string {
  const v = x.values ?? {};
  switch (x.code) {
    case "type": return tr("the type {type}: other programs see a {kind}", { type: v.type, kind: v.kind });
    case "parameter": return tr("the parameter {name}", { name: v.name });
    case "aperture": return tr("more than one aperture, or one along part of it");
    case "formula": return tr("a formula: its number is written");
    case "variable": return tr("the unit or description of a variable");
    case "second_beam": return tr("a second beam on one path");
    case "wavelength": return tr("the beam's wavelength");
    case "join_note": return tr("a note on how two paths join");
    case "inside": return tr("what a component is inside of");
    case "mounted": return tr("what a component is mounted on");
    case "controlled": return tr("a value a controller drives");
    case "adjusted": return tr("part of what a simulation should match");
    case "dataset": return tr("a dataset not written");
    case "fields": return tr("quantities along the path");
    case "optics": return tr("optics computed along the path: a simulation works them out again");
    case "path_aperture": return tr("apertures along a path");
    case "off_path": return tr("a component on no path");
    case "states": return tr("a component's states");
    case "measures": return tr("what a diagnostic measures");
    case "material": return tr("a component's material");
    case "tags": return tr("tags");
    case "survey": return tr("survey points");
    case "equipment": return tr("links to equipment");
    default: return x.what;
  }
}

export function downloadText(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
