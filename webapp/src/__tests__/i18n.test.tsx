// @ts-ignore the tool that finds the texts is plain JavaScript
import { COMPLETE, EVERYWHERE, FINISHED, plain, sources, SRC, used } from "../../scripts/i18n.mjs";
import fs from "node:fs";
import path from "node:path";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import de from "../i18n/de.json";
import es from "../i18n/es.json";
import fr from "../i18n/fr.json";
import italian from "../i18n/it.json";
import names from "../i18n/names.it.json";
import zh from "../i18n/zh.json";
import { builtIn, type Dictionary, loadLanguage, locale, ticketState, Tr, tr, trn, word } from "../i18n";
import { areas } from "../layout/AppShell";

const all = { it: italian, fr, de, es, zh } as Record<string, Dictionary>;
type Use = { text: string; one?: string | null; line: number; danger?: boolean };
const uses: (Use & { file: string })[] = sources().flatMap((file: string) => (used(file) as Use[]).map((u) => ({ ...u, file })));
/** What a translation must keep: its {values} and its <elements>. */
const marks = (s: string) => (s.match(/\{\w+\}|<\/?\w+\/?>/g) ?? []).sort().join(" ");

afterEach(() => loadLanguage("en"));

describe.each(Object.keys(all))("the texts in %s", (code) => {
  const have = all[code];
  it("are all there, and none is left over", () => {
    const wanted = new Set(uses.map((u) => u.text));
    const needed = new Set(uses.filter((u) => COMPLETE.includes(code) || EVERYWHERE.some((f: string) => u.file.endsWith("/" + f))).map((u) => u.text));
    expect([...needed].filter((t) => !(t in have)), "missing: node scripts/i18n.mjs missing").toEqual([]);
    expect(Object.keys(have).filter((t) => !wanted.has(t)), "no page uses these any more").toEqual([]);
  });

  it("keep the values and the elements of the English", () => {
    for (const u of uses) {
      const t = have[u.text];
      if (t === undefined) continue;
      const forms = typeof t === "string" ? [t] : [t.other, ...(t.one === undefined ? [] : [t.one])];
      for (const f of forms) expect(marks(f), `${code}: ${u.text}`).toBe(marks(u.text));
      expect(forms.every((f) => f.trim()), `${code}: ${u.text}`).toBe(true);
      expect(u.one ? code === "zh" || typeof t !== "string" : typeof t === "string", `one and several, ${code}: ${u.text}`).toBe(true);
    }
  });
});

describe("the names of ARGUS's own types and fields", () => {
  it("are the same in the web app and in the server", () => {
    const server = path.resolve("../backend/app/i18n/names.it.json");
    if (fs.existsSync(server)) expect(JSON.parse(fs.readFileSync(server, "utf8"))).toEqual(names);
  });
  it("follow the language, with a unit left as it is, and a workspace's own name untouched", async () => {
    await loadLanguage("it");
    expect(builtIn("Ion Pump")).toBe("Pompa ionica");
    expect(builtIn("Pumping speed (l/s)")).toBe("Velocità di pompaggio (l/s)");
    expect(builtIn("located in")).toBe("si trova in");
    expect(builtIn("A bending\n  magnet.")).toBe("Un magnete che curva il fascio.");
    expect(builtIn("Our own box")).toBe("Our own box");
    await loadLanguage("en");
    expect(builtIn("Ion Pump")).toBe("Ion Pump");
  });
});

describe("the state of a ticket", () => {
  it("is named as its workflow names it, and a workspace's own stays as written", async () => {
    await loadLanguage("it");
    expect(["new", "in_progress", "resolved", "assessed", "requested"].map(ticketState)).toEqual(["Nuova", "In corso", "Risolta", "Valutata", "Richiesta"]);
    expect(ticketState("held_by_vendor")).toBe("held by vendor");
    await loadLanguage("en");
    expect(ticketState("in_progress")).toBe("in progress");
  });
});

describe("the pages", () => {
  it("that are finished have no plain text left", () => {
    expect(FINISHED.flatMap((f: string) => plain(SRC + f))).toEqual([]);
  });
  it("say themselves which translated question destroys something: its words no longer do", () => {
    expect(uses.filter((u) => u.danger)).toEqual([]);
  });
});

describe("a language", () => {
  it("is read in the texts, the menu, numbers and the page's own language", async () => {
    await loadLanguage("it");
    expect(tr("Cancel")).toBe("Annulla");
    expect(tr("Group {name}", { name: "{x}" })).toBe("Gruppo {x}");
    expect(trn(1, "{n} asset", "{n} assets")).toBe("1 apparato");
    expect(trn(12000, "{n} asset", "{n} assets")).toBe("12.000 apparati");
    expect(areas(null, 0).map((a) => a.label)).toContain("Segnalazioni");
    expect(document.documentElement.lang).toBe("it-IT");
    await loadLanguage("zh");
    expect(trn(1, "{n} asset", "{n} assets")).toBe("1 项资产");
    await loadLanguage("en");
    expect(tr("Cancel")).toBe("Cancel");
    expect(locale()).toBeUndefined();
  });
  it("counts as it counts: none is one in French, several in Italian", async () => {
    await loadLanguage("fr");
    expect(trn(0, "{n} asset", "{n} assets")).toBe("0 équipement");
    await loadLanguage("it");
    expect(trn(0, "{n} asset", "{n} assets")).toBe("0 apparati");
  });
  it("shows a text it does not have in English, and a workspace's own word as written", async () => {
    await loadLanguage("de");
    expect(tr("Not translated {n}", { n: 1 })).toBe("Not translated 1");
    expect(word("in_progress")).toBe("in Arbeit");
    expect(word("Closed")).toBe("Geschlossen");
    expect(word("Waiting_for vendor X")).toBe("Waiting for vendor X");
  });
  it("puts the elements of a sentence where it wants them, and a name's own marks stay text", async () => {
    await loadLanguage("zh");
    const { container } = render(<Tr text="Attached to <port/> on <unit/>" tags={{ port: () => <i>P1</i>, unit: () => <b>U1</b> }} />);
    expect(container.innerHTML).toBe("已连接到 <b>U1</b> 的 <i>P1</i>");
    const second = render(<Tr text="In <a>{name}</a>" values={{ name: "<b>x</b>" }} tags={{ a: (c) => <a>{c}</a> }} />);
    expect(second.container.textContent).toBe("位于 <b>x</b>");
  });
});
