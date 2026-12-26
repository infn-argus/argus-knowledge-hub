import { tr } from "../i18n";

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Whether a field still holds what the assistant wrote in it; changing it makes it the person's own. */
export const wroteIt = (written: Record<string, unknown>, field: string, value: unknown) => field in written && same(written[field], value);

/** Beside a field's name: the assistant filled this in, and nobody has changed it since. */
export function AiMark({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span title={tr("Filled in by the assistant from what you wrote or added: check it. Changing it takes the mark off.")}
          className="ml-1.5 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-800" data-ai-mark="">
      {tr("✦ AI — check")}
    </span>
  );
}
