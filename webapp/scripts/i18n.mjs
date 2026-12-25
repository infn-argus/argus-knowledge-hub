/**
 * Texts for translation (docs/languages.md).
 *   node scripts/i18n.mjs wrap <file…>   puts tr() around the plain texts of a page and lists what needs a person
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

/** The pages with no text left in plain English: one in them fails the tests (i18n.test.tsx). */
export const FINISHED = [
  ...EVERYWHERE,
  "pages/workspace/Access.tsx",
  "pages/workspace/WhoHasAccess.tsx",
  // Chapters 1 and 2 of the course: signing in, making a workspace, adding and listing assets.
  "layout/AdminShell.tsx",
  "pages/admin/Workspaces.tsx",
  "pages/admin/NewWorkspace.tsx",
  "components/PackagePicker.tsx",
  "pages/help/Help.tsx",
  "components/GuidedEntry.tsx",
  "pages/assets/Form.tsx",
  "components/AttributeFields.tsx",
  "components/AttributeInput.tsx",
  "components/SchemaPicker.tsx",
  "components/SchemaBrowser.tsx",
  "components/ProposedPorts.tsx",
  "components/NetworkPortSection.tsx",
  "components/RecordPicker.tsx",
  "components/AssetPicker.tsx",
  "components/IndexedStringInput.tsx",
  "pages/assets/Search.tsx",
  "components/browse/TypeExplorer.tsx",
  "components/browse/Browse.tsx",
  "components/BulkActionsBar.tsx",
  "components/SortableTable.tsx",
  "components/ConfigurableTable.tsx",
  "components/AttributeFilters.tsx",
  "components/AttributeFilterInput.tsx",
  "components/assets/AssetSplitView.tsx",
  "components/assets/AssetDescription.tsx",
  "components/assets/AssetPreviewActions.tsx",
  "components/assets/AssetPicture.tsx",
  "components/assets/AssetActivity.tsx",
  "components/AddWorkspaceForm.tsx",
  "components/AiOrb.tsx",
  "components/Toast.tsx",
  "components/WorkspaceScopeBanner.tsx",
  "vite-env.d.ts",
  "api/infnAuth.ts",
  "auth/WorkspacePicker.tsx",
  "auth/TokenGate.tsx",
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
      for (const x of e && ts.isConditionalExpression(e) ? [e.whenTrue, e.whenFalse] : [e]) {
        const t = literal(x);
        if (t !== null) out.push({ text: t, line: at(n) });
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
  const names = [...new Set([...had, ...["locale", "msg", "Tr", "tr", "trn", "word"].filter((x) => new RegExp(x === "Tr" ? "<Tr\\b" : `(?<![.\\w])${x}\\(`).test(text))])].sort();
  const from = path.relative(path.dirname(file), path.join(SRC, "i18n")).replace(/^(?!\.)/, "./");
  text = text.replace(/^import \{[^}]*\} from "[./]+i18n";\n/m, "");
  const imports = [...text.matchAll(/^import [\s\S]*?;$/gm)];
  const last = imports[imports.length - 1], end = last ? last.index + last[0].length : 0;
  return names.length === 0 ? text : text.slice(0, end) + `\nimport { ${names.join(", ")} } from "${from}";` + text.slice(end);
}

