/**
 * Texts for translation (docs/languages.md).
 *   node scripts/i18n.mjs wrap <file…>   puts tr() around the plain texts of a page and lists what needs a person
 *   node scripts/i18n.mjs texts <file…>  the same, and the sentences kept in variables: look at what it changed
 *   node scripts/i18n.mjs imports <file…>  rewrites their import of src/i18n after a change by hand
 *   node scripts/i18n.mjs missing        the texts each language lacks, as JSON
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/** The languages that must have every text; the others need those of the pages below and are in English elsewhere. */
export const COMPLETE = ["it"];

/** The pages wholly in every language. */
export const EVERYWHERE = [
  "layout/AppShell.tsx",
  "layout/settings.tsx",
  "pages/settings/Settings.tsx",
  "pages/map/PlansPage.tsx",
  "i18n/connections.tsx",
  "components/WorkspaceSwitcher.tsx",
  "components/hub/CommandPalette.tsx",
  "components/hub/WorkflowPanels.tsx",
  "lib/dialogs.tsx",
  "pages/Dashboard.tsx",
  "components/hub/StartHere.tsx",
  "components/hub/ui.tsx",
  "components/demo/DemoTour.tsx",
  "pages/assets/Detail.tsx",
  "components/hub/ContextPanels.tsx",
  "components/hub/EquipmentPanels.tsx",
  "components/hub/LedgerPanels.tsx",
  "components/hub/ConnectivityPanels.tsx",
  "components/assets/AssetDocumentLinker.tsx",
  "components/LocationCard.tsx",
  "components/IndoorCard.tsx",
  "components/WhereCard.tsx",
  "components/MoreMenu.tsx",
  "components/assets/AssetMenu.tsx",
  "components/SizeCard.tsx",
  "components/RackCard.tsx",
  "components/AssetSharing.tsx",
  "components/SemanticRelated.tsx",
  "components/FollowButton.tsx",
  "components/ExportMenu.tsx",
  "components/OwnerBadge.tsx",
  "components/ImageSlot.tsx",
  "components/AttributeValue.tsx",
  "components/ModelComponents.tsx",
  "components/LabelCode.tsx",
  "components/LabelScanner.tsx",
  "components/RelationGraph.tsx",
  "components/SuggestFromFile.tsx",
  "components/TransferItemAction.tsx",
  "components/FullPage.tsx",
  "components/GroupedRecords.tsx",
];


// Tests and commands both run in webapp/ (under vitest a URL here is the served one, not the file).
export const SRC = path.resolve("src") + path.sep;
export const words = (s) => /[A-Za-z]{2,}/.test(s.replace(/\{\w+\}|<\/?\w+\/?>/g, ""));
export const DANGER = /delete|remove|revoke|retire|cannot be undone|permanently|take .* (out|away|off)/i;
const FAILURE = /fail|could not|cannot|error|refus|not allowed|denied/i;
const SHOWN = /^(title|placeholder|label|aria-label|alt|hint|heading|subtitle|text|note|empty|fallbackText)$/;
const SHOWN_PROP = /^(title|label|hint|why|explain|subtitle)$/;

export function sources(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? (/^(__tests__|test)$/.test(e.name) ? [] : sources(p)) : /\.tsx?$/.test(e.name) && !/i18n\/index/.test(p) ? [p] : [];
  });
}

/** Files whose plain English stays: a style sheet, the author's name, an identifier. */
const AS_IS = ["pages/Print.tsx", "pages/about/About.tsx", "pages/beam/BeamModelEditorV2.tsx"];
/** Every page: a text left in plain English fails the tests (i18n.test.tsx). */
export const FINISHED = sources().map((f) => f.slice(SRC.length)).filter((f) => !AS_IS.includes(f));
const parse = (file) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true,
  file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** Every text a file asks a translation for: [{ text, one?, line, danger }]. */
