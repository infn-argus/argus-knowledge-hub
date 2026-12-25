# Languages of the interface

The web app is in English, Italian, French, German, Spanish (of Spain) and Simplified Chinese. This is a trial:
the menu, the home page (cockpit) and the asset page are translated; every other page, the server's messages, the
e-mails, the names of the built-in types and fields, the phone app and the guide are still in English.

A person chooses the language under **My account → Language**. It is kept with the account (`users.language`,
`PUT /v1/me/language`) and in the browser, so the first page is already in it. Changing it loads the page again.

Not translated on purpose:

- what people write: names, documents, tickets, comments, the types and fields of a workspace;
- names of systems and methods: ARGUS, EPICS, Channel Access, Access Point, Jira, Markdown;
- record keys, codes and the relation names people type (`part of`, `powers`).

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

## Adding texts, pages and languages

Run these in `webapp/`:

| Command | What it does |
|---|---|
| `node scripts/i18n.mjs wrap src/pages/X.tsx` | puts `tr()` around the plain texts and lists the ones to do by hand |
| `node scripts/i18n.mjs missing` | the texts each language lacks |
| `npx vitest run src/__tests__/i18n.test.tsx` | the check below |

Add a finished page to `FINISHED` in `scripts/i18n.mjs`. The check fails when a text is missing in a language, a
translation is left over, a `{value}` or an element is lost, a finished page has a plain text, or a destructive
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
