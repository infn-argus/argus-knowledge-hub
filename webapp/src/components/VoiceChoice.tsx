import { useState } from "react";
import { chooseVoice, useVoices, voiceFor, type Lang } from "../lib/speech";
import { tr } from "../i18n";

/** Which voice reads aloud, among those this browser has for the language; kept on this device. */
export function VoiceChoice({ lang, onChange, className = "" }: { lang: Lang; onChange?: () => void; className?: string }) {
  const voices = useVoices(lang);
  const [, again] = useState(0);
  if (!voices.length) return null;
  return (
    <select aria-label={lang === "it" ? tr("Italian voice") : tr("English voice")} value={voiceFor(lang)?.voiceURI ?? ""} className={`max-w-44 rounded px-1 py-1 text-xs ${className}`}
            title={tr("More natural voices can be added in the computer's settings (on a Mac: Accessibility, Spoken Content). Siri's voices are not available to web pages.")}
            onChange={(e) => { chooseVoice(lang, e.target.value); again((n) => n + 1); onChange?.(); }}>
      {!voiceFor(lang) && <option value="" disabled>{tr("Choose a voice…")}</option>}
      {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name}{v.localService ? "" : " " + tr("(online: the text is sent)")}</option>)}
    </select>
  );
}
