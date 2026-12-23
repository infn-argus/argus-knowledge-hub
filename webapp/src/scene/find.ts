/** Finding records in a scene, and what it knows of how sure their places are. No three.js here. */
import { uidOf, type SceneDocument, type SceneRecord, type SceneTicket } from "./types";

const squash = (s: string) => s.normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/** The records that can be selected, each once, a desk's monitors too. */
export function recordsOf(doc: SceneDocument): SceneRecord[] {
  const out = new Map<string, SceneRecord>();
  for (const e of doc.entities) if (e.record && e.flags?.selectable !== false) out.set(e.record.uid, e.record);
  for (const r of Object.values(doc.records ?? {})) if (!out.has(r.uid)) out.set(r.uid, r);
  return [...out.values()];
}

/** The records whose key, name or type hold every word typed, whatever their separators and accents ("ac 43" finds
 *  LNF-AC-0043). Fewer than two letters or digits find nothing. Those whose key or name holds it come first. */
export function findIn(records: SceneRecord[], text: string): SceneRecord[] {
  const words = text.split(/\s+/).map(squash).filter(Boolean);
  if (words.join("").length < 2) return [];
  const all = (s: string) => words.every((w) => s.includes(w));
  const rank = (r: SceneRecord) => {
    const named = [r.key ?? "", r.name ?? ""].map(squash);
    // What only mentions it in brackets ("valve TCV-2 (structure AS-2)") comes after what is called so.
    const called = [r.key ?? "", (r.name ?? "").replace(/\([^)]*\)/g, "")].map(squash);
    return called.some(all) ? 0 : named.some(all) ? 1 : all([...named, squash(r.type ?? "")].join(" ")) ? 2 : 3;
  };
  return records.map((r) => ({ r, k: rank(r) })).filter((x) => x.k < 3)
    .sort((a, b) => a.k - b.k || (a.r.key ?? a.r.name ?? "").localeCompare(b.r.key ?? b.r.name ?? "", undefined, { numeric: true }))
    .map((x) => x.r);
}

/** How far off the records standing on the plan may be, in metres, for those not known to half a metre (§2.5). */
export function unsureOf(doc: SceneDocument): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of doc.entities) {
    const h = Math.round(e.pose.uncertainty.h_m * 10) / 10;   // half a pixel over half a metre is not worth saying
    const uid = uidOf(e.id);
    if (uid && e.role === "equipment" && e.parent === doc.scene.id && h > 0.5) out.set(uid, h);
  }
  return out;
}

/** The open tickets by the record they are shown on: its own, and those of what it holds (a rack's units). */
export function ticketsOf(doc: SceneDocument): Map<string, SceneTicket[]> {
  const out = new Map<string, SceneTicket[]>();
  for (const t of doc.overlays.incidents?.items ?? []) {
    for (const uid of new Set([uidOf(t.entity), uidOf(t.at)])) if (uid) out.set(uid, [...(out.get(uid) ?? []), t]);
  }
  return out;
}

/** How strictly each restricted room or zone is (1 to 4), by uid. */
export function levelsOf(doc: SceneDocument): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of doc.entities) {
    const uid = uidOf(e.id);
    if (uid && e.state?.restricted) out.set(uid, e.state.restricted_level ?? 1);
  }
  return out;
}

/** What the records say of themselves: rooms and zones not entered freely (why), and positions left empty. */
export function statesOf(doc: SceneDocument): { restricted: Map<string, string>; empty: Set<string> } {
  const restricted = new Map<string, string>(), empty = new Set<string>();
  for (const e of doc.entities) {
    const uid = uidOf(e.id);
    if (uid && e.state?.restricted) restricted.set(uid, e.state.restricted);
    if (uid && e.state?.empty) empty.add(uid);
  }
  return { restricted, empty };
}
