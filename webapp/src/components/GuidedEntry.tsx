import { ask } from "../lib/dialogs";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  aiApi,
  ApiError,
  censusApi,
  censusProblem,
  intakeApi,
  type AssistResult,
  type GuideCheck,
  type IntakeKind,
  type IntakeSuggestion,
} from "../api/client";
import { handRackPhoto, speaksOfRack } from "../lib/rackPhoto";
import { AiWorking } from "./AiOrb";
import { builtIn, locale, msg, tr, trn, word, Tr } from "../i18n";

/** Guided entry (asset-model-revision §23): a checklist that keeps an entry
 * correct, and an assistant that fills the form from a description.
 *
 * The checklist needs no model: it runs as the person types and says what is
 * missing, what already exists, and what to answer next. The assistant fills
 * the fields still empty with what it read surely, and the form marks them
 * (AiMark) until the person changes them; what it is unsure of, or what differs
 * from what the person wrote, is only suggested. Each reading shows where it
 * was read. Nothing is saved until the person saves. */

type Draft = Record<string, unknown>;

const PLACEHOLDER: Record<IntakeKind, string> = {
  asset:
    msg("Describe it in your own words, e.g. “Agilent VacIon Plus 75 ion pump, serial 77120, in the gun area, rack B12.” Or add a photo of its nameplate."),
  ticket:
    msg("Say what happened, as you would tell a colleague: what you saw, where, when, and what you already tried."),
  document:
    msg("Describe the document, or paste its text: what it is for, what it covers, who it is for."),
};

