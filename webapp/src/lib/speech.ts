import { useEffect, useState } from "react";

/** Reading aloud with the voices the browser offers. One on this device is used unless the person chose otherwise: an
 * online one sends the text to whoever provides it. (Siri's own voices are not given to web pages.) */
export type Lang = "it" | "en";
const synth = () => (typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined" ? window.speechSynthesis : null);
export const canSpeak = () => !!synth();

const count = (words: string[], known: string[]) => words.filter((w) => known.includes(w)).length;
/** Italian or English, by its small words: a tour is read in the language it is written in, whatever the browser's. */
export function langOf(text: string): Lang {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  return count(words, ["il", "la", "di", "che", "è", "per", "un", "una", "con", "del", "della", "sono", "gli", "qui", "nel"])
    > count(words, ["the", "of", "and", "is", "to", "in", "it", "that", "are", "with", "for", "here", "its", "from"]) ? "it" : "en";
}

// macOS lists its joke and singing voices among the others; the second group speaks, but poorly.
const JOKES = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox)\b/i;
const POOR = /^(eddy|flo|fred|grandma|grandpa|junior|kathy|ralph|reed|rocko|sandy|shelley)\b/i;
function quality(v: SpeechSynthesisVoice): number {
  if (/premium/i.test(v.name + v.voiceURI)) return 4;
  if (/enhanced|natural|neural|siri/i.test(v.name + v.voiceURI)) return 3;
  return POOR.test(v.name) ? 1 : 2;
}
/** The voices for a language, best first; those that need the network last. */
export function voicesFor(lang: Lang): SpeechSynthesisVoice[] {
  return (synth()?.getVoices?.() ?? []).filter((v) => v.lang.toLowerCase().startsWith(lang) && !JOKES.test(v.name))
    .sort((a, b) => Number(b.localService) - Number(a.localService) || quality(b) - quality(a) || Number(b.default) - Number(a.default) || a.name.localeCompare(b.name));
}
const KEY = (lang: Lang) => `argus.voice.${lang}`;
/** The one to read with: what was chosen on this device, else the best one that is on it. */
export function voiceFor(lang: Lang): SpeechSynthesisVoice | null {
  const all = voicesFor(lang);
  let chosen: string | null = null;
  try { chosen = localStorage.getItem(KEY(lang)); } catch { /* not kept here */ }
  return all.find((v) => v.voiceURI === chosen) ?? all.find((v) => v.localService) ?? null;
}
export function chooseVoice(lang: Lang, uri: string) {
  try { localStorage.setItem(KEY(lang), uri); } catch { /* not kept here */ }
}
/** Voices are listed some time after the page opens, and again when one is installed. */
export function useVoices(lang: Lang): SpeechSynthesisVoice[] {
  const [, again] = useState(0);
  useEffect(() => {
    const s = synth(), changed = () => again((n) => n + 1);
    s?.addEventListener?.("voiceschanged", changed);
    return () => s?.removeEventListener?.("voiceschanged", changed);
  }, []);
  return voicesFor(lang);
}

/** Says it; true once it was said to the end, false when it was stopped or could not be. */
export function speak(text: string): Promise<boolean> {
  const s = synth(), lang = langOf(text), voice = voiceFor(lang);
  // Only online voices speak this language: one is used when it is chosen, not by itself.
  if (!s || !text.trim() || (!voice && voicesFor(lang).length)) return Promise.resolve(false);
  s.cancel();
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance(text.replace(/[`*_#]/g, ""));
    u.lang = voice?.lang ?? (lang === "it" ? "it-IT" : "en-GB");
    if (voice) u.voice = voice;
    u.onend = () => done(true);
    u.onerror = () => done(false);
    s.speak(u);
  });
}
export const quiet = () => synth()?.cancel();
