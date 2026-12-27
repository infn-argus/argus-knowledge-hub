/**
 * The languages of the interface (docs/languages.md). The English text is written where it is used and is the key
 * of its translations, one file per language in this folder:
 *
 *   tr("Open tickets")                                  a text
 *   tr("{n} of {total} done", { n, total })             with values in it, wherever the language puts them
 *   trn(n, "{n} ticket", "{n} tickets")                 one or several ({n} is the number, written as here)
 *   <Tr text="Sent to <b>{who}</b>" values={{ who }} tags={{ b: (c) => <b>{c}</b> }} />   with elements in it
 *   msg("Asset")                                        marks a text kept in a constant; tr(THAT) shows it
 *
 * A text a language does not have yet is shown in English. What people write (names, documents, tickets) is never
 * translated. The language is known before the first render and changing it loads the page again, so a text may be
 * read anywhere, also outside a component.
 */
import { Fragment, type ReactNode } from "react";

export const LANGUAGES = [
  { code: "en", name: "English", reviewed: true },
  { code: "it", name: "Italiano", reviewed: false },
  { code: "fr", name: "Français", reviewed: false },
  { code: "de", name: "Deutsch", reviewed: false },
  { code: "es", name: "Español", reviewed: false },
  { code: "zh", name: "简体中文", reviewed: false },
] as const;
export type Language = (typeof LANGUAGES)[number]["code"];
/** A translation: a text, or for a number the text for each plural form the language has. */
export type Entry = string | { one?: string; other: string };
export type Dictionary = Record<string, Entry>;
type Values = Record<string, string | number | null | undefined>;

const KEY = "argus.language";
const LOCALE: Record<Language, string> = { en: "en", it: "it-IT", fr: "fr-FR", de: "de-DE", es: "es-ES", zh: "zh-CN" };
const FILES: Record<Exclude<Language, "en">, () => Promise<{ default: Dictionary }>> = {
  it: () => import("./it.json"), fr: () => import("./fr.json"), de: () => import("./de.json"),
  es: () => import("./es.json"), zh: () => import("./zh.json"),
};

let current: Language = "en";
let texts: Dictionary = {};
let names: Record<string, string> = {};

export const isLanguage = (x: unknown): x is Language => LANGUAGES.some((l) => l.code === x);
export const language = (): Language => current;
/** For dates and numbers: the chosen language's, or for English the browser's own (British and American differ). */
export const locale = (): string | undefined => (current === "en" ? undefined : LOCALE[current]);

/** The language last used in this browser; English until one is chosen. */
export function savedLanguage(): Language {
  try { const s = localStorage.getItem(KEY); return isLanguage(s) ? s : "en"; } catch { return "en"; }
}

export function saveLanguage(l: Language): void {
  try { localStorage.setItem(KEY, l); } catch { /* this browser forgets it; the account does not */ }
}

/** Loads a language's texts. Without them (no network, an old page after a release) the page still opens, in English. */
export async function loadLanguage(l: Language): Promise<void> {
  try {
    texts = l === "en" ? {} : (await FILES[l]()).default;
    names = l === "it" ? (await import("./names.it.json")).default : {};
    current = l;
  } catch {
    texts = {};
    names = {};
    current = "en";
  }
  document.documentElement.lang = LOCALE[current];
}

const fill = (text: string, values?: Values) =>
  values ? text.replace(/\{(\w+)\}/g, (all, k: string) => (k in values ? String(values[k] ?? "") : all)) : text;

export const msg = (text: string): string => text;

export function tr(text: string, values?: Values): string {
  const t = Object.prototype.hasOwnProperty.call(texts, text) ? texts[text] : undefined;
  return fill(typeof t === "string" ? t : text, values);
}

/** The text for this many, its values still to be filled in. */
function many(n: number, one: string, other: string): string {
  const t = Object.prototype.hasOwnProperty.call(texts, other) ? texts[other] : undefined;
  if (t === undefined) return n === 1 ? one : other;
  if (typeof t === "string") return t;
  return new Intl.PluralRules(LOCALE[current]).select(n) === "one" ? t.one ?? t.other : t.other;
}

export function trn(n: number, one: string, other: string, values?: Values): string {
  return fill(many(n, one, other), { n: n.toLocaleString(locale()), ...values });
}

/** A sentence with elements in it (`n` and `one` as in trn): `<b>…</b>` in the text is given to `tags.b`, `<x/>` to `tags.x` with nothing. */
export function Tr({ text, one, n, values, tags }: {
  text: string; one?: string; n?: number; values?: Values; tags: Record<string, (children: ReactNode) => ReactNode>;
}) {
  if (n === undefined || one === undefined) return <>{pieces(tr(text), values, tags)}</>;
  return <>{pieces(many(n, one, text), { n: n.toLocaleString(locale()), ...values }, tags)}</>;
}

function pieces(text: string, values: Values | undefined, tags: Record<string, (children: ReactNode) => ReactNode>): ReactNode[] {
  const out: ReactNode[] = [];
  const find = /<(\w+)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  let at = 0;
  for (let m = find.exec(text); m; m = find.exec(text)) {
    if (m.index > at) out.push(fill(text.slice(at, m.index), values));
    const inside = m[2] === undefined ? null : pieces(m[2], values, tags);
    out.push(<Fragment key={m.index}>{tags[m[1]] ? tags[m[1]](inside) : inside}</Fragment>);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(fill(text.slice(at), values));
  return out;
}

/** A word of a fixed vocabulary as the records hold it ("in_progress", "Closed"): i18n/words.ts. One of a workspace's
 *  own stays as its people wrote it. */
export function word(value: string): string {
  const said = value.replace(/_/g, " ");
  const same = tr(said);
  if (same !== said) return same;
  const low = said.toLowerCase(), t = tr(low);
  return t === low ? said : said[0] === low[0] ? t : t.charAt(0).toUpperCase() + t.slice(1);
}

/** A name ARGUS's own packages give: of a type, a field, a choice, a relation (i18n/names.<language>.json). A name with
 *  a unit or a note in brackets is translated without it: "Pumping speed (l/s)". One a workspace made stays as it is. */
export function builtIn(name: string): string {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(names, k);
  const line = name.replace(/\s+/g, " ").trim();   // a description may be written over several lines
  if (has(line)) return names[line];
  const m = name.match(/^(.+?)( \(.+\))$/);
  if (m && has(m[1])) return names[m[1]] + m[2];
  const plain = name.replace(/-/g, " ");
  return has(plain) ? names[plain] : name;
}

/** The state of a ticket ("in_progress"), as its workflow names it: "Nuova", not the "nuovo" of a record. One a workspace
 *  made stays as it is. */
export function ticketState(state: string): string {
  const said = state.replace(/_/g, " "), name = said.charAt(0).toUpperCase() + said.slice(1), t = builtIn(name);
  return t === name ? word(state) : t;
}

/** A type with the types it is under: "Item › Asset › Pump". */
export function builtInPath(path: string): string {
  return path.split(" › ").map(builtIn).join(" › ");
}

/** The name of a role ARGUS ships. "Reporter" is also a field of a ticket, with another translation. */
export function roleName(name: string): string {
  const own = builtIn(`role: ${name}`);
  return own.startsWith("role: ") ? builtIn(name) : own;
}
