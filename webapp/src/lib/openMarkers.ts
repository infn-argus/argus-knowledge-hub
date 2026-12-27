import { language } from "../i18n";

/** What a rework leaves in the text where a value is missing or was deduced, in the language of the document
 *  (MARKERS in the server's doc_templates.py). */
const OPEN = /\[(?:da (?:confermare|verificare)|to (?:confirm|check))\]/g;

export const countOpen = (body: string) => (body.match(OPEN) ?? []).length;

/** The two marks as this text has them; those of the page's language if it has none. */
export function marksIn(body: string): { missing: string; deduced: string } {
  const first = body.match(OPEN)?.[0];
  return (first ? first.startsWith("[da ") : language() === "it") ? { missing: "[da confermare]", deduced: "[da verificare]" } : { missing: "[to confirm]", deduced: "[to check]" };
}