const LEVEL_STYLE: Record<string, string> = {
  error: "border-red-200 bg-red-50 text-red-800",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
  info: "border-slate-200 bg-slate-50 text-slate-700",
  ok: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

/** A field by the name its form gives it, when it is one of ARGUS's own. */
function lower(said: string): string {
  const own = said.charAt(0).toUpperCase() + said.slice(1), t = builtIn(own);
  return t === own ? said : t.charAt(0).toLowerCase() + t.slice(1);
}

function fieldName(field: string): string {
  const name = (field.startsWith("attributes.") ? field.slice(11) : field).replace(/^argus_/, "");
  return (
    {
      schema_uid: tr("type"),
      document_type_uid: tr("document type"),
      asset_uid: tr("affected record"),
      body_markdown: tr("content"),
      occurred_from: tr("when it happened"),
      location: tr("location"),
    }[name] ?? word(lower(name.replace(/_/g, " ")))
  );
}

function shown(s: IntakeSuggestion): string {
  if (s.label) return builtIn(s.label);
  if (Array.isArray(s.value)) return s.value.join(", ");
  if (s.value && typeof s.value === "object") {
    const v = s.value as { nominal?: string; precision?: string };
    if (v.nominal) {
      const d = new Date(v.nominal);
      if (v.precision === "month") return d.toLocaleDateString(locale(), { year: "numeric", month: "long" });
      if (v.precision === "day") return d.toLocaleDateString(locale());
      return d.toLocaleString(locale());
    }
  }
  const text = String(s.value ?? "");
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

/** The value the form holds for a field, read the same way the guide names it. */
export function valueOf(draft: Draft, field: string): unknown {
  if (field.startsWith("attributes.")) return ((draft.attributes as Draft) ?? {})[field.slice(11)];
  return draft[field];
}

/** What the person finally saved, for each field the assistant suggested. */
export function finalFor(result: AssistResult | null, draft: Draft): Draft {
  const out: Draft = {};
  for (const field of Object.keys(result?.fields ?? {})) out[field] = valueOf(draft, field) ?? null;
  return out;
}

/** A reading worth filling in without asking: the person's own words, a text written for them, or one it can point to and
 *  is fairly sure of. */
export const sure = (s: IntakeSuggestion) => (s.confidence === null || s.confidence >= 0.5) && (s.grounded || s.method === "person" || s.method === "draft");

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function GuidedEntry({
  kind,
  draft,
  onApply,
  onAssist,
  onSource,
  onFilled,
  describeHint,
  part = "both",
}: {
  kind: IntakeKind;
  draft: Draft;
  /** Fill these fields (by guide field name: "name", "attributes.serial"…). */
  onApply: (values: Draft) => void;
  /** The latest assistant result, kept by the form to record the outcome on save. */
  onAssist?: (result: AssistResult) => void;
  /** For a document: the file it starts from (null when removed), for the form to attach as its source. */
  onSource?: (file: File | null) => void;
  describeHint?: string;
  /** What the assistant put in the fields by itself, for the form to mark. */
  onFilled?: (values: Draft) => void;
  /** The description goes above a new record's form, the checklist beside it: one part each. */
  part?: "both" | "describe" | "checklist";
}) {
  const status = useQuery({ queryKey: ["ai-status"], queryFn: aiApi.status, staleTime: 60_000 });
  const ai = status.data;
  const canAssist = !!ai?.validated;
  const canSee = canAssist && kind === "asset" && !!ai?.has_vision;
  const isDocument = kind === "document";
  const profiles = useQuery({ queryKey: ["intake-status"], queryFn: intakeApi.status, enabled: canAssist, staleTime: 60_000 });
  const profile = profiles.data?.[kind];
  const accept = (isDocument || canSee ? "image/jpeg,image/png,image/webp," : "") + ".pdf,.docx,.xlsx,.xlsm,.eml,.txt,.md,.csv";

  const [text, setText] = useState("");
  // Until the person has written or chosen anything, what is missing is a to-do, not an error: a form that opens
  // with "Give it a name" in red reads as a mistake they have not made.
  const pristine = useRef(JSON.stringify(draft));
  const started = text.trim() !== "" || JSON.stringify(draft) !== pristine.current;
  const navigate = useNavigate();
  const [result, setResult] = useState<AssistResult | null>(null);
  const [used, setUsed] = useState<Set<string>>(new Set());
  const photo = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  // An asset's photo or file waits here, beside the description, until "Fill the form" sends both together.
  const [staged, setStaged] = useState<File | null>(null);
  const [rackProblem, setRackProblem] = useState<string | null>(null);
  // A document's file is read whole. Images are transcribed by the workspace's vision model before rework.
  const [fileText, setFileText] = useState<{ name: string; text: string; truncated: boolean } | null>(null);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  // "Keep it as it is": the suggestions the assistant then makes go into the fields still empty.
  const autoFill = useRef(false);

  const debounced = useDebounced(draft, 400);
  const guide = useQuery({
    queryKey: ["intake-guide", kind, JSON.stringify(debounced)],
    queryFn: () => intakeApi.guide(kind, debounced),
    placeholderData: (prev) => prev,
  });

  const assist = useMutation({
    // A file, or — for a document kept as it is — the text read from its file (any kind the body can take).
    mutationFn: (input?: File | { text: string }) =>
      input instanceof File ? intakeApi.assistFile(kind, input, text, draft)
        : intakeApi.assist(kind, input?.text ?? text, draft),
    onSuccess: (r) => {
      setResult(r);
      setUsed(new Set());
      onAssist?.(r);
      if (autoFill.current) {
        autoFill.current = false;
        fillEmpty(r, Object.keys(r.fields).filter((f) => f !== "body_markdown"));
      } else if (kind !== "document") {
        onFilled?.(fillEmpty(r, Object.keys(r.fields).filter((f) => sure(r.fields[f]))));
      }
    },
  });

  /** The suggestions of `r` for `fields`, into the fields still empty. */
  const fillEmpty = (r: AssistResult, fields: string[]) => {
    const values: Draft = {};
    for (const f of fields) {
      const current = valueOf(draft, f);
      if (current !== undefined && current !== null && current !== "" && !(Array.isArray(current) && !current.length)) continue;
      values[f] = r.fields[f].value;
    }
    onApply(values);
    setUsed((prev) => new Set([...prev, ...Object.keys(values)]));
    return values;
  };

  /** Empties what was filled in, where it is still what was filled in. */
  const undo = () => {
    if (!result) return;
    const back: Draft = {};
    for (const f of used) if (JSON.stringify(valueOf(draft, f)) === JSON.stringify(result.fields[f]?.value)) back[f] = f === "asset_uid" ? null : "";
    onApply(back);
    setUsed(new Set());
  };

  /** What the document starts from: the file's text, or what was pasted. */
  const sourceText = () => fileText?.text ?? text;

  const readFile = async (file: File) => {
    setSourceFile(file);
    onSource?.(file);
    setFileText(null);
    setFileProblem(null);
    setExtracting(true);
    try {
      const level = draft.confidentiality;
      const out = await intakeApi.extract(file,
        level === "pubblico" || level === "riservato" ? level : "interno");
      setFileText({ name: file.name, text: out.text, truncated: out.truncated });
    } catch (e) {
      setFileProblem(e instanceof ApiError ? String((e.body as { detail?: string })?.detail ?? e.message) : String(e));
    } finally {
      setExtracting(false);
    }
  };

  const keepAsIs = async () => {
    const body = sourceText().trim();
    if (!body) return;
    const now = String(draft.body_markdown ?? "").trim();
    if (now && now !== body && !await ask(tr("Replace what the body says now with this text?"))) return;
    onApply({ body_markdown: body });
    if (canAssist) {
      autoFill.current = true;
      assist.mutate(fileText ? { text: fileText.text } : undefined);
    }
  };

  const rework = () => navigate(
    `/documents/reshape${draft.document_type_uid ? `?document_type_uid=${encodeURIComponent(String(draft.document_type_uid))}` : ""}`,
    { state: { reshape: { text: sourceText(), kind: fileText ? "import" : "intake", filename: fileText?.name,
                          file: sourceFile ?? undefined, confidentiality: draft.confidentiality,
                          isGlobal: draft.is_global } } });

  const use = (fields: string[]) => {
    if (!result) return;
    const values: Draft = {};
    for (const f of fields) {
      const current = valueOf(draft, f);
      // Never over what the person already typed, unless they choose that one.
      if (fields.length > 1 && current !== undefined && current !== null && current !== "") continue;
      values[f] = result.fields[f].value;
    }
    onApply(values);
    setUsed((prev) => new Set([...prev, ...Object.keys(values)]));
  };

  const fix = (check: GuideCheck, option?: unknown) => {
    if (!check.fix) return;
    const value =
      option === undefined
        ? check.fix.value
        : typeof option === "object" && option !== null && "uid" in option
          ? (option as { uid: string }).uid
          : option;
    onApply({ [check.fix.field]: value });
  };

  const g = guide.data;
  const suggestions = Object.entries(result?.fields ?? {});
  const filled = suggestions.filter(([f]) => used.has(f));
  const left = suggestions.filter(([f]) => !used.has(f));

  // A photo of a rack: its units are surveyed in the rack builder, which also makes the rack itself.
  const stagedPhoto = staged?.type.startsWith("image/") ? staged : null;
  const looksLikeRack = !!stagedPhoto && kind === "asset" &&
    (speaksOfRack(text) || /^rack$/i.test(String(result?.fields.schema_uid?.label ?? "")));
  const toRackBuilder = useMutation({
    mutationFn: () => censusApi.start({}),
    onSuccess: (c) => {
      handRackPhoto(c.uid, { file: stagedPhoto!, hint: text.trim() });
      navigate(`/racks/census/${c.uid}`);
    },
    onError: (e) => setRackProblem(censusProblem(e)),
  });

  const readings = (list: [string, IntakeSuggestion][]) => (
                <ul className="divide-y divide-slate-100 rounded border border-slate-200 bg-white text-xs">
                  {list.map(([f, s]) => (
                    <li key={f} className="flex items-start gap-2 px-2 py-1.5">
                      <div className="min-w-0 flex-1">
                        <div>
                          <span className="text-slate-500">{fieldName(f)}: </span>
                          <span className="font-medium text-slate-900">{shown(s)}</span>
                          {s.method === "person" && <span className="ml-1 text-[10px] text-slate-400">{tr("your words")}</span>}
                          {s.method === "draft" && <span className="ml-1 text-[10px] text-slate-400">{tr("written for you — edit it")}</span>}
                          {s.confidence !== null && (
                            <span
                              className={`ml-1 rounded px-1 text-[10px] ${
                                s.confidence >= 0.8
                                  ? "bg-emerald-50 text-emerald-700"
                                  : s.confidence >= 0.5
                                    ? "bg-amber-50 text-amber-700"
                                    : "bg-slate-100 text-slate-500"
                              }`}
                            >
                              {Math.round(s.confidence * 100)}%
                            </span>
                          )}
                        </div>
                        {s.evidence && (
                          <div className="truncate text-[11px] text-slate-500">
                            {s.grounded ? tr("from “{evidence}”", { evidence: s.evidence }) : tr("could not point to where it read this — check it")}
                          </div>
                        )}
                        {!s.evidence && !s.grounded && (
                          <div className="text-[11px] text-slate-500">{tr("no evidence given — check it")}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => use([f])}
                        className="shrink-0 rounded border border-slate-300 px-2 py-0.5 text-[11px] hover:bg-slate-50"
                      >
                        {used.has(f) ? tr("Used") : tr("Use")}
                      </button>
                    </li>
                  ))}
                </ul>
  );

  return (
    <div className="space-y-4">
      {part !== "checklist" && <section className={`rounded-lg border bg-white ${part === "describe" ? "border-indigo-200 p-4 shadow-sm" : "border-slate-200 p-3"}`}>
        <div className="flex items-center justify-between">
          <h2 className={`font-semibold text-slate-800 ${part === "describe" ? "text-base" : "text-sm"}`}>{tr("Describe it")}</h2>
          {!canAssist && status.isSuccess && (
            <span className="text-[11px] text-slate-400" title={ai?.reason ?? undefined}>
              {tr("assistant unavailable — the checklist still works")}
            </span>
          )}
        </div>
        {isDocument ? (
          <>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              placeholder={tr("Paste the document's text, or add a file or image (PDF, Word, Excel, e-mail, JPEG, PNG…).")}
              className="mt-2 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canAssist || extracting || !(text.trim() || fileText)}
                onClick={rework}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                title={canAssist ? tr("The whole text rewritten as a draft that follows the type's template, with what to check")
                                  : tr("Needs the assistant")}
              >
                {tr("Rework with the template")}
              </button>
              <button
                type="button"
                disabled={extracting || assist.isPending || !(text.trim() || fileText)}
                onClick={keepAsIs}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs disabled:opacity-40"
                title={tr("The text becomes the body as it is")}
              >
                {assist.isPending ? tr("Suggesting the title…") : tr("Keep it as it is")}
              </button>
              <button
                type="button"
                disabled={extracting}
                onClick={() => photo.current?.click()}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs disabled:opacity-40"
              >
                {sourceFile ? tr("Another file") : tr("Add a file")}
              </button>
              <input
                ref={photo}
                type="file"
                accept="image/jpeg,image/png,image/webp,.pdf,.docx,.xlsx,.xlsm,.eml,.html,.htm,.txt,.md,.markdown,.csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void readFile(file);
                }}
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              <Tr text="<b>Rework with the template</b>: a whole draft that follows the type's template, with what to check." tags={{ b: (c) => <b>{c}</b> }} />{" "}
              <Tr text={canAssist
                    ? "<b>Keep it as it is</b>: the text becomes the body, in Markdown with the file's headings, lists and tables; title, type, keywords and a summary are suggested."
                    : "<b>Keep it as it is</b>: the text becomes the body, in Markdown with the file's headings, lists and tables."}
                  tags={{ b: (c) => <b>{c}</b> }} />{" "}
              {tr("A file you add is attached to the document either way — the original is never lost.")}
            </p>
            <AiWorking active={extracting} state="reading" label={sourceFile ? tr("Reading {name}", { name: sourceFile.name }) : tr("Reading the file")}
                       hint={sourceFile?.type.startsWith("image/") ? tr("a picture is read by the vision model: it can take a minute") : undefined}
                       className="mt-2" />
            <AiWorking active={assist.isPending} state="thinking" label={tr("Suggesting the title, type and keywords")} className="mt-2" />
            {sourceFile && !extracting && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-xs text-indigo-900">
                <span className="min-w-0 flex-1">
                  <b>{sourceFile.name}</b>
                  {fileText
                    ? " · " + (fileText.truncated
                      ? tr("{n} characters read (only the first 60,000)", { n: fileText.text.length.toLocaleString(locale()) })
                      : tr("{n} characters read", { n: fileText.text.length.toLocaleString(locale()) }))
                    : ""}
                  {" · "}{tr("attached to the document when it is saved")}
                </span>
                <button
                  type="button"
                  onClick={() => { setSourceFile(null); setFileText(null); setFileProblem(null); onSource?.(null); }}
                  className="shrink-0 rounded border border-indigo-300 px-2 py-0.5 hover:bg-white"
                >
                  {tr("Remove")}
                </button>
              </div>
            )}
            {fileProblem && (
              <p className="mt-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                {tr("{fileProblem} The file is still attached to the document; type or paste its text to use it.", { fileProblem })}
              </p>
            )}
            {canAssist && profiles.isSuccess && !profile && (
              <p className="mt-1 text-[11px] text-slate-400">
                {tr("The model in use here has not been evaluated on the golden dataset yet: check every suggestion.")}
              </p>
            )}
          </>
        ) : canAssist ? (
          <>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              placeholder={staged
                ? tr("Optional: say what it shows, naming the product and where things are if you know — e.g. “a rack with 11 Libera Brilliance Single Pass and a switch at the bottom”, “the nameplate of the gun's ion pump”.")
                : describeHint ?? tr(PLACEHOLDER[kind])}
              className="mt-2 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
              data-testid="guided-describe"
            />
            {staged && (
              <div className="mt-2 flex items-center gap-2 rounded border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-xs text-indigo-900"
                   data-testid="guided-staged">
                {preview && <img src={preview} alt="" className="h-12 w-12 shrink-0 rounded border border-indigo-200 object-cover" />}
                <span className="min-w-0 flex-1">
                  <b className="break-all">{staged.name}</b>{" · "}{tr("read together with the description when you fill the form")}
                </span>
                <button
                  type="button"
                  onClick={() => { setStaged(null); setPreview(null); setRackProblem(null); }}
                  className="shrink-0 rounded border border-indigo-300 px-2 py-0.5 hover:bg-white"
                >
                  {tr("Remove")}
                </button>
              </div>
            )}
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                disabled={assist.isPending || !(text.trim() || staged)}
                onClick={() => assist.mutate(staged ?? undefined)}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                data-testid="guided-fill"
              >
                {assist.isPending ? tr("Reading…") : tr("Fill the form")}
              </button>
              <button
                type="button"
                disabled={assist.isPending}
                onClick={() => photo.current?.click()}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs disabled:opacity-40"
                title={canSee ? tr("A nameplate photo, a datasheet, a Word or Excel file, an email") : tr("A datasheet, a Word or Excel file, an email")}
              >
                {staged ? tr("Another one") : canSee ? tr("Add a photo or file") : tr("Add a file")}
              </button>
              <input
                ref={photo}
                type="file"
                accept={accept}
                className="hidden"
                data-testid="guided-file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setPreview(file.type.startsWith("image/") ? URL.createObjectURL(file) : null);
                  setStaged(file);
                  setRackProblem(null);
                }}
              />
              <span className="text-[11px] text-slate-400">{tr("nothing is saved until you save")}</span>
            </div>
            <AiWorking active={assist.isPending} state="reading" className="mt-2" testid="guided-orb"
                       label={staged ? (text.trim() ? tr("Reading {name} with your description", { name: staged.name }) : tr("Reading {name}", { name: staged.name }))
                                     : tr("Reading your description")}
                       hint={stagedPhoto ? tr("a photo is read by the vision model: it can take a minute") : undefined} />
            {looksLikeRack && (
              <div className="mt-2 rounded border border-emerald-200 bg-emerald-50 px-2 py-2 text-xs text-emerald-900"
                   data-testid="guided-rack">
                <p>
                  <b>{tr("A rack?")}</b>{" "}
                  {text.trim()
                    ? tr("The rack builder reads this photo unit by unit, top down, guided by what you wrote, and makes the rack and each unit in it — every one for you to check before anything is saved.")
                    : tr("The rack builder reads this photo unit by unit, top down, and makes the rack and each unit in it — every one for you to check before anything is saved.")}
                </p>
                <button
                  type="button"
                  disabled={toRackBuilder.isPending}
                  onClick={() => toRackBuilder.mutate()}
                  className="mt-1.5 rounded bg-emerald-700 px-3 py-1 font-medium text-white disabled:opacity-40"
                  data-testid="guided-rack-open"
                >
                  {toRackBuilder.isPending ? tr("Opening…") : tr("Open the rack builder with this photo")}
                </button>
                <AiWorking active={toRackBuilder.isPending} state="starting" label={tr("Opening the rack builder")} className="mt-1" />
                {rackProblem && <p className="mt-1 text-red-700">{rackProblem}</p>}
              </div>
            )}
            {profiles.isSuccess && (
              <p className="mt-1 text-[11px] text-slate-400">
                {profile
                  ? profile.exception
                    ? tr("Model {model}, evaluated on the golden dataset (activated with an exception).", { model: profile.model })
                    : tr("Model {model}, evaluated on the golden dataset.", { model: profile.model })
                  : tr("The model in use here has not been evaluated on the golden dataset yet: check every suggestion.")}
              </p>
            )}
          </>
        ) : (
          <p className="mt-1 text-xs text-slate-500">
            {tr("Fill in the form; the checklist below tells you what is missing and what already exists.")}
          </p>
        )}
        {assist.isError && (
          <p className="mt-2 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700">
            {(assist.error instanceof ApiError && assist.error.detail) || (assist.error as Error).message}
          </p>
        )}
        {result && (
          <div className="mt-3 space-y-2">
            {preview && <img src={preview} alt="" className="h-20 rounded border border-slate-200 object-cover" />}
            {result.message && <p className="text-xs text-slate-600">{result.message}</p>}
            {!!result.redacted && (
              <p className="text-[11px] text-slate-500">
                {tr("{redacted} password or key removed before anything was sent.", { redacted: result.redacted })}
              </p>
            )}
            {filled.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-violet-200 bg-violet-50 px-2 py-1.5 text-xs text-violet-950" role="status">
                <span>{trn(filled.length, "{n} field filled in: {fields}. Check it, change what is wrong, then save.",
                  "{n} fields filled in: {fields}. Check them, change what is wrong, then save.", { fields: filled.map(([f]) => fieldName(f)).join(", ") })}</span>
                <button type="button" onClick={undo} className="text-violet-800 underline">{tr("Undo")}</button>
              </div>
            )}
            {left.length > 0 && (
              <>
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-slate-700">{kind === "document" ? tr("Suggested") : tr("Not filled in: less sure, or different from what is there")}</p>
                  {kind === "document" && <button
                    type="button"
                    onClick={() => use(left.map(([f]) => f))}
                    className="text-xs text-indigo-700 hover:underline"
                  >
                    {tr("Use all in empty fields")}
                  </button>}
                </div>
                {readings(left)}
              </>
            )}
            {filled.length > 0 && (
              <details className="text-xs text-slate-600">
                <summary className="cursor-pointer">{tr("Where each was read")}</summary>
                <div className="mt-1">{readings(filled)}</div>
              </details>
            )}
            {result.hypotheses.length > 0 && (
              <div className="rounded border border-violet-200 bg-violet-50 px-2 py-1.5 text-xs text-violet-900">
                <p className="font-medium">{tr("Possible causes — unresolved hypotheses, not findings")}</p>
                <ul className="mt-0.5 list-disc pl-4">
                  {result.hypotheses.map((h) => (
                    <li key={h.text}>{h.text}</li>
                  ))}
                </ul>
              </div>
            )}
            {result.dropped.length > 0 && (
              <details className="text-[11px] text-slate-500">
                <summary>{tr("{n} reading(s) not used", { n: result.dropped.length })}</summary>
                <ul className="mt-1 space-y-0.5">
                  {result.dropped.map((d, i) => (
                    <li key={i}>
                      {fieldName(d.field)}: {d.reason}
                      {d.link && (
                        <>
                          {" "}
                          <Link to={d.link.path} className="text-indigo-700 hover:underline">
                            {tr("open it")}
                          </Link>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </section>}

      {part !== "describe" && <section className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-800">{tr("Checklist")}</h2>
          {g && (
            <span
              className={`rounded px-1.5 py-0.5 text-[11px] ${
                g.ready ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"
              }`}
            >
              {g.ready ? tr("ready to save") : tr("not ready yet")}
            </span>
          )}
        </div>
        {g && (
          <>
            <ol className="mt-2 flex flex-wrap gap-1.5">
              {g.steps.map((s) => (
                <li
                  key={s.id}
                  className={`rounded-full px-2 py-0.5 text-[11px] ${
                    s.done ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {s.done ? "✓ " : ""}
                  {s.label}
                </li>
              ))}
            </ol>
            {g.next && (
              <p className="mt-2 rounded border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-xs text-indigo-900">
                <span className="font-medium">{tr("Next:")}</span>{" "}
                {g.next.question}
              </p>
            )}
            <ul className="mt-2 space-y-1.5">
              {g.checks.map((c) => (
                <li key={c.id + c.message} data-level={started ? c.level : "todo"}
                    className={`rounded border px-2 py-1.5 text-xs ${LEVEL_STYLE[!started && c.level === "error" ? "info" : c.level]}`}>
                  <p>{c.message}</p>
                  {c.links && c.links.length > 0 && (
                    <ul className="mt-1 space-y-0.5">
                      {c.links.map((l) => (
                        <li key={l.uid} className="flex items-center gap-2">
                          <Link to={l.path} target="_blank" className="text-indigo-700 hover:underline">
                            {l.key} · {l.name}
                          </Link>
                          {c.fix?.field === "asset_uid" && (
                            <button
                              type="button"
                              onClick={() => onApply({ asset_uid: l.uid })}
                              className="rounded border border-current px-1 text-[10px]"
                            >
                              {tr("this one")}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {c.fix && c.fix.field !== "asset_uid" && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {c.fix.options
                        ? c.fix.options.map((o) => (
                            <button
                              key={typeof o === "string" ? o : o.uid}
                              type="button"
                              onClick={() => fix(c, o)}
                              className="rounded border border-current px-1.5 text-[11px]"
                            >
                              {builtIn(typeof o === "string" ? o : o.name)}
                            </button>
                          ))
                        : c.fix.value !== undefined && (
                            <button
                              type="button"
                              onClick={() => fix(c)}
                              className="rounded border border-current px-1.5 text-[11px]"
                            >
                              {tr("use {value}", { value: String(c.fix.value) })}
                            </button>
                          )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>}
    </div>
  );
}