export function used(file) {
  const s = parse(file), out = [];
  const at = (n) => s.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const literal = (n) => {
    if (!n) return null;
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isParenthesizedExpression(n)) return literal(n.expression);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = literal(n.left), b = literal(n.right);
      return a === null || b === null ? null : a + b;
    }
    return null;
  };
  (function visit(n) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const f = n.expression.text;
      if (f === "tr" || f === "msg") { const t = literal(n.arguments[0]); if (t !== null) out.push({ text: t, line: at(n) }); }
      if (f === "trn") { const one = literal(n.arguments[1]), t = literal(n.arguments[2]); if (t !== null) out.push({ text: t, one, line: at(n) }); }
      if (f === "ask" && n.arguments.length === 1 && ts.isCallExpression(n.arguments[0])) {
        const t = literal(n.arguments[0].arguments[0]);
        if (t && DANGER.test(t)) out.push({ text: t, line: at(n), danger: true });
      }
    }
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "Tr") {
      const a = n.attributes.properties.find((p) => p.name?.getText() === "text")?.initializer;
      const e = a && ts.isJsxExpression(a) ? a.expression : a;
      const o = n.attributes.properties.find((p) => p.name?.getText() === "one")?.initializer, one = literal(o && ts.isJsxExpression(o) ? o.expression : o);
      for (const x of e && ts.isConditionalExpression(e) ? [e.whenTrue, e.whenFalse] : [e]) {
        const t = literal(x);
        if (t !== null) out.push({ text: t, line: at(n), ...(one === null ? {} : { one }) });
      }
    }
    ts.forEachChild(n, visit);
  })(s);
  return out;
}

const spaces = (s) => s.split("\n").map((l, i, all) => (i ? l.replace(/^[ \t]+/, "") : l).replace(i < all.length - 1 ? /[ \t]+$/ : /$^/, ""))
  .filter((l) => l !== "").join(" ");
const q = (s) => JSON.stringify(s);

/** The import of what a file uses of src/i18n, kept right. */
function imported(file, text) {
  const had = text.match(/^import \{([^}]*)\} from "[./]+i18n";\n/m)?.[1].split(",").map((x) => x.trim()).filter(Boolean) ?? [];
  const names = [...new Set([...had, ...["builtIn", "builtInPath", "locale", "msg", "roleName", "Tr", "tr", "trn", "word"].filter((x) => new RegExp(x === "Tr" ? "<Tr\\b" : `(?<![.\\w])${x}\\(`).test(text))])].sort();
  const from = path.relative(path.dirname(file), path.join(SRC, "i18n")).replace(/^(?!\.)/, "./");
  text = text.replace(/^import \{[^}]*\} from "[./]+i18n";\n/m, "");
  const imports = [...text.matchAll(/^import [\s\S]*?;$/gm)];
  const last = imports[imports.length - 1], end = last ? last.index + last[0].length : 0;
  const line = `import { ${names.join(", ")} } from "${from}";`;
  return names.length === 0 ? text : end === 0 ? `${line}\n${text}` : `${text.slice(0, end)}\n${line}${text.slice(end)}`;
}

const ENTITY = { apos: "'", quot: '"', amp: "&", lt: "<", gt: ">", nbsp: "\u00a0", hellip: "…", middot: "·", rarr: "→", larr: "←", ldquo: "“", rdquo: "”", rsquo: "’", lsquo: "‘", ndash: "–", mdash: "—", times: "×" };
const entities = (t) => t.replace(/&(\w+);/g, (all, k) => ENTITY[k] ?? all);
const INLINE = /^(span|b|strong|em|i|a|Link|code|kbd|abbr|small|sup|sub|time|u|Mono)$/;
/** An element inside a sentence; one that starts a line of its own is a text of its own. */
const inline = (n) => ts.isJsxElement(n) && INLINE.test(n.openingElement.tagName.getText()) && !/["\s](block|flex|grid)["\s]/.test(n.openingElement.getText());
const TAG = { a: "a", Link: "a", b: "b", strong: "b", em: "i", i: "i", code: "c", Mono: "c", kbd: "k", span: "s" };