function look(file) {
  const s = parse(file), edits = [], left = [];
  const line = (n) => s.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const tell = (n, why) => left.push(`${path.relative(SRC, file)}:${line(n)} ${why}: ${n.getText().replace(/\s+/g, " ").slice(0, 150)}`);
  const done = new Set();
  const inFunction = (n) => { for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return true; return false; };
  const nameOf = (e, taken) => {
    let n = e;
    while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
    if (ts.isBinaryExpression(n)) n = n.left;
    if (ts.isCallExpression(n)) n = n.arguments.length && !ts.isPropertyAccessExpression(n.expression) ? n.arguments[0] : ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : n.expression;
    let id = ts.isPropertyAccessExpression(n) ? n.name.text : ts.isIdentifier(n) ? n.text : "value";
    if (id === "length" && ts.isPropertyAccessExpression(n)) id = "n";
    id = id.replace(/\W/g, "") || "value";
    let k = id;
    for (let i = 2; k in taken && taken[k] !== e.getText(); i++) k = id + i;
    taken[k] = e.getText();
    return k;
  };
  const call = (text, values) => `tr(${q(text)}${Object.keys(values).length
    ? `, { ${Object.entries(values).map(([k, v]) => (k === v ? k : `${k}: ${v}`)).join(", ")} }` : ""})`;
  const template = (n) => {
    if (ts.isStringLiteralLike(n)) return words(n.text) ? call(n.text, {}) : null;
    if (!ts.isTemplateExpression(n)) return null;
    const bits = n.head.text + n.templateSpans.map((x) => "{}" + x.literal.text).join("");
    if (!words(bits)) return null;
    if (n.templateSpans.some((x) => /\?|&&/.test(x.expression.getText()))) { tell(n, "choice inside a text"); return null; }
    const values = {};
    return call(n.head.text + n.templateSpans.map((x) => `{${nameOf(x.expression, values)}}${x.literal.text}`).join(""), values);
  };
  /** Wraps the texts an expression may come to, through conditions. */
  const shown = (n) => {
    if (!n || done.has(n)) return;
    if (ts.isParenthesizedExpression(n)) return shown(n.expression);
    if (ts.isConditionalExpression(n)) { shown(n.whenTrue); shown(n.whenFalse); return; }
    if (ts.isBinaryExpression(n) && ["&&", "||", "??"].includes(n.operatorToken.getText())) {
      if (n.operatorToken.getText() !== "&&") shown(n.left);
      shown(n.right); return;
    }
    const t = template(n);
    if (t) { done.add(n); edits.push([n.getStart(), n.getEnd(), t]); }
  };
  const plainValue = (c) => ts.isJsxExpression(c) && c.expression && !/<\w|<>|\?(?!\.|\?)|&&/.test(c.expression.getText()) && !ts.isStringLiteralLike(c.expression);
  const children = (parent) => {
    let run = [];
    const flush = () => {
      const texts = run.filter(ts.isJsxText);
      if (texts.some((x) => words(x.text))) {
        const values = {}, first = run[0], last = run[run.length - 1];
        if (texts.some((x) => /&\w+;/.test(x.text))) tell(first, "entity in a text");
        const body = run.map((c, i) => ts.isJsxText(c) ? (() => {
          const t = c.text, lines = t.split("\n");
          let v = spaces(t);
          if (i === 0 && lines.length > 1 && !lines[0].trim()) v = v.trimStart();
          return v;
        })() : ts.isStringLiteralLike(c.expression ?? {}) ? c.expression.text : `{${nameOf(c.expression, values)}}`).join("");
        const lead = /^\s/.test(body) && first !== parent.children[0] ? '{" "}' : "";
        const tail = /\s$/.test(body) && last !== parent.children[parent.children.length - 1] && /[ ]$/.test(ts.isJsxText(last) ? last.text : " ") ? '{" "}' : "";
        const pre = ts.isJsxText(first) ? first.text.match(/^\s*/)[0] : "", post = ts.isJsxText(last) && last !== first || ts.isJsxText(last) ? last.text.match(/\s*$/)[0] : "";
        run.forEach((c) => done.add(c));
        edits.push([first.pos, last.end, (pre.includes("\n") ? pre : "") + lead + `{${call(body.trim(), values)}}` + tail + (post.includes("\n") ? post : "")]);
      }
      run = [];
    };
    for (const c of parent.children) {
      if (ts.isJsxText(c) || plainValue(c) || (ts.isJsxExpression(c) && c.expression && ts.isStringLiteralLike(c.expression))) run.push(c);
      else flush();
    }
    flush();
  };
  const BESIDE = /^(input|select|textarea|br|img|svg|button|kbd|NotificationBell)$/;
  const mixed = (parent) => {
    const text = parent.children.some((c) => ts.isJsxText(c) && words(c.text));
    return text && parent.children.some((c) => (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) ?
      !BESIDE.test((c.openingElement ?? c).tagName.getText()) && !/aria-hidden/.test((c.openingElement ?? c).getText())
      : ts.isJsxExpression(c) && c.expression && /<\w|<>|\?(?!\.|\?)|&&/.test(c.expression.getText()));
  };
  (function visit(n) {
    if (ts.isCallExpression(n) && /^(tr|trn|msg)$/.test(n.expression.getText())) return;
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      if (n.openingElement && /^(code|kbd|pre)$/.test(n.openingElement.tagName.getText())) return;
      if (mixed(n)) tell(n, "elements in a text"); else children(n);
    }
    if (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent) && !done.has(n)) shown(n.expression);
    // Already a text for translation; a sample of data to type is the same in every language.
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "Tr") {
      return ts.forEachChild(n.attributes, (p) => { if (p.name?.getText() !== "text") visit(p); });
    }
    if (ts.isJsxAttribute(n) && SHOWN.test(n.name.getText()) && n.initializer) {
      if (ts.isStringLiteral(n.initializer)) {
        if (words(n.initializer.text)) edits.push([n.initializer.getStart(), n.initializer.getEnd(), `{${call(n.initializer.text, {})}}`]);
      } else if (ts.isJsxExpression(n.initializer)) shown(n.initializer.expression);
    }
    if (ts.isPropertyAssignment(n) && SHOWN_PROP.test(n.name.getText())) {
      if (inFunction(n)) shown(n.initializer);
      else if (ts.isStringLiteralLike(n.initializer) && words(n.initializer.text)) {
        edits.push([n.initializer.getStart(), n.initializer.getEnd(), `msg(${q(n.initializer.text)})`]);
        tell(n, "constant: tr() where it is shown");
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
    ts.forEachChild(n, visit);
  })(s);
  return { text: s.text, edits, left };
}

/** The texts of a finished page still written plainly: none may be. */
export function plain(file) {
  const { edits, left, text } = look(file);
  const NAME = /^(ARGUS|Knowledge Hub)$|^.\{"type": /;  // names, and samples of data to type
  return [...left, ...edits.filter(([a, b]) => b > a && !NAME.test(text.slice(a, b).trim())).map(([a, b]) => `${path.relative(SRC, file)}: ${text.slice(a, b).trim()}`)];
}

function wrap(file) {
  const { edits, left, text: before } = look(file);
  if (!edits.length) return left;
  let text = before;
  // Insertions after replacements that end at the same place.
  edits.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [from, to, w] of edits) text = text.slice(0, from) + w + text.slice(to);
  text = imported(file, text);
  fs.writeFileSync(file, text);
  return left;
}

if (process.argv[1]?.endsWith("scripts/i18n.mjs")) {
  const [what, ...files] = process.argv.slice(2);
  if (what === "wrap") for (const f of files) wrap(path.resolve(f)).forEach((l) => console.log(l));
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
