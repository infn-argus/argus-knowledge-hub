import type { ReactNode } from "react";
import { builtIn, msg, Tr } from "./index";

/** How each kind of connection ARGUS ships is said on a record's page, from its two ends: [this one → the other, the
 *  other → this one]. `<a/>` is the other record. "Outbound: feeds → Pump IP-1" asked the reader to know what outbound
 *  is and to turn the arrow into a sentence. */
const SAID: Record<string, [string, string]> = {
  "acts on": [msg("This acts on <a/>"), msg("<a/> acts on this")],
  actuates: [msg("This actuates <a/>"), msg("<a/> actuates this")],
  "air-conditions": [msg("This air-conditions <a/>"), msg("<a/> air-conditions this")],
  "assigned to": [msg("This is assigned to <a/>"), msg("<a/> has this assigned to it")],
  "associated with": [msg("This goes with <a/>"), msg("<a/> goes with this")],
  "backed up to": [msg("This is backed up to <a/>"), msg("<a/> holds the backup of this")],
  "beam of": [msg("This is the beam of <a/>"), msg("<a/> has this as its beam")],
  "branches to": [msg("This branches to <a/>"), msg("<a/> branches to this")],
  "connected to": [msg("This is connected to <a/>"), msg("<a/> is connected to this")],
  "connects to": [msg("This is connected to <a/>"), msg("<a/> is connected to this")],
  "contained in": [msg("This is inside <a/>"), msg("<a/> contains this")],
  controls: [msg("This controls <a/>"), msg("<a/> controls this")],
  "cooled by": [msg("This is cooled by <a/>"), msg("<a/> is cooled by this")],
  cools: [msg("This cools <a/>"), msg("<a/> cools this")],
  "covered by": [msg("This is covered by <a/>"), msg("<a/> is covered by this")],
  covers: [msg("This covers <a/>"), msg("<a/> covers this")],
  "delivered by": [msg("This comes through <a/>"), msg("This delivers <a/>")],
  "depends on": [msg("This depends on <a/>"), msg("<a/> depends on this")],
  "deployed by": [msg("This is installed by <a/>"), msg("This installs <a/>")],
  "deployed on": [msg("This is installed on <a/>"), msg("<a/> is installed on this")],
  "described by": [msg("This is described by <a/>"), msg("This describes <a/>")],
  drives: [msg("This drives <a/>"), msg("<a/> drives this")],
  "fed from": [msg("This is fed from <a/>"), msg("This feeds <a/>")],
  feeds: [msg("This feeds <a/>"), msg("<a/> feeds this")],
  for: [msg("This is for <a/>"), msg("<a/> has this for it")],
  "gas from": [msg("This gets its gas from <a/>"), msg("This gives gas to <a/>")],
  "hosted on": [msg("This runs on <a/>"), msg("<a/> runs on this")],
  illuminates: [msg("This lights <a/>"), msg("<a/> lights this")],
  "in work package": [msg("This is in the work package <a/>"), msg("This work package includes <a/>")],
  "installation of": [msg("This is the fitting of <a/>"), msg("<a/> is fitted by this")],
  "installed at": [msg("This is fitted at <a/>"), msg("<a/> is fitted here")],
  "instance of": [msg("This is one of <a/>"), msg("<a/> is one of these")],
  "licensed by": [msg("This is licensed by <a/>"), msg("This licenses <a/>")],
  "located in": [msg("This is in <a/>"), msg("<a/> is in here")],
  "maintained by": [msg("This is looked after by <a/>"), msg("This looks after <a/>")],
  measures: [msg("This measures <a/>"), msg("<a/> measures this")],
  models: [msg("This is the model of <a/>"), msg("<a/> is the model of this")],
  "mounted on": [msg("This is mounted on <a/>"), msg("<a/> is mounted on this")],
  moves: [msg("This moves <a/>"), msg("<a/> moves this")],
  observes: [msg("This watches <a/>"), msg("<a/> watches this")],
  "on segment": [msg("This is on the segment <a/>"), msg("<a/> is on this segment")],
  "part of": [msg("This is part of <a/>"), msg("<a/> is part of this")],
  "placed on": [msg("This is placed on <a/>"), msg("<a/> is placed on this")],
  "port of": [msg("This is a port of <a/>"), msg("<a/> is a port of this")],
  powers: [msg("This powers <a/>"), msg("<a/> powers this")],
  protects: [msg("This protects <a/>"), msg("<a/> protects this")],
  "provided by": [msg("This is provided by <a/>"), msg("This provides <a/>")],
  "purchased with": [msg("This was bought with <a/>"), msg("<a/> was bought with this")],
  "reached through": [msg("This is reached through <a/>"), msg("<a/> is reached through this")],
  reads: [msg("This reads <a/>"), msg("<a/> reads this")],
  "realized by": [msg("This position holds <a/>"), msg("This fills the position <a/>")],
  "redundantly delivered by": [msg("This also comes through <a/>"), msg("This is a second supply of <a/>")],
  regulates: [msg("This regulates <a/>"), msg("<a/> regulates this")],
  relieves: [msg("This relieves <a/>"), msg("<a/> relieves this")],
  runs: [msg("This runs <a/>"), msg("<a/> runs this")],
  "runs on": [msg("This runs on <a/>"), msg("<a/> runs on this")],
  "served by": [msg("This is served by <a/>"), msg("This serves <a/>")],
  "serves model": [msg("This serves the model <a/>"), msg("<a/> is served by this")],
  similar: [msg("This is similar to <a/>"), msg("<a/> is similar to this")],
  "spare for": [msg("This is a spare for <a/>"), msg("<a/> is a spare for this")],
  "starts at": [msg("This starts at <a/>"), msg("<a/> is where this starts from")],
  "supplied by": [msg("This is supplied by <a/>"), msg("This supplies <a/>")],
  supplies: [msg("This supplies <a/>"), msg("<a/> supplies this")],
  "upstream of": [msg("This is upstream of <a/>"), msg("<a/> is upstream of this")],
  views: [msg("This looks at <a/>"), msg("<a/> looks at this")],
};

/** One connection as a sentence about the record in hand: "This feeds Pump IP-1", "Rack A3 feeds this". A kind a
 *  workspace made has no sentence of its own, and keeps its name between the two with an arrow. */
export function Connection({ relation, outbound, other }: { relation: string; outbound: boolean; other: ReactNode }) {
  const said = Object.prototype.hasOwnProperty.call(SAID, relation) ? SAID[relation] : undefined;
  if (said) return <Tr text={said[outbound ? 0 : 1]} tags={{ a: () => other }} />;
  return outbound ? <>{builtIn(relation)} → {other}</> : <>{other} → {builtIn(relation)}</>;
}