/** What reads like a sentence but is not one for people: selectors, addresses, samples of code and of data, stored values. */
const CODE = /^[<./#-]|leaflet|zoomend|noopener|caget|ORDER BY|~ |project in|status in|updated >=|ARGUS_TOKEN|screenshot-|^(manage members|publish git|Product Model|Photon Beam|Engineered Item|Other Equipment|Safety Document|Work Instruction|merged from the review queue|Divisione Acceleratori|BTF \/ Beam Test Facility)$|^Already tried|^Da: |(^| )(flex|text-|rounded|border|px-|w-|bg-|mt-|grid|font-|hover:|absolute|outline|cursor-|inline-block|h-)/;

function look(file, everything = false) {
  const s = parse(file), edits = [], left = [];
  const line = (n) => s.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const tell = (n, why) => left.push(`${path.relative(SRC, file)}:${line(n)} ${why}: ${n.getText().replace(/\s+/g, " ").slice(0, 150)}`);
  const inFunction = (n) => { for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return true; return false; };
  const bare = (n) => { while (ts.isParenthesizedExpression(n)) n = n.expression; return n; };
  const source = (n) => n.getText().replace(/\.toLocale(Date|Time)?String\((undefined|\[\])?\)/g, ".toLocale$1String(locale())")
    .replace(/\.toLocale(Date|Time)?String\((undefined|\[\]),/g, ".toLocale$1String(locale(),");
  const nameOf = (e, taken, reserved) => {
    let n = e;
    while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
    if (ts.isBinaryExpression(n)) n = n.left;
    if (ts.isCallExpression(n)) n = n.arguments.length && !ts.isPropertyAccessExpression(n.expression) ? n.arguments[0] : ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : n.expression;
    let id = ts.isPropertyAccessExpression(n) ? n.name.text : ts.isIdentifier(n) ? n.text : "value";
    if (id === "length" || id === "size") id = "n";
    id = id.replace(/\W/g, "") || "value";
    if (id === reserved) id = "count";
    let k = id;
    for (let i = 2; k in taken && taken[k] !== source(e); i++) k = id + i;
    taken[k] = source(e);
    return k;
  };
  const list = (o) => Object.entries(o).map(([k, v]) => (k === v ? k : `${k}: ${v}`)).join(", ");

  // A text is taken apart into { t: text }, { v: value }, { c: condition, a, b } (words that depend on it) and
  // { e: element, in: its own parts } or { x: element or expression left whole }.
  const hasWords = (p) => p.some((x) => x.t !== undefined ? words(x.t) : x.c ? hasWords(x.a) || hasWords(x.b) : x.e ? hasWords(x.in) : false);
  const simple = (p) => p.every((x) => x.t !== undefined || x.v);
  const ofExpression = (n) => {
    n = bare(n);
    if (ts.isStringLiteralLike(n)) return n.text ? [{ t: n.text }] : [];
    if (n.kind === ts.SyntaxKind.NullKeyword || n.getText() === "undefined") return [];
    if (ts.isTemplateExpression(n)) return [{ t: n.head.text }, ...n.templateSpans.flatMap((x) => [...ofExpression(x.expression), { t: x.literal.text }])].filter((x) => x.t !== "");
    if (ts.isConditionalExpression(n)) return [{ c: n.condition, a: ofExpression(n.whenTrue), b: ofExpression(n.whenFalse) }];
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText();
      if (op === "&&") return [{ c: n.left, a: ofExpression(n.right), b: [] }];
      if (op === "+") { const l = ofExpression(n.left), r = ofExpression(n.right); if ([...l, ...r].some((x) => x.t !== undefined || x.c)) return [...l, ...r]; }
    }
    if (ts.isJsxFragment(n)) return ofChildren(n.children);
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) return [ofElement(n)];
    if (/<\w|<>/.test(n.getText()) && !/^[\w.()!?\s]*<\s*\w/.test(n.getText())) return [{ x: n }];
    return [{ v: n }];
  };
  const ofElement = (n) => {
    if (ts.isJsxElement(n) && inline(n)) {
      const inside = ofChildren(n.children);
      if (hasWords(inside) && simple(inside)) return { e: n, in: inside };
    }
    return { x: n };
  };
  const ofChildren = (children) => children.flatMap((c) => {
    if (ts.isJsxText(c)) { const t = entities(spaces(c.text)); return t ? [{ t }] : []; }
    if (ts.isJsxExpression(c)) return c.expression ? ofExpression(c.expression) : [];
    return [ofElement(c)];
  });

  const conditions = (p, out = []) => { for (const x of p) if (x.c) { if (!out.some((o) => o.getText() === x.c.getText())) out.push(x.c); conditions(x.a, out); conditions(x.b, out); } return out; };
  const settle = (p, c, yes) => p.flatMap((x) => (!x.c ? [x] : x.c.getText() === c ? settle(yes ? x.a : x.b, c, yes) : [{ ...x, a: settle(x.a, c, yes), b: settle(x.b, c, yes) }]));
  const many = (c) => { const m = c.getText().match(/^([\s\S]+?)\s*(===|!==|>|<=)\s*1$/); return m && !/&&|\|\|/.test(m[1]) ? { n: m[1], oneIsTrue: m[2] === "===" || m[2] === "<=" } : null; };
  const flat = (p, count) => {
    const values = {}, tags = {};
    const strip = (t) => t.replace(/\.toLocaleString\(locale\(\)\)$/, "").replace(/^\((.*)\)$/, "$1");
    const say = (q) => q.map((x) => {
      if (x.t !== undefined) return x.t;
      if (x.v) return count !== undefined && strip(source(x.v)) === strip(count) ? "{n}" : `{${nameOf(x.v, values, count === undefined ? "" : "n")}}`;
      const el = x.e ?? x.x, tag = ts.isJsxElement(el) ? TAG[el.openingElement.tagName.getText()] ?? "x" : "x";
      const code = x.e ? `(c) => ${el.openingElement.getText()}{c}${el.closingElement.getText()}` : `() => ${ts.isJsxElement(el) || ts.isJsxSelfClosingElement(el) ? el.getText() : `<>{${el.getText()}}</>`}`;
      let k = tag; for (let i = 2; k in tags && tags[k] !== code; i++) k = tag + i;
      tags[k] = code;
      return x.e ? `<${k}>${say(x.in)}</${k}>` : `<${k}/>`;
    }).join("");
    return { text: say(p).replace(/ {2,}/g, " ").trim(), values, tags };
  };
  /** The code that says these parts: an expression, or with elements a <Tr>. */
  const say = (p, node) => {
    const cs = conditions(p);
    if (!hasWords(p)) return null;
    if (cs.length > 3) { tell(node, "elements in a text"); return null; }
    const last = cs.filter(many).pop(), first = cs.find((c) => c !== last);
    if (first) {
      const c = first.getText(), a = settle(p, c, true), b = settle(p, c, false);
      const part = (q) => say(q, node) ?? (q.length ? (simple(q) ? "`" + q.map((x) => x.t ?? `\${${source(x.v)}}`).join("") + "`" : null) : '""');
      const l = part(a), r = part(b);
      return l === null || r === null ? (tell(node, "elements in a text"), null) : `${c} ? ${l} : ${r}`;
    }
    if (last) {
      const m = many(last), c = last.getText(), one = flat(settle(p, c, m.oneIsTrue), m.n), other = flat(settle(p, c, !m.oneIsTrue), m.n);
      const values = { ...one.values, ...other.values }, tags = { ...one.tags, ...other.tags };
      if (Object.keys(tags).length) return `<Tr n={${m.n}} one=${attr(one.text)} text=${attr(other.text)}${Object.keys(values).length ? ` values={{ ${list(values)} }}` : ""} tags={{ ${list(tags)} }} />`;
      return `trn(${m.n}, ${q(one.text)}, ${q(other.text)}${Object.keys(values).length ? `, { ${list(values)} }` : ""})`;
    }
    const { text, values, tags } = flat(p);
    if (Object.keys(tags).length) return `<Tr text=${attr(text)}${Object.keys(values).length ? ` values={{ ${list(values)} }}` : ""} tags={{ ${list(tags)} }} />`;
    return `tr(${q(text)}${Object.keys(values).length ? `, { ${list(values)} }` : ""})`;
  };
  const attr = (t) => (/["\\{]/.test(t) ? `{${q(t)}}` : `"${t}"`);
  /** Separators between facts are not part of a text: " · ". */
  const around = (p) => {
    let a = "", b = "";
    p = [...p];
    const f = p[0], l = () => p[p.length - 1];
    if (f?.t !== undefined) { a = f.t.match(/^[\s·]*/)[0]; p[0] = { t: f.t.slice(a.length) }; }
    if (l()?.t !== undefined) { b = l().t.match(/[\s·]*$/)[0]; p[p.length - 1] = { t: l().t.slice(0, l().t.length - b.length) }; }
    return [a, p.filter((x) => x.t !== ""), b];
  };
  const expression = (n) => {
    const [a, p, b] = around(ofExpression(n));
    if (!hasWords(p) || p.some((x) => x.x || x.e)) return null;
    const code = say(p, n);
    if (!code) return null;
    const inner = (a || b) && /^[^(]*\?/.test(code) ? `(${code})` : code;
    return (a ? `${q(a)} + ` : "") + inner + (b ? ` + ${q(b)}` : "");
  };
  /** Wraps the texts an expression may come to, through conditions. */
  const shown = (n) => {
    if (!n) return;
    if (ts.isParenthesizedExpression(n)) return shown(n.expression);
    if (ts.isConditionalExpression(n) && !(many(n.condition) && ts.isStringLiteralLike(bare(n.whenTrue)))) { shown(n.whenTrue); shown(n.whenFalse); return; }
    if (ts.isBinaryExpression(n) && ["&&", "||", "??"].includes(n.operatorToken.getText())) {
      if (n.operatorToken.getText() !== "&&") shown(n.left);
      shown(n.right); return;
    }
    if (!ts.isStringLiteralLike(n) && !ts.isTemplateExpression(n) && !ts.isBinaryExpression(n) && !ts.isConditionalExpression(n)) return;
    const code = expression(n);
    if (code) edits.push([n.getStart(), n.getEnd(), code]);
  };
  const covered = new Set();
  const children = (parent) => {
    let run = [];
    const flush = () => {
      const r = run; run = [];
      while (r.length && !ts.isJsxText(r[0]) && !hasWords(ofChildren([r[0]]))  && !(ts.isJsxExpression(r[0]) && ofChildren([r[0]])[0]?.v)) r.shift();
      while (r.length && !ts.isJsxText(r[r.length - 1]) && !hasWords(ofChildren([r[r.length - 1]])) && !(ts.isJsxExpression(r[r.length - 1]) && ofChildren([r[r.length - 1]])[0]?.v)) r.pop();
      if (!r.some((c) => hasWords(ofChildren([c]).filter((x) => x.t !== undefined || x.c)))) return;
      // One expression, or several texts of which some are shown: each is looked at on its own.
      if (r.every((c) => ts.isJsxExpression(c) ? r.length === 1 || ofChildren([c]).every((x) => x.c) : ts.isJsxText(c) && !c.text.trim())) return;
      // Facts between " · " are texts of their own.
      const facts = [[]];
      for (const x of ofChildren(r)) {
        if (x.t === undefined) { facts[facts.length - 1].push(x); continue; }
        x.t.split(/(\s*·\s*)/).forEach((t, i) => { if (i % 2) facts.push(" · ", []); else if (t) facts[facts.length - 1].push({ t }); });
      }
      const all = facts.map((p) => {
        if (typeof p === "string") return `{${q(p)}}`;
        if (!p.length) return "";
        const [a, inner, b] = around(p);
        const raw = (x) => x.t !== undefined ? (x.t ? `{${q(x.t)}}` : "") : x.v ? `{${source(x.v)}}` : x.c ? `{${x.c.getText()} && ""}` : ts.isJsxElement(x.e ?? x.x) || ts.isJsxSelfClosingElement(x.e ?? x.x) ? (x.e ?? x.x).getText() : `{${x.x.getText()}}`;
        if (!hasWords(inner)) return inner.some((x) => x.c) ? null : p.map(raw).join("");
        const code = say(inner, parent);
        return code === null ? null : (a ? '{" "}' : "") + (code.startsWith("<Tr ") ? code : `{${code}}`) + (b ? '{" "}' : "");
      });
      if (all.some((x) => x === null)) { tell(parent, "elements in a text"); return; }
      const first = r[0], last = r[r.length - 1];
      const pre = ts.isJsxText(first) ? first.text.match(/^\s*/)[0] : "", post = ts.isJsxText(last) ? last.text.match(/\s*$/)[0] : "";
      let out = all.join("").replace(/\{" · "\}\{" "\}/g, '{" · "}').replace(/\{" "\}\{" · "\}/g, '{" · "}');
      if (first === parent.children[0]) out = out.replace(/^\{" "\}/, "");
      if (last === parent.children[parent.children.length - 1]) out = out.replace(/\{" "\}$/, "");
      r.forEach((c) => covered.add(c));
      edits.push([first.pos, last.end, (pre.includes("\n") ? pre : "") + out + (post.includes("\n") ? post : "")]);
    };
    for (const c of parent.children) {
      if (ts.isJsxText(c) || ts.isJsxExpression(c)) {
        const parts = ts.isJsxExpression(c) ? ofChildren([c]) : [];
        // Blocks and lists stand by themselves, and so does what is only shown sometimes and starts a sentence of its own.
        const block = (p) => p.some((x) => (x.x && !inline(x.x)) || (x.c && (block(x.a) || block(x.b))));
        const own = parts.length === 1 && parts[0].c && [parts[0].a, parts[0].b].every((p) => !p.length || /^\s*·|^\s+[A-Z(—]/.test(p[0].t ?? "") || (p[0].e ?? p[0].x)) && !many(parts[0].c);
        if (block(parts) || own) flush(); else run.push(c);
      } else {
        if (inline(c) && !/aria-hidden/.test(c.openingElement.getText())) run.push(c); else flush();
      }
    }
    flush();
  };
  (function visit(n) {
    if (covered.has(n)) return;
    if (ts.isCallExpression(n) && /^(tr|trn|msg)$/.test(n.expression.getText())) return void (everything && n.arguments.slice(1).filter((a) => !ts.isStringLiteralLike(a)).forEach(visit));
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      if (n.openingElement && /^(code|kbd|pre|Mono)$/.test(n.openingElement.tagName.getText())) return;
      children(n);
    }
    if (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent)) shown(n.expression);
    // Already a text for translation; a sample of data to type is the same in every language.
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "Tr") {
      return ts.forEachChild(n.attributes, (p) => { if (!/^(text|one)$/.test(p.name?.getText())) visit(p); });
    }
    if (ts.isJsxAttribute(n) && SHOWN.test(n.name.getText()) && n.initializer) {
      if (ts.isStringLiteral(n.initializer)) {
        if (words(n.initializer.text)) edits.push([n.initializer.getStart(), n.initializer.getEnd(), `{tr(${q(entities(n.initializer.text))})}`]);
      } else if (ts.isJsxExpression(n.initializer)) shown(n.initializer.expression);
    }
    if (ts.isPropertyAssignment(n) && SHOWN_PROP.test(n.name.getText())) {
      if (inFunction(n)) shown(n.initializer);
      else if (ts.isStringLiteralLike(n.initializer) && words(n.initializer.text)) {
        edits.push([n.initializer.getStart(), n.initializer.getEnd(), `tr(${q(n.initializer.text)})`]);
      }
    }
    if (ts.isCallExpression(n)) {
      const f = n.expression.getText(), a = n.arguments[0];
      if (/^(ask|askText|notify|showToast|set\w*(Error|Problem|Message|Note))$/.test(f) && a) {
        const said = a.getText();
        shown(a);
        if (f === "ask" && n.arguments.length === 1 && DANGER.test(said)) edits.push([a.getEnd(), a.getEnd(), ", { danger: true }"]);
        if (f === "notify" && n.arguments.length === 1 && FAILURE.test(said)) edits.push([a.getEnd(), a.getEnd(), ', "error"']);
      }
      if (ts.isPropertyAccessExpression(n.expression) && /^toLocale(Date|Time)?String$/.test(n.expression.name.text)) {
        if (!n.arguments.length) edits.push([n.getEnd() - 1, n.getEnd() - 1, "locale()"]);
        else if (/^(undefined|\[\])$/.test(a.getText())) edits.push([a.getStart(), a.getEnd(), "locale()"]);
      }
    }
    // Asked for: also the sentences outside the page's own markup, in functions. The rest is told.
    if (everything && (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && !(ts.isJsxAttribute(n.parent) || ts.isImportDeclaration(n.parent) || ts.isLiteralTypeNode(n.parent) || ts.isPropertyAssignment(n.parent) && n.parent.name === n)) {
      const said = ofExpression(n).map((x) => x.t ?? (x.c ? " " : "0")).join("");
      const compared = ts.isBinaryExpression(n.parent) && /^[!=]==?$/.test(n.parent.operatorToken.getText()) || ts.isCaseClause(n.parent) || ts.isCallExpression(n.parent) && /\.(includes|startsWith|replace|split|test|querySelector\w*|getItem|setItem|on|createElement)$/.test(n.parent.expression.getText());
      if (/[A-Za-z]{3,} [A-Za-z(]/.test(said) && !CODE.test(said) && !compared) {
        shown(n);
      }
    }
    ts.forEachChild(n, visit);
  })(s);
  // What lies inside a larger change was taken up in it, or is looked at again in the next round.
  return { text: s.text, edits: edits.filter(([a, b], i) => !edits.some(([c, d], k) => k < i && a === c && b === d && a < b) && !edits.some(([c, d]) => (c < a && b <= d) || (c <= a && b < d))), left };
}

/** The texts of a finished page still written plainly: none may be. */
export function plain(file) {
  const { edits, left, text } = look(file);
  const NAME = /^(ARGUS|Knowledge Hub)$|^.\{"type": /;  // names, and samples of data to type
  return [...left, ...edits.filter(([a, b]) => b > a && !NAME.test(text.slice(a, b).trim())).map(([a, b]) => `${path.relative(SRC, file)}: ${text.slice(a, b).trim()}`)];
}

function wrap(file, everything = false) {
  // In rounds: a sentence first, then the texts inside its elements.
  for (let round = 0; round < 6; round++) {
    const { edits, left, text: before } = look(file, everything);
    if (!edits.length) return left;
    let text = before;
    edits.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    for (const [from, to, w] of edits) text = text.slice(0, from) + w + text.slice(to);
    fs.writeFileSync(file, imported(file, text));
  }
  return [`${path.relative(SRC, file)}: still changing after six rounds`];
}

/** Tables of texts at the top of a file: const LABEL = { open: "Open" }. */
function tables(file) {
  const s = parse(file), edits = [];
  const top = (n) => { for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return false; return true; };
  (function visit(n) {
    if (ts.isVariableDeclaration(n) && top(n) && n.initializer && ts.isObjectLiteralExpression(n.initializer) && n.initializer.properties.length) {
      const v = n.initializer.properties.map((p) => ts.isPropertyAssignment(p) ? p.initializer : null), name = n.name.getText();
      const said = v.filter((x) => x && ts.isStringLiteralLike(x)).map((x) => x.text);
      if (said.length === v.length && !said.some((t) => /(^|\s)(bg|text|border|ring|fill|stroke)-|#[0-9a-f]{3}|^\/|^[MmLl]\d|minmax/.test(t)) && !/STYLE|TONE|CLASS|COLOU?R|ICON|PATH|KEY/i.test(name)
          && (said.some((t) => /\s|^[A-Z][a-z]/.test(t)) || /LABEL|NAME|TITLE|TEXT|WORD|SAY|HINT/.test(name))) {
        v.forEach((x) => { if (words(x.text)) edits.push([x.getStart(), x.getEnd(), `tr(${q(x.text)})`]); });
      }
    }
    ts.forEachChild(n, visit);
  })(s);
  if (!edits.length) return;
  let text = fs.readFileSync(file, "utf8");
  for (const [x, y, w] of edits.sort((x, y) => y[0] - x[0])) text = text.slice(0, x) + w + text.slice(y);
  fs.writeFileSync(file, imported(file, text));
}

if (process.argv[1]?.endsWith("scripts/i18n.mjs")) {
  const [what, ...files] = process.argv.slice(2);
  if (what === "wrap") for (const f of files) { tables(path.resolve(f)); wrap(path.resolve(f)).forEach((l) => console.log(l)); }
  else if (what === "texts") for (const f of files) { tables(path.resolve(f)); wrap(path.resolve(f), true).forEach((l) => console.log(l)); }
  else if (what === "imports") for (const f of files) {
    const p = path.resolve(f);
    fs.writeFileSync(p, imported(p, fs.readFileSync(p, "utf8")));
  } else if (what === "missing") {
    const all = new Map(sources().flatMap(used).map((u) => [u.text, u]));
    const out = {};
    for (const l of ["it", "fr", "de", "es", "zh"]) {
      const have = JSON.parse(fs.readFileSync(path.join(SRC, "i18n", `${l}.json`), "utf8"));
      out[l] = [...all.keys()].filter((k) => !(k in have));
    }
    console.log(JSON.stringify(out, null, 1));
  } else console.log("wrap <file…> | imports <file…> | missing");
}
