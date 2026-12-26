/** What stands out in a scene (docs/3d-architecture.md §7.2), on the rack room's fixture. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { findIn, recordsOf, statesOf, ticketsOf, unsureOf } from "../scene/find";
import { buildScene } from "../scene/renderers/three/adapter";
import { badgesOf } from "../scene/renderers/three/badges";
import { marksOf } from "../scene/renderers/three/marks";
import type { SceneDocument } from "../scene/types";

const load = (f: string) => JSON.parse(readFileSync(join(__dirname, "../../../docs/scene/fixtures", `${f}.scene.json`), "utf8")) as SceneDocument;
const LAYERS = ["places", "racks", "beamline", "fixed", "devices", "zones", "paths"];
const doc = load("rack-room");
const racks = doc.entities.filter((e) => e.kind === "rack").map((e) => e.record!.uid);
const unit = doc.entities.find((e) => e.kind === "rack_unit")!;
const room = doc.entities.find((e) => e.flags?.area && e.layer === "places")!.record!.uid;

function drawn() {
  const root = new THREE.Group();
  const built = buildScene(doc, root, LAYERS);
  const marks = marksOf(root, built.byUid, doc.styles, built.sync);
  const glow = (uid: string) => {
    let c = "";
    built.byUid.get(uid)!.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial;
      if (!c && (o as THREE.Mesh).isMesh && m.isMeshLambertMaterial && m.emissive.getHex()) c = `#${m.emissive.getHexString()}`;
    });
    return c;
  };
  const edges = (mark: string) => {
    const o = root.getObjectByName(`outline:${mark}`) as THREE.LineSegments | undefined;
    return o?.visible ? o.geometry.getAttribute("position").count / 24 : 0;
  };
  return { root, built, marks, glow, edges };
}

describe("what stands out", () => {
  it("takes its style from the scene; what is found is outlined together, and all is as before when it no longer is", () => {
    const { root, marks, glow, edges } = drawn();
    const before = new Map<THREE.Object3D, unknown>();
    root.traverse((o) => before.set(o, (o as THREE.Mesh).material));
    marks.set({ search_hit: racks });
    expect(glow(racks[0])).toBe(doc.styles.search_hit.colour);
    expect(edges("search_hit")).toBe(racks.length);
    marks.set({});
    expect(edges("search_hit")).toBe(0);
    for (const [o, m] of before) expect((o as THREE.Mesh).material).toBe(m);
    marks.dispose();
    expect(root.getObjectByName("outline:search_hit")).toBeUndefined();
  });

  it("the stronger mark wins: selected, pointed at, related, found; and is outlined once", () => {
    const { marks, glow, edges } = drawn();
    const [a] = racks;
    marks.set({ search_hit: [a], related: [a], hovered: [a] });
    expect(glow(a)).toBe(doc.styles.hovered.colour);
    expect([edges("hovered"), edges("related"), edges("search_hit")]).toEqual([1, 0, 0]);
    marks.set({ search_hit: [a], related: [a], hovered: [a], selected: [a] });
    expect(glow(a)).toBe(doc.styles.selected.colour);
    expect([edges("hovered"), edges("related"), edges("search_hit")]).toEqual([0, 0, 0]);
  });

  it("a unit selected in a rack that is related keeps the selection's colour", () => {
    const { marks, glow } = drawn();
    marks.set({ selected: [unit.record!.uid], related: [unit.parent.slice(6)] });
    expect(glow(unit.record!.uid)).toBe(doc.styles.selected.colour);
  });

  it("a room related takes the colour on its floor or glass, with no box around it", () => {
    const { marks, glow, edges } = drawn();
    marks.set({ related: [room] });
    expect(glow(room)).toBe(doc.styles.related.colour);
    expect(edges("related")).toBe(0);
  });

  it("nothing is outlined on a layer that is not shown", () => {
    const { built, marks, edges } = drawn();
    built.groups.racks.visible = false;
    marks.set({ related: racks });
    expect(edges("related")).toBe(0);
  });

  it("what is not sure is thinned, whatever else marks it", () => {
    const { built, marks, glow } = drawn();
    const uid = unit.record!.uid;
    marks.set({ uncertain: [uid], selected: [uid] });
    expect(glow(uid)).toBe(doc.styles.selected.colour);
    const m = (built.byUid.get(uid)!.children[0] as THREE.Mesh).material as THREE.Material;
    expect([m.transparent, m.opacity]).toEqual([true, doc.styles.uncertain.opacity]);
  });

  it("outlines go where a thing was moved", () => {
    const { root, built, marks } = drawn();
    marks.set({ related: [racks[0]] });
    const x = () => (root.getObjectByName("outline:related") as THREE.LineSegments).geometry.getAttribute("position").getX(0);
    const was = x();
    built.byUid.get(racks[0])!.position.x += 5;
    marks.follow();
    expect(x() - was).toBeCloseTo(5);
  });
});

describe("finding on a plan", () => {
  const r = (uid: string, key: string | null, name: string, type: string) => ({ uid, key, name, type });
  const all = [r("1", "LNF-AC-0043", "Unità esterna", "Air Conditioner"), r("2", "LNF-AC-0005", "Split", "Air Conditioner"),
               r("3", null, "Server room", "Room"), r("4", "SRV-1", "node", "Server")];
  const uids = (q: string) => findIn(all, q).map((x) => x.uid);
  it("ignores separators, case and accents, and wants every word", () => {
    expect(uids("ac 43")).toEqual(["1"]);
    expect(uids("lnfac0043")).toEqual(["1"]);
    expect(uids("unita esterna")).toEqual(["1"]);
    expect(uids("split 0005")).toEqual(["2"]);        // one word in its name, the other in its key
    expect(uids("split 0043")).toEqual([]);
  });
  it("finds by type too, after what is named so, in the order of the keys", () => {
    expect(uids("air cond")).toEqual(["2", "1"]);
    expect(uids("server")).toEqual(["3", "4"]);
  });
  it("puts what is called so before what only mentions it in brackets", () => {
    const two = [r("v", "A-1", "Valve (structure AS-2)", "Valve"), r("s", "B-1", "Structure AS-2", "Beamline Component")];
    expect(findIn(two, "structure as-2").map((x) => x.uid)).toEqual(["s", "v"]);
  });
  it("wants two letters or digits", () => {
    expect(uids("a")).toEqual([]);
    expect(uids(" - ")).toEqual([]);
  });
  it("lists a desk's monitors with the desk, each once, and nothing that is not a record", () => {
    const desks = load("annex-desks"), got = recordsOf(desks).map((x) => x.uid);
    expect(new Set(got).size).toBe(got.length);
    for (const uid of Object.keys(desks.records ?? {})) expect(got).toContain(uid);
  });
});

describe("how sure a place is", () => {
  it("says those off by more than half a metre, not for half a pixel more, and not a rack's units", () => {
    const at = (h_m: number) => ({ ...doc, entities: doc.entities.map((e) => ({ ...e, pose: { ...e.pose, uncertainty: { ...e.pose.uncertainty, h_m } } })) });
    expect(unsureOf(at(0.503)).size).toBe(0);
    const off = unsureOf(at(1.24));
    expect(off.get(racks[0])).toBe(1.2);
    expect(off.has(unit.record!.uid)).toBe(false);
  });
});

describe("what records say of themselves", () => {
  it("a restricted room's floor takes the style's colour, an empty position is faint in a dashed outline", () => {
    const { root, built, marks, edges } = drawn();
    marks.set({ restricted_area: [room], position_empty: [racks[0]] });
    const parts: THREE.MeshLambertMaterial[] = [];
    built.byUid.get(room)!.traverse((o) => { if ((o as THREE.Mesh).isMesh) parts.push((o as THREE.Mesh).material as THREE.MeshLambertMaterial); });
    expect(parts.some((m) => `#${m.color.getHexString()}` === doc.styles.restricted_area.colour)).toBe(true);
    expect(edges("position_empty")).toBe(1);
    const lines = root.getObjectByName("outline:position_empty") as THREE.LineSegments;
    expect(lines.material).toBeInstanceOf(THREE.LineDashedMaterial);
    expect(lines.geometry.getAttribute("lineDistance")).toBeTruthy();
  });

  it("a badge stands over its record, is hidden with it, and moves with it", () => {
    const { root, built } = drawn();
    const o = built.byUid.get(racks[0])!, layer = built.groups.racks;
    const badges = badgesOf(root, built.byUid, new Map([[racks[0], 3], ["not here", 1]]));
    expect(badges.sprites).toHaveLength(1);
    const [b] = badges.sprites;
    expect(b.userData.uid).toBe(racks[0]);
    badges.follow(true);
    const top = new THREE.Box3().setFromObject(o);
    expect(b.visible).toBe(true);
    expect(b.position.y).toBeGreaterThan(top.max.y);
    const x = b.position.x;
    built.movable.get(racks[0])!.position.x += 2;
    badges.follow(true);
    expect(b.position.x).toBeCloseTo(x + 2);
    layer.visible = false;
    badges.follow(true);
    expect(b.visible).toBe(false);
    layer.visible = true;
    badges.follow(false);
    expect(b.visible).toBe(false);
    badges.dispose();
    expect(root.getObjectByName(`badge:${racks[0]}`)).toBeUndefined();
  });

  it("badges over one another are one, with their sum, and come apart from nearby", () => {
    const { root, built } = drawn();
    const badges = badgesOf(root, built.byUid, new Map(racks.map((r, k) => [r, k + 1])));
    badges.follow(true);
    const camera = new THREE.PerspectiveCamera(45, 1.5, 0.1, 5000);
    const from = (far: number) => {
      const c = new THREE.Box3().setFromObject(built.byUid.get(racks[0])!).getCenter(new THREE.Vector3());
      camera.position.set(c.x, c.y + far, c.z + far);
      camera.lookAt(c);
      camera.updateMatrixWorld(true);
      badges.group(camera, 900, 600);
      return badges.sprites.filter((x) => x.visible);
    };
    const one = from(2000);
    expect(one).toHaveLength(1);
    expect(one[0].userData.together).toEqual(racks);
    expect(from(3).length).toBeGreaterThan(1);
    badges.follow(true);
    expect(badges.sprites.every((x) => x.visible && !x.userData.together)).toBe(true);
  });

  it("a unit's ticket is its own and its rack's", () => {
    const t = { uid: "t", key: "T-1", title: "x", state: "open", priority: null };
    const d = { ...doc, overlays: { ...doc.overlays, incidents: { items: [{ ...t, entity: unit.id, at: unit.parent }, { ...t, uid: "u", entity: unit.parent, at: unit.parent }] } },
                entities: doc.entities.map((e) => (e.id === unit.id ? { ...e, state: { empty: true } } : e)) };
    const got = ticketsOf(d);
    expect(got.get(unit.record!.uid)!.map((x) => x.uid)).toEqual(["t"]);
    expect(got.get(unit.parent.slice(6))!.map((x) => x.uid)).toEqual(["t", "u"]);
    expect(statesOf(d).empty.has(unit.record!.uid)).toBe(true);
  });
});
