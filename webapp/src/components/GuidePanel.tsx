import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { aiApi, ApiError, streamChat } from "../api/client";
import type { AskAction, ChatEvent, GuideRoute, GuideView, SceneNow } from "../api/types";
import { canSpeak, langOf, quiet, speak } from "../lib/speech";
import { AiOrb } from "./AiOrb";
import { MarkdownView } from "./MarkdownView";
import { ProposedChanges, TOOL_WORDS } from "./ProposedChanges";
import { VoiceChoice } from "./VoiceChoice";
import { tr } from "../i18n";

interface Said { question: string; answer: string; looking: string | null; lookups: number; actions: AskAction[]; live: boolean; problem: string | null }

const why = (e: unknown) => (e instanceof ApiError ? String(e.detail ?? e.message) : e instanceof Error ? e.message : String(e));

/** Ask ARGUS beside the 3D view: it is told where the person is looking, moves the view to what it shows, and proposes
 * tours, which are kept only when they are applied here. The conversation is the same as on the Ask page. */
export function GuidePanel({ now, touring, mayEdit, onView }: {
  now: () => SceneNow; touring: boolean; mayEdit: boolean; onView: (v: GuideView | GuideRoute) => void;
}) {
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ["ai-status"], queryFn: aiApi.status, staleTime: 60_000, retry: false });
  const usable = !!status.data?.validated && !!status.data?.enabled;
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Said[]>([]);
  const [conversation, setConversation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState<MediaRecorder | null>(null);
  const [hearing, setHearing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [read, setRead] = useState<number | null>(null);       // the answer last read aloud: its voice can be changed there
  const abort = useRef<AbortController | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const end = useRef<HTMLLIElement>(null);
  const proposals = useQuery({ queryKey: ["ask-actions", conversation], queryFn: () => aiApi.conversationActions(conversation!), enabled: !!conversation });
  const latest = new Map((proposals.data ?? []).map((a) => [a.id, a]));
  // Leaving the page stops the answer, the voice and the microphone.
  useEffect(() => () => { abort.current?.abort(); quiet(); recorder.current?.stream.getTracks().forEach((t) => t.stop()); }, []);
  useEffect(() => { end.current?.scrollIntoView?.({ block: "nearest" }); }, [turns]);
  if (!usable) return null;

  const change = (f: (s: Said) => Said) => setTurns((all) => all.map((s, k) => (k === all.length - 1 ? f(s) : s)));
  const ask = async (question: string, spoken = false) => {
    if (!question.trim() || busy) return;
    setText("");
    setBusy(true);
    setProblem(null);
    quiet();
    setTurns((all) => [...all, { question: question.trim(), answer: "", looking: null, lookups: 0, actions: [], live: true, problem: null }]);
    const stop = new AbortController();
    abort.current = stop;
    let answer = "";
    const on = (ev: ChatEvent) => {
      if (ev.type === "conversation") setConversation(ev.id);
      else if (ev.type === "text") { answer += ev.text; change((s) => ({ ...s, answer, looking: null })); }
      else if (ev.type === "text_reset") { answer = ""; change((s) => ({ ...s, answer })); }
      else if (ev.type === "step_start") change((s) => ({ ...s, looking: TOOL_WORDS[ev.tool] ?? ev.tool, lookups: s.lookups + 1 }));
      else if (ev.type === "proposal") change((s) => ({ ...s, actions: [...s.actions, ev.action] }));
      else if (ev.type === "view") onView(ev.view);
      else if (ev.type === "done") {
        answer = ev.answer || answer;
        change((s) => ({ ...s, live: false, looking: null, answer, problem: ev.error ?? (answer ? null : tr("No answer came back.")) }));
      }
    };
    try {
      await streamChat({ question: question.trim(), conversation_id: conversation, voice: spoken, scene: now() }, on, stop.signal);
      // A spoken question is answered aloud: the essential, which comes first.
      if (spoken && answer) void speak(answer.split(/\n\s*\n/)[0]);
    } catch (e) {
      change((s) => ({ ...s, live: false, looking: null, problem: stop.signal.aborted ? "Stopped." : why(e) }));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ["ask-actions"] });
      void queryClient.invalidateQueries({ queryKey: ["ask-conversations"] });
    }
  };
  const listen = async () => {
    if (recording) { recording.stop(); return; }
    setProblem(null);
    quiet();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream), pieces: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) pieces.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(null);
        recorder.current = null;
        setHearing(true);
        try {
          const type = rec.mimeType.split(";")[0] || "audio/webm";
          const { text: heard } = await aiApi.transcribe(new File(pieces, `question.${type.includes("mp4") ? "m4a" : "webm"}`, { type }));
          if (heard.trim()) await ask(heard, true); else setProblem(tr("Nothing was heard."));
        } catch (e) { setProblem(why(e)); } finally { setHearing(false); }
      };
      rec.start();
      recorder.current = rec;
      setRecording(rec);
    } catch {
      setProblem(tr("The microphone is not available, or not allowed for this site."));
    }
  };
  const starters = touring ? [tr("Tell me more about this"), ...(mayEdit ? [tr("Make this tour shorter")] : [])]
    : [tr("What am I looking at?"), tr("What has open tickets here?"), ...(mayEdit ? [tr("Make a tour of this floor")] : [])];
  const small = "rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-40";
  return (
    <section aria-label={tr("Ask ARGUS here")} className="rounded border border-slate-200 bg-white p-3 text-xs">
      <h2 className="flex items-baseline font-semibold text-slate-900">{tr("Ask ARGUS here")}
        {conversation && <Link to={`/ask?c=${conversation}`} className="ml-auto font-normal text-indigo-700 underline">{tr("Whole conversation")}</Link>}</h2>
      {!turns.length && (
        <div className="mt-2 flex flex-wrap gap-1">
          {starters.map((q) => <button key={q} type="button" disabled={busy} onClick={() => void ask(q)} className={small}>{q}</button>)}
        </div>
      )}
      <ol className="mt-2 max-h-[45vh] space-y-3 overflow-y-auto" aria-live="polite">
        {turns.map((s, k) => (
          <li key={k} ref={k === turns.length - 1 ? end : undefined}>
            <p className="font-medium text-slate-700">{s.question}</p>
            {s.answer && <div className="mt-1 text-slate-800"><MarkdownView markdown={s.answer} /></div>}
            {s.live && !s.answer && <AiOrb state={s.looking ? "looking" : "thinking"} label={s.looking ?? undefined} slowAfter={45} />}
            {s.problem && <p role="alert" className="mt-1 text-red-700">{s.problem}</p>}
            {!s.live && s.answer && !s.lookups && <p className="mt-1 text-amber-800">{tr("Nothing was looked up for this answer.")}</p>}
            {s.actions.length > 0 && <div className="-mx-3 mt-1"><ProposedChanges actions={s.actions.map((a) => latest.get(a.id) ?? a)} conversationId={conversation} /></div>}
            {!s.live && s.answer && canSpeak() && (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => { setRead(k); void speak(s.answer); }} className="text-slate-600 underline">{tr("Read aloud")}</button>
                {read === k && <VoiceChoice lang={langOf(s.answer)} onChange={() => void speak(s.answer)} className="border border-slate-300 bg-white" />}
              </div>)}
          </li>
        ))}
      </ol>
      {problem && <p role="alert" className="mt-2 text-red-700">{problem}</p>}
      {hearing && !busy && <AiOrb state="reading" label={tr("Working out what was said")} />}
      <form className="mt-2 flex gap-1" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} disabled={!!recording} aria-label={tr("Ask about what you see")}
               placeholder={recording ? tr("Listening…") : tr("Ask, or say where to go")} className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1 text-xs" />
        {status.data?.has_asr && typeof MediaRecorder !== "undefined" && !busy && (
          <button type="button" onClick={() => void listen()} disabled={hearing} aria-pressed={!!recording} className={recording ? "rounded bg-red-600 px-2 py-1 text-xs text-white" : small}>
            {recording ? tr("Done") : tr("Speak")}</button>)}
        {busy ? <button type="button" onClick={() => abort.current?.abort()} className={small}>{tr("Stop")}</button>
          : <button type="submit" disabled={!text.trim() || !!recording} className="rounded bg-slate-900 px-2 py-1 text-xs text-white disabled:opacity-40">{tr("Ask")}</button>}
      </form>
    </section>
  );
}
