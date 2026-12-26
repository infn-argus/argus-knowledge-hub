# Languages of the interface

The web app is in English, Italian, French, German, Spanish (of Spain) and Simplified Chinese. This is a trial. Italian
has every page of the web app, what the server answers, the notifications, the names and descriptions of the built-in types
and packages, and the document templates; the assistant is told the reader's language. The other languages have the menu, the home page (cockpit) and the
asset pages; the rest is still in English. The phone app is in English and
Italian (see *The phone app* below). The emails and most of the guide are in English for everyone.

A person chooses the language on the sign-in page, or under **My account → Language**. It is kept with the account (`users.language`,
`PUT /v1/me/language`) and in the browser, so the first page is already in it. Changing it loads the page again.

Not translated on purpose:

- what people write: names, documents, tickets, comments, the types and fields of a workspace;
- names of systems and methods: ARGUS, EPICS, Channel Access, Access Point, Jira, Markdown;
- record keys, codes, and what is stored: a type or a relation is shown in the language, but kept, searched by the API
  and exported under its English name.

Every language but English is marked *beta* until a person who speaks it has reviewed it
(`LANGUAGES` in `webapp/src/i18n/index.tsx`, `reviewed`).

## Writing a text

The English text stays where it is used and is the key of its translations. The functions are described at the top of
`webapp/src/i18n/index.tsx`: `tr`, `trn` (one or several), `<Tr>` (elements inside a sentence), `msg` (a constant),
`word` (a fixed vocabulary such as the states, `i18n/words.ts`) and `locale()` for dates and numbers.

- Give a whole sentence, never pieces put together: other languages order them differently.
- Name the values for the person who translates: `{name}`, not `{x}`.
- A question that destroys something says so: `ask(tr("…"), { danger: true })`. Its colour is not read from the words.
- Changing an English text makes it a new text: change the key in the five files too.
- A text in a constant is `msg("…")` there and `tr(CONSTANT)` where it is shown. A constant is made before the language
  is known, so `tr()` in one stays English.

The name of a type, field, choice or relation goes through `builtIn()`: ARGUS's own have a translation in
`i18n/names.<language>.json`; a name a workspace made is shown as it is.

## What the server says

`backend/app/i18n` does the same for the server: `tr("The key {key} is already taken.", key=key)`, with the translations
in `<language>.json` there. The web app names its language in the header `X-ARGUS-Language`; without it the answer is in
English. `names.it.json` is the same file as the web app's (a test compares them).

A translated page of the guide is a file of the same name in `backend/app/help/guide/<language>/`. A page without one is
read in English, under its translated title, and says so.

## The phone app

The app does the same in Dart: `mobile/app/lib/i18n/i18n.dart` has `tr`, `trn`, `msg`, `word` and `builtIn`, and
`shownDay`, `shownMonth` and `shownTime` for dates. The translations are `mobile/app/assets/i18n/<language>.json`;
`names.it.json` is a copy of the web app's (copy it again when that one changes). Texts that are only reached through a
variable are listed in `lib/i18n/words.dart`.

A person chooses under **Settings → Language**; until then the app is in the phone's language, or in English when it
has no texts for it. The choice is kept on the phone, not with the account. What stands on the screen is written again
at once (`rewriteAll`), so a widget reads its texts in `build`, and a constant holds `msg("…")`, not `tr("…")`.

A text that is both shown and stored (the note of a change waiting to be sent) is stored in the language it was written
in. A code compares what ARGUS answers by its code, never by its message, which is translated.

`flutter test test/i18n_test.dart test/italian_test.dart` checks that no text lacks its Italian, none is left over, no
value is lost, no plain text goes on the screen, and that the main pages open in Italian with no English left.

## Adding texts, pages and languages

Run these in `webapp/`:

| Command | What it does |
|---|---|
| `node scripts/i18n.mjs wrap src/pages/X.tsx` | puts `tr()` around the plain texts and lists the ones to do by hand |
| `node scripts/i18n.mjs texts src/pages/X.tsx` | the same, and the sentences kept in variables and constants: look at what it changed |
| `node scripts/i18n.mjs missing` | the texts each language lacks |
| `npx vitest run src/__tests__/i18n.test.tsx` | the check below; for the server, `tests/test_language.py` |

Every page is checked (the few files left as they are: `AS_IS` in `scripts/i18n.mjs`). Add a page to `EVERYWHERE` when all the languages have it. A language in
`COMPLETE` (Italian) must have every text; the others need those of `EVERYWHERE`. The check fails when a text is missing in a language, a
translation is left over, a `{value}` or an element is lost, a page has a plain text, or a destructive
question does not say so.

A new language needs its file in `webapp/src/i18n/`, an entry in `LANGUAGES`, `LOCALE` and `FILES`, and its code in
`Language` (`backend/app/schemas/workspace.py`).

## Glossary

The same word for the same thing everywhere. French, German, Spanish and Italian address the reader as shown.

| English | Italiano | Français | Deutsch | Español | 简体中文 |
|---|---|---|---|---|---|
| (address) | tu | vous | Sie | usted | 您 |
| asset | apparato | équipement | Asset | activo | 资产 |
| equipment | apparecchiatura | matériel | Gerät | equipo | 设备 |
| unit (one device) | unità | unité | Einheit | unidad | 设备 |
| record | record | fiche | Eintrag | registro | 记录 |
| ticket | segnalazione | ticket | Ticket | ticket | 工单 |
| document | documento | document | Dokument | documento | 文档 |
| procedure | procedura | procédure | Verfahren | procedimiento | 规程 |
| workspace | area di lavoro | espace de travail | Arbeitsbereich | espacio de trabajo | 工作区 |
| site | sito | site | Standort | sitio | 站点 |
| facility | struttura | installation | Einrichtung | instalación | 设施 |
| cockpit | pannello iniziale | tableau de bord | Übersicht | panel | 首页 |
| place | luogo | lieu | Ort | lugar | 场所 |
| floor | piano | étage | Stockwerk | planta | 楼层 |
| floor plan | planimetria | plan (d'étage) | Grundriss | plano | 平面图 |
| rack | armadio | baie | Schrank | armario | 机柜 |
| position | posizione | position | Position | posición | 位置 |
| relation | relazione | relation | Beziehung | relación | 关系 |
| knowledge graph | grafo della conoscenza | graphe de connaissances | Wissensgraph | grafo de conocimiento | 知识图谱 |
| spare | ricambio | rechange | Ersatzgerät | repuesto | 备件 |
| custody | custodia | garde | Verwahrung | custodia | 保管 |
| lifecycle | ciclo di vita | cycle de vie | Lebenszyklus | ciclo de vida | 生命周期 |
| review (of a document) | revisione | révision | Prüfung | revisión | 审核 |
| key | chiave | clé | Schlüssel | clave | 键 |
| label (on a device) | etichetta | étiquette | Etikett | etiqueta | 标签 |
| beam model | modello del fascio | modèle de faisceau | Strahlmodell | modelo del haz | 束流模型 |
