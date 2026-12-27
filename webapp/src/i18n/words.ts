import { msg, word } from "./index";

/** The fixed vocabularies ARGUS ships, shown with word(): states, priorities, lifecycles, statuses, reasons. */
export const WORDS = [
  msg("new"), msg("open"), msg("in progress"), msg("waiting"), msg("on hold"), msg("closed"), msg("done"), msg("resolved"),
  msg("cancelled"), msg("to do"), msg("reopened"),
  msg("critical"), msg("highest"), msg("high"), msg("medium"), msg("low"), msg("lowest"),
  msg("draft"), msg("in review"), msg("approved"), msg("effective"), msg("superseded"), msg("obsolete"), msg("archived"),
  msg("active"), msg("retired"), msg("merged"), msg("planned"), msg("installed"), msg("in stock"), msg("in repair"),
  msg("decommissioned"), msg("scrapped"),
  msg("confirmed"), msg("proposed"), msg("rejected"), msg("withdrawn"), msg("accepted"), msg("outranked"), msg("pending"),
  msg("ignored"), msg("past"), msg("current"), msg("future"),
  msg("failure"), msg("maintenance"), msg("upgrade"), msg("relocation"), msg("decommissioning"), msg("unknown"),
  msg("position"), msg("route"), msg("outline"),
  msg("created"), msg("edit"), msg("update"), msg("location"), msg("attachment"), msg("label"), msg("mapped"),
  msg("type changed"), msg("type migrated"),
  msg("qrcode"), msg("barcode"), msg("serial"), msg("rfid"), msg("user"), msg("vendor"), msg("system"),
  msg("read"), msg("create"), msg("modify"), msg("delete"), msg("approve"), msg("manage members"),
  // Of jobs, imports and exports, proposals.
  msg("applied"), msg("failed"), msg("published"), msg("running"), msg("completed"), msg("succeeded"),
  msg("skipped"), msg("finalized"), msg("ready to publish"), msg("awaiting approval"), msg("awaiting mapping"),
  msg("verified"), msg("rolled back"), msg("reverted"), msg("ready to finalize"), msg("dry run ready"),
  msg("unmatched"), msg("ambiguous"), msg("refused"), msg("ready"), msg("queued"), msg("quarantined"),
  msg("publishing"), msg("passed"), msg("inferred"), msg("discarded"), msg("verifying"), msg("transferring"),
  msg("stale"), msg("staging"), msg("requested"), msg("previewed"), msg("needs decisions"), msg("importing"),
  msg("generating"), msg("finished"), msg("expired"), msg("evidence"), msg("declined"), msg("consistent"),
  msg("complete"), msg("candidate"), msg("blocked"), msg("applying"), msg("abandoned"), msg("revoked"),
  msg("analysing"), msg("full"), msg("selective"), msg("incremental"), msg("provisional"), msg("warning"),
  msg("error"), msg("info"), msg("saved"), msg("partial"), msg("deprecated"), msg("validated"), msg("suspended"),
  msg("review"), msg("asset"), msg("ticket"), msg("document"), msg("robot"), msg("personal"), msg("high risk"),
  // Of documents, their templates and what they come from.
  msg("procedure"), msg("note"), msg("manual"), msg("drawing"), msg("runbook"), msg("specification"),
  msg("design report"), msg("test report"), msg("maintenance report"), msg("commissioning record"), msg("logbook entry"), msg("meeting minutes"),
  msg("safety document"), msg("work instruction"), msg("paste"), msg("email"), msg("intake"), msg("import"),
  msg("official"), msg("workspace"), msg("chosen by you"), msg("the official template"), msg("fetching"), msg("invalid"),
  msg("signed"), msg("unsigned"),
  // Of a workspace bundle: what it holds, and what stays behind.
  msg("workspace packages"), msg("icons"), msg("types"), msg("shared lists"), msg("ticket workflows"), msg("roles"),
  msg("objects"), msg("assets"), msg("asset comments"), msg("asset history"), msg("asset labels"), msg("asset tickets"), msg("import snapshots"),
  msg("connections"), msg("tickets"), msg("ticket comments"), msg("ticket history"), msg("ticket links"), msg("ticket escalations"),
  msg("documents"), msg("document revisions"), msg("document folders"), msg("document navigation placements"), msg("document relations"), msg("attachments"),
  msg("document templates"), msg("document template versions"), msg("document generations"), msg("activity series"), msg("activities"), msg("activity workspaces"),
  msg("location observations"), msg("spatial features"), msg("place levels"), msg("floor plans"), msg("indoor placements"), msg("rack mountings"),
  msg("geometry definitions"), msg("facility tours"), msg("indoor ways"), msg("beam model documents"), msg("beam model values"), msg("beam asset bindings"),
  msg("equipment class requests"), msg("ai suggestions"), msg("access reviews"), msg("review escalations"), msg("golden incidents"), msg("llm configs"),
  msg("import configs"), msg("memberships"), msg("role bindings"), msg("notification subscriptions"), msg("record watchers"), msg("ticket watchers"),
  msg("people"), msg("ledger conflicts"), msg("ledger decisions"), msg("ledger streams"), msg("the evidence ledger keeps the source installation's sequence and proof; a bundle carries the records' current state and history — move the ledger with the signed portable archive"), msg("a record of a migration run on the source installation; its results are the records themselves"),
  msg("assistant conversations and their feedback are personal, and stay where they were held"), msg("secret or runtime state of the source installation"), msg("map tiles"), msg("AI service"),
  // Of a beam model: what its elements are and do, its datasets and its beams (beam_model_core/vocabulary.py).
  msg("particle transport"), msg("photon transport"), msg("focusing"), msg("defocusing"), msg("bending"), msg("steering"), msg("horizontal steering"),
  msg("vertical steering"), msg("acceleration"), msg("deceleration"), msg("deflection"), msg("bunching"), msg("chromatic correction"), msg("nonlinear correction"),
  msg("radiation emission"), msg("branching"), msg("merging"), msg("pulsed"), msg("beam source"), msg("beam destination"), msg("interaction point"),
  msg("diagnostic"), msg("interceptive"), msg("non interceptive"), msg("beam position measurement"), msg("beam angle measurement"), msg("beam profile measurement"), msg("beam size measurement"),
  msg("beam intensity measurement"), msg("beam energy measurement"), msg("beam loss measurement"), msg("beam timing measurement"), msg("optical measurement"), msg("aperture limiting"), msg("material interaction"),
  msg("vacuum boundary"), msg("vacuum isolation"), msg("beam protection"), msg("beam interception"), msg("powered"), msg("movable"), msg("retractable"),
  msg("interlocked"), msg("alignment sensitive"), msg("survey reference"), msg("mechanical support"), msg("virtual"), msg("dipole"), msg("quadrupole"),
  msg("sextupole"), msg("octupole"), msg("multipole"), msg("solenoid"), msg("corrector"), msg("kicker"), msg("septum"),
  msg("undulator"), msg("wiggler"), msg("generic magnet"), msg("rf cavity"), msg("accelerating structure"), msg("buncher"), msg("decelerating structure"),
  msg("rf deflector"), msg("crab cavity"), msg("rf gun"), msg("generic rf"), msg("bpm"), msg("screen"), msg("profile monitor"),
  msg("wire scanner"), msg("current transformer"), msg("dc current transformer"), msg("wall current monitor"), msg("faraday cup"), msg("beam loss monitor"), msg("spectrometer"),
  msg("bunch length monitor"), msg("beam arrival monitor"), msg("synchrotron light monitor"), msg("camera"), msg("photodiode"), msg("power meter"), msg("wavefront sensor"),
  msg("optical spectrometer"), msg("emittance meter"), msg("generic monitor"), msg("stripping foil"), msg("injection foil"), msg("injection element"), msg("extraction element"),
  msg("collimator"), msg("scraper"), msg("mask"), msg("absorber"), msg("beam stopper"), msg("beam dump"), msg("target"),
  msg("protection block"), msg("beam pipe"), msg("vacuum chamber"), msg("bellows"), msg("flange"), msg("transition"), msg("gate valve"),
  msg("fast valve"), msg("vacuum window"), msg("differential pumping section"), msg("pump port"), msg("gauge port"), msg("generic vacuum"), msg("foil"),
  msg("window"), msg("wire"), msg("converter"), msg("gas target"), msg("gas jet"), msg("crystal"), msg("generic material"),
  msg("mirror"), msg("lens"), msg("beam splitter"), msg("polarizer"), msg("waveplate"), msg("optical crystal"), msg("grating"),
  msg("prism"), msg("aperture"), msg("iris"), msg("optical filter"), msg("optical amplifier"), msg("generic optical"), msg("electron source"),
  msg("positron source"), msg("ion source"), msg("proton source"), msg("laser source"), msg("photon source"), msg("generic source"), msg("experimental target"),
  msg("girder"), msg("support"), msg("mover"), msg("translation stage"), msg("rotation stage"), msg("fiducial"), msg("alignment reference"),
  msg("drift"), msg("marker"), msg("reference point"), msg("observation point"), msg("thin lens"), msg("generic"), msg("design"),
  msg("commissioning"), msg("electron"), msg("positron"), msg("proton"), msg("ion"), msg("particles"), msg("human confirmed"),
  // Of a room or a zone: why it is not entered freely.
  msg("Radiation area"), msg("Laser controlled area"), msg("Access zone"), msg("Supervised radiation area"), msg("Controlled radiation area"),
  msg("Prohibited radiation area"), msg("Entry is interlocked"), msg("Entry is radiation-controlled"),
  // Of a floor plan: where its picture comes from.
  msg("drawn"), msg("indoors"), msg("image"), msg("pdf"), msg("dxf"), msg("svg"),
  // Of a rack survey: where a value was read.
  msg("rack photo"), msg("photo"), msg("typed"), msg("seen on the photo of the rack"), msg("read on the rails"), msg("the numbers on the rails"),
  // Of an import: its source, and how it ended.
  msg("Jira objects"), msg("Jira tickets"), msg("EPIK8s control"), msg("Spreadsheet"), msg("Import complete"), msg("Transfer complete"), msg("tag"),
  // Of a ticket: what its history, its links and its workflow name.
  msg("Assignee"), msg("Status"), msg("Priority"), msg("Attachment"), msg("Attachment audience"), msg("Linked asset"), msg("Linked ticket"),
  msg("Linked document"), msg("Asset"), msg("Team"), msg("Ticket created"), msg("priority"), msg("summary"), msg("impact"), msg("subject"),
  msg("labels"), msg("keywords"), msg("approver"), msg("assignee"), msg("resolution"), msg("comment"), msg("deleted"), msg("requester"), msg("internal"),
  // Of a field: its kind.
  msg("string"), msg("text"), msg("integer"), msg("float"), msg("boolean"), msg("date"), msg("datetime"), msg("enumeration"), msg("reference"), msg("current user"), msg("group"),
  // Of what a rack's photo was read as.
  msg("name"), msg("key"), msg("units"), msg("height u"), msg("start u"), msg("face"), msg("manufacturer"), msg("model"), msg("type"),
];

/** Why a room or a zone is not entered freely, as the server says it: one or more of the sentences above. */
export const entryRule = (why: string): string => why.split(". ").map(word).join(". ");
