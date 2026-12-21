import { Fragment } from "react";

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"]+/gi;

/** A web address without the punctuation of the sentence around it: a final dot or comma, or a closing bracket
 *  that the address itself does not open. */
function trimAddress(url: string): string {
  let out = url;
  for (;;) {
    const last = out[out.length - 1];
    const unopened = last === ")" && out.split(")").length > out.split("(").length;
    if (!unopened && !/[.,;:!?'’”»\]]/.test(last)) return out;
    out = out.slice(0, -1);
  }
}

/** Plain text whose web addresses (http, https) are links. They open in a new tab, so that a form being filled
 *  in is not lost. Everything else stays text: no markup is read from it. */
export function LinkedText({ text }: { text: string }) {
  const parts: { text: string; href?: string }[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const href = trimAddress(m[0]);
    if (/^https?:\/*$/i.test(href)) continue;
    parts.push({ text: text.slice(at, m.index) }, { text: href, href });
    at = m.index + href.length;
  }
  parts.push({ text: text.slice(at) });
  return (
    <>
      {parts.map((p, i) => p.href ? (
        <a key={i} href={p.href} target="_blank" rel="noopener noreferrer"
           className="break-words font-medium underline underline-offset-2 hover:no-underline">{p.text}</a>
      ) : <Fragment key={i}>{p.text}</Fragment>)}
    </>
  );
}
