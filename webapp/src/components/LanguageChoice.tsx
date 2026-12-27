import { useEffect, useState } from "react";
import { workspacesApi } from "../api/client";
import { notify } from "../lib/dialogs";
import { LANGUAGES, isLanguage, language, saveLanguage, savedLanguage, tr, type Language } from "../i18n";

let looked = false;

/** The language the account chose, on a browser that does not have it yet. Looked at once a page load: a choice made
 *  on another device meanwhile must not reload a page someone is typing in. */
export function useAccountLanguage(chosen: string | null | undefined) {
  useEffect(() => {
    if (chosen === undefined || looked) return;
    looked = true;
    if (!isLanguage(chosen) || chosen === savedLanguage()) return;
    saveLanguage(chosen);
    if (savedLanguage() === chosen) window.location.reload();      // a browser that keeps nothing would reload for ever
  }, [chosen]);
}

const options = () => LANGUAGES.map((l) => (
  <option key={l.code} value={l.code} lang={l.code}>{l.name}{l.reviewed ? "" : " " + tr("(beta)")}</option>));

/** On the sign-in page: nobody is signed in yet, so it is kept in this browser only. */
export function SignInLanguage() {
  return (
    <select aria-label={tr("Language")} value={language()}
            onChange={(e) => { saveLanguage(e.target.value as Language); window.location.reload(); }}
            className="rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600">
      {options()}
    </select>
  );
}

/** The language of the interface: kept with the account, so every browser and device of this person has it. */
export function LanguageChoice({ account }: { /** Signed in as a person: a token has no account to keep it. */ account: boolean }) {
  const [busy, setBusy] = useState(false);
  const choose = async (l: Language) => {
    setBusy(true);
    try {
      if (account) await workspacesApi.setLanguage(l);
      saveLanguage(l);
      window.location.reload();
    } catch {
      setBusy(false);
      notify(tr("The language could not be saved."), "error");
    }
  };
  return (
    <section id="language" className="rounded border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{tr("Language")}</h2>
      <select aria-label={tr("Language")} value={language()} disabled={busy} onChange={(e) => void choose(e.target.value as Language)}
              className="mt-2 rounded border border-slate-300 px-2 py-1.5 text-sm">
        {options()}
      </select>
      <p className="mt-2 max-w-2xl text-xs text-slate-500">
        {language() === "it" ? tr("For every page; most of the guide is still in English, and the phone app has a language choice of its own. What people wrote (names, documents, tickets) stays as they wrote it.")
          : language() === "en" ? tr("For every page. What people wrote (names, documents, tickets) stays as they wrote it.")
          : tr("For the menus, the home page and the asset pages so far; the other pages are in English. What people wrote (names, documents, tickets) stays as they wrote it.")}
      </p>
    </section>
  );
}
