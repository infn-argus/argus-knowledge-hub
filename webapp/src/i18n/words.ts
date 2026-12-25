import { msg } from "./index";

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
];
