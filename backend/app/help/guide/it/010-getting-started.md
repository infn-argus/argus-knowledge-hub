---
title: Primi passi
summary: Che cos'è ARGUS, come si entra, come si sceglie un'area di lavoro e come ci si orienta, sul web e sul telefono.
keywords: [iniziare, accesso, entrare, login, keycloak, google, area di lavoro, menu, ricerca, pannello iniziale, primi passi, telefono, app, argus field, riservatezza, pagina iniziale, impostazioni, planimetrie, collegamenti]
order: 10
---

ARGUS Knowledge Hub tiene in un solo posto gli **apparati** di un acceleratore, il **lavoro** fatto su di essi
(le segnalazioni) e ciò che ne è **scritto** (i documenti), collegati tra loro. Ogni apparato mostra le sue
segnalazioni e i documenti che lo riguardano; ogni segnalazione mostra gli apparati e le procedure che servono;
ogni documento mostra a che cosa si applica.

## Seguire un problema dall'apparato alla soluzione

Una pompa ionica mostra un aumento inatteso della corrente:

1. Trova la sua scheda in **Apparati** (oppure inquadra l'etichetta con il telefono) e controlla l'unità e la sua
   posizione.
2. Leggi le segnalazioni esistenti, per vedere se il problema è già successo.
3. Apri i documenti che la riguardano e controllane la revisione e l'ambito.
4. Crea una segnalazione per il nuovo guasto, collegando l'apparato interessato e la procedura giusta.
5. Scrivi nella segnalazione l'indagine, il lavoro svolto e il risultato.

L'apparato dice di che cosa si tratta, la segnalazione racconta che cosa è successo, il documento dà le istruzioni o
il contesto. In ognuno di essi, **Simili** mostra anche ciò che altrove è scritto sullo stesso argomento, persino se
nessuno li ha collegati (vedi *Collegamenti*).

## Entrare

Apri nel browser l'indirizzo di ARGUS (in produzione, **https://hub.argus.infn.it**).

Scegli come entrare:

- **Accesso INFN** (o *Keycloak*): la tua utenza nel servizio di accesso. La sua pagina può offrire anche Google,
  per chi ha un'utenza Google.
- **Accedi con Google**: un'utenza Google.
- **Token API**: per programmi e strumenti, non per le persone.

La prima volta può darsi che un amministratore debba ancora darti accesso (vedi *Aree di lavoro, persone e ruoli*).
ARGUS ti riconosce dall'**indirizzo di posta**: entra con l'utenza il cui indirizzo è stato usato
dall'amministratore. Due utenze con indirizzi diversi (uno INFN e uno Gmail) sono, per ARGUS, due persone diverse,
ciascuna con i propri permessi.

Sul telefono, **ARGUS Field** usa la stessa utenza (vedi *L'app per telefono (ARGUS Field)*).

## Scegliere un'area di lavoro

Un'**area di lavoro** è un ambito separato, di solito una macchina o una struttura (SPARC, BTF, ELI…). Per prima cosa
controlla in quale area ti trovi. Possono comparire anche tipi del catalogo comune e schede che altre aree hanno
condiviso.

- Se hai accesso a una sola area, ci entri direttamente.
- Se ne hai diverse, scegline una nella pagina **Scegli un'area di lavoro**. In seguito puoi cambiarla dal nome in
  alto a sinistra (sul telefono: dal menu).
- Se non ne hai nessuna, la pagina te lo dice. Un amministratore senza aree trova invece un modulo: scrive un nome
  (per esempio *SPARC*) e preme **Crea area di lavoro**.

## Inizia da qui: riempire una nuova area di lavoro

Una nuova area contiene i tipi e nessuna scheda. La sua pagina iniziale mostra **Inizia da qui**, l'ordine che
funziona meglio: ogni passo dà al successivo qualcosa a cui collegarsi.

1. **I luoghi**: edifici, sale, stanze e armadi. Gli apparati si collocano poi al loro interno e compaiono sulla
   mappa.
2. **Gli apparati**: uno alla volta, descritti con parole tue o partendo dalla foto di una targhetta o da una scheda
   tecnica (*Inserimento guidato e assistito*), oppure un intero inventario da un foglio di calcolo (*Importare un
   foglio di calcolo*).
3. **I colleghi**: invitati per posta elettronica, ciascuno con un ruolo (*Aree di lavoro, persone e ruoli*).
4. **Un primo documento**: una procedura o una nota, da un tuo testo o da un file (*Documenti e base di
   conoscenza*).
5. **Una prima segnalazione**: un guasto, una richiesta o una manutenzione, collegata al suo apparato (*Le
   segnalazioni*).

Ogni passo è spuntato quando nell'area ce n'è almeno uno. Il riquadro scompare quando tutti i passi sono fatti, oppure
quando lo nascondi (la scelta è ricordata in quel browser). Un'area di sole schede (contratti, brevetti) non ha il
passo dei luoghi, e il suo secondo passo è la prima scheda. Le altre fonti (Jira, Confluence, un wiki, Git, una
configurazione EPIK8s) entrano da **Importazioni** (*Importare dati*).

Dopo **Crea area di lavoro**, un amministratore arriva alla pagina iniziale della nuova area, con *Inizia da qui*.

## Se non trovi la tua area di lavoro

Apri **Il mio account** e controlla il tuo indirizzo e i tuoi ruoli. Un indirizzo INFN e uno Gmail sono utenze diverse
in ARGUS, anche se sono entrambi tuoi.

Se manca l'area che ti aspetti, comunica al suo amministratore l'indirizzo che vedi in Il mio account e il nome
dell'area. Entrare serve a riconoscerti; da solo non dà accesso a un'area di lavoro.

## Orientarsi

La barra a sinistra contiene le sezioni principali, sempre nello stesso ordine (su un telefono o un tablet si apre con
**☰**, in alto a sinistra). In alto, ciò che si usa ogni giorno:

| Sezione | A che cosa serve |
|---|---|
| **Chiedi ad ARGUS** | domande con parole tue; può anche proporre modifiche, che applichi tu |
| **Inizio** | che cosa richiede attenzione adesso: segnalazioni aperte e non assegnate, attività in ritardo, revisioni e approvazioni |
| **Apparati** | gli apparati: sfogliarli per tipo, cercarli, filtrarli; la vista sulla **Mappa**; gli **Strumenti**: ricerca avanzata, fogli di calcolo, etichette e codici QR, modifica molti insieme |
| **Segnalazioni** | il lavoro: l'elenco e la **Bacheca**, per tipo, stato e persona assegnata |
| **Attività** | il lavoro pianificato e periodico |
| **Documenti** | la base di conoscenza: l'elenco, l'albero e la bacheca delle revisioni; modelli, rielaborazione di testi, ricerca avanzata |

Sotto **Esplora**, i modi di guardare tutto insieme:

| Sezione | A che cosa serve |
|---|---|
| **Mappa e planimetrie** | le schede che hanno una posizione, sulla mappa; **Planimetrie** elenca ogni piano, disegnato o in 3D |
| **Collegamenti** | come sono collegate le schede, che cosa dipende da che cosa, che cosa parla dello stesso argomento |
| **Modello del fascio** | il modello del trasporto del fascio della macchina, collegato ai suoi apparati |

In fondo:

| Sezione | A che cosa serve |
|---|---|
| **Da controllare** | ciò che aspetta la decisione di una persona: valori dedotti, proposte, conflitti, installazioni. Compare solo quando c'è qualcosa in attesa |
| **Centro assistenza** | chiedere aiuto ai servizi di un sito e seguire le proprie richieste |
| **Impostazioni** | tutto ciò che si configura: persone, tipi, importazioni, IA. **Trova un'impostazione** porta subito a quella che cerchi |

Negli elenchi di apparati, segnalazioni e documenti, il **riquadro dei tipi** accanto ai risultati elenca i tipi e
quante schede hanno. Scegline uno per vedere solo le sue schede (e quelle dei tipi al di sotto); **Cancella** li mostra
di nuovo tutti. Selezionando le righe compaiono le azioni su molte schede insieme; **Colonne** sceglie che cosa mostra la tabella.

In alto a destra: le notifiche; la **Guida** (questa); il tuo nome, per **Il mio account**, la **Lingua** e per uscire.

**+ Nuovo** (in alto a destra) crea una segnalazione, un apparato, un documento o un modello del fascio.

**Cerca ovunque** con la casella in alto, oppure con **Ctrl K** (⌘ K su un Mac): cerca insieme negli apparati, nelle
segnalazioni e nei documenti.

## Avere aiuto

- Questa **Guida**: cerca al suo interno, o apri un argomento dall'elenco.
- **Chiedi ad ARGUS**: chiedi "come faccio a…?" e risponde partendo da questa guida, passo per passo, e dalle schede della
  tua area di lavoro.
- **Riservatezza**: come ARGUS e la sua app usano i dati è spiegato in
  **https://hub.argus.infn.it/privacy.html** (con un collegamento anche nella pagina di accesso e nel menu dell'app).
