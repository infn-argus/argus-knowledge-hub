/**
 * The three.js adapter of the scene contract (docs/3d-architecture.md §11.1): it draws an `argus.scene/1.0`
 * document without deciding what anything looks like. Every size, colour and position comes from the server's
 * compiled geometry. The only exceptions are the colours of edge lines, which the contract does not carry yet, and
 * how transparency is drawn.
 *
 * Each entity is a group at its pose (its parent's frame: a unit inside its rack's group), holding a mesh per part.
 * Entities that share a geometry share its buffers and materials, and repeated opaque parts are drawn in one call
 * (batches.ts): a rack room of identical units is one box, drawn once.
 * Picking data sits on each mesh's `userData` (a `Picked`), and the record each entity stands for is in `byUid`.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { batchParts, type Batch } from "./batches";
import type { FetchModel, ModelMesh } from "./models";
import { uidOf, type SceneDocument, type SceneEntity, type ScenePart, type Vec3 } from "../../types";

/** What a pick reports: the record, and how the page should treat it. */
export interface Picked { uid: string; name: string; key: string | null; type: string; rack?: boolean; inRack?: string;
  /** A room or a zone: chosen only when nothing else is under the pointer, since everything stands inside one. */
  area?: boolean }

/** Edge lines by part, as the page drew them; anything else gets a dark slate. */
const EDGES: Record<string, { colour: string; opacity?: number }> = {
  cabinet: { colour: "#0f172a" }, walls: { colour: "#0f766e", opacity: 0.6 }, area: { colour: "#a16207", opacity: 0.6 },
  slab: { colour: "#475569" }, floor_slab: { colour: "#475569" },
};

export interface BuiltScene {
  /** One group per layer, under the target. */
  groups: Record<string, THREE.Group>;
  /** Each entity's group, by entity id. */
  objects: Map<string, THREE.Group>;
  /** The object a record's selection is measured on, by record uid. */
  byUid: Map<string, THREE.Object3D>;
  /** The groups of records that stand on this plan itself (they can be moved here), by record uid. */
  movable: Map<string, THREE.Group>;
  /** What the pointer can pick. */
  pickable: THREE.Object3D[];
  /** The entity a record uid stands for. */
  entityOf: Map<string, SceneEntity>;
  /** Repeated parts, drawn in one call each (batches.ts). */
  batches: Batch[];
  /** To call after moving an object or changing a mesh's material. */
  sync: () => void;
  /** To call when the scene is taken down: models still on their way are dropped. */
  drop: () => void;
}

/** Draws the scene into `target`, with a group per layer id in `layers` (anything else goes to `fallback`). */
export function buildScene(doc: SceneDocument, target: THREE.Object3D, layers: readonly string[],
                           fallback = "devices", representation = "schematic",
                           /** With it uploaded models are drawn, once they are here (`arrived`); until then, and
                            *  without it, a box of their size. */
                           models?: { fetch: FetchModel; arrived: () => void }): BuiltScene {
  const groups: Record<string, THREE.Group> = {};
  for (const id of layers) {
    groups[id] = new THREE.Group();
    groups[id].name = `layer:${id}`;
    target.add(groups[id]);
  }
  const objects = new Map<string, THREE.Group>();
  const byUid = new Map<string, THREE.Object3D>();
  const movable = new Map<string, THREE.Group>();
  const entityOf = new Map<string, SceneEntity>();
  const pickable: THREE.Object3D[] = [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));

  // Shared buffers and materials: the same part in the same colour is uploaded once.
  const geos = new Map<string, THREE.BufferGeometry>();
  const mats = new Map<string, THREE.Material>();
  const shared = <T>(cache: Map<string, T>, key: string, make: () => T): T => {
    let x = cache.get(key);
    if (!x) cache.set(key, (x = make()));
    return x;
  };
  const material = (p: ScenePart, lit = true, double = false) => {
    const colour = p.colour ?? "#64748b", opacity = p.opacity ?? 1;
    return shared(mats, `${lit}|${double}|${colour}|${opacity}`, () => {
      const opts = { color: colour, transparent: opacity < 1, opacity,
                     // Faint glass (a rack, a room's walls, a zone) never hides what stands behind or inside it.
                     depthWrite: opacity >= 0.3, side: double ? THREE.DoubleSide : THREE.FrontSide };
      return lit ? new THREE.MeshLambertMaterial(opts) : new THREE.MeshBasicMaterial(opts);
    });
  };
  const edgesOf = (geo: THREE.BufferGeometry, part: string | undefined, key: string) => {
    const style = EDGES[part ?? ""] ?? { colour: "#334155" };
    const lines = new THREE.LineSegments(
      shared(geos, `edges|${key}`, () => new THREE.EdgesGeometry(geo, 30)),
      shared(mats, `line|${style.colour}|${style.opacity ?? 1}`, () => new THREE.LineBasicMaterial({
        color: style.colour, transparent: style.opacity != null, opacity: style.opacity ?? 1 })));
    lines.userData = { edges: true };
    return lines;
  };

  /** The objects of one part, in its entity's frame. */
  const partObjects = (p: ScenePart): THREE.Object3D[] => {
    const at = p.at ?? [0, 0, 0];
    const place = (o: THREE.Object3D) => { o.position.set(at[0], at[1], at[2]); o.rotation.y = p.yaw ?? 0; return o; };
    const s = p.size ?? [0, 0, 0];
    switch (p.prim) {
      case "box": {
        const key = `box|${s.join(",")}`;
        const geo = shared(geos, key, () => new THREE.BoxGeometry(s[0], s[1], s[2]));
        const out: THREE.Object3D[] = [place(new THREE.Mesh(geo, material(p)))];
        if (p.edges) out.push(place(edgesOf(geo, p.part, key)));
        return out;
      }
      case "cylinder": {
        // Its diameter across, its length along local z (the beam).
        const geo = shared(geos, `cyl|${s.join(",")}`, () => new THREE.CylinderGeometry(s[0] / 2, s[0] / 2, s[2], 24).rotateX(Math.PI / 2));
        return [place(new THREE.Mesh(geo, material(p)))];
      }
      case "plane": {
        const geo = shared(geos, `plane|${s[0]},${s[1]}`, () => new THREE.PlaneGeometry(s[0], s[1]));
        return [place(new THREE.Mesh(geo, material(p, false)))];
      }
      case "extrusion": {
        const pts = p.points ?? [];
        if (pts.length < 3) return [];
        // A footprint [x, z] raised from `base` by `height`: the shape is drawn in x, -z and turned up.
        const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
        const geo = new THREE.ExtrudeGeometry(shape, { depth: p.height ?? 0, bevelEnabled: false });
        const mesh = new THREE.Mesh(geo, material(p, true, true));
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = p.base ?? 0;
        const out: THREE.Object3D[] = [mesh];
        if (p.edges) {
          const style = EDGES[p.part ?? ""] ?? { colour: "#334155" };
          const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({
            color: style.colour, transparent: style.opacity != null, opacity: style.opacity ?? 1 }));
          lines.rotation.x = -Math.PI / 2;
          lines.position.y = p.base ?? 0;
          lines.userData = { edges: true };
          out.push(lines);
        }
        return out;
      }
      case "tube": {
        const from = new THREE.Vector3(...(p.from ?? [0, 0, 0])), to = new THREE.Vector3(...(p.to ?? [0, 0, 0]));
        const len = from.distanceTo(to);
        if (len === 0) return [];
        const r = p.radius ?? 0.025;
        const mesh = new THREE.Mesh(shared(geos, `tube|${r}|${len}`, () => new THREE.CylinderGeometry(r, r, len, r < 0.02 ? 8 : r < 0.06 ? 14 : 28)), material(p));
        mesh.position.copy(from).add(to).multiplyScalar(0.5);
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
        return [mesh];
      }
      case "polyline": {
        const pts = (p.points ?? []).map((q) => new THREE.Vector3(q[0], q[1] ?? 0, q[2] ?? 0));
        return [new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
          shared(mats, `polyline|${p.colour}`, () => new THREE.LineBasicMaterial({ color: p.colour ?? "#0891b2" })))];
      }
      case "gltf": {
        const box = place(new THREE.Mesh(shared(geos, `box|${s.join(",")}`, () => new THREE.BoxGeometry(s[0], s[1], s[2])),
          material({ ...p, colour: p.colour ?? "#94a3b8", opacity: models ? 0.35 : 1 })));
        box.rotation.y = 0;              // its size is as it stands, already turned
        return [box];
      }
      default:
        return [];   // a primitive this client does not know: drawn as the geometry's bounds (below)
    }
  };

  const pickedOf = (e: SceneEntity): Picked | null => {
    if (!e.record || e.flags?.selectable === false) return null;
    const p: Picked = { uid: e.record.uid, name: e.record.name ?? "", key: e.record.key, type: e.record.type ?? "" };
    if (e.kind === "rack") p.rack = true;
    if (e.kind === "rack_unit") p.inRack = uidOf(e.parent) ?? undefined;
    if (e.flags?.area) p.area = true;
    return p;
  };

  /** Many boxes nobody picks (a building's walls), as one mesh per colour. */
  const merged = (parts: ScenePart[]): THREE.Object3D[] => {
    const by = new Map<THREE.Material, THREE.BufferGeometry[]>();
    for (const p of parts) {
      const s = p.size ?? [0, 0, 0], at = p.at ?? [0, 0, 0], m = material(p);
      const geo = new THREE.BoxGeometry(s[0], s[1], s[2]).rotateY(p.yaw ?? 0).translate(at[0], at[1], at[2]);
      by.set(m, [...(by.get(m) ?? []), geo]);
    }
    return [...by].map(([m, list]) => {
      const mesh = new THREE.Mesh(mergeGeometries(list), m);
      list.forEach((g) => g.dispose());
      return mesh;
    });
  };

  const awaited: { part: ScenePart; box: THREE.Object3D; group: THREE.Group }[] = [];
  const layerOf = (e: SceneEntity) => (e.layer && groups[e.layer] ? e.layer : fallback);
  const build = (e: SceneEntity): THREE.Group => {
    const known = objects.get(e.id);
    if (known) return known;
    const g = new THREE.Group();
    g.name = e.id;
    g.position.set(e.pose.t[0], e.pose.t[1], e.pose.t[2]);
    if (e.pose.q) g.quaternion.set(e.pose.q[0], e.pose.q[1], e.pose.q[2], e.pose.q[3]);
    else g.rotation.y = e.pose.yaw ?? 0;
    objects.set(e.id, g);
    const own = pickedOf(e);
    if (own) {
      g.userData = own;
      byUid.set(own.uid, g);
      entityOf.set(own.uid, e);
    }
    const geometry = doc.geometries[e.geometry[representation] ?? Object.values(e.geometry)[0]];
    let unknown = false;
    let parts = geometry?.parts ?? [];
    if (!own && parts.length > 8 && parts.every((p) => p.prim === "box" && !p.record && !p.edges)) {
      for (const o of merged(parts)) {
        o.userData = { owner: null, part: e.kind };
        g.add(o);
      }
      parts = [];
    }
    for (const p of parts) {
      const made = partObjects(p);
      if (!made.length && !["box", "cylinder", "plane", "extrusion", "tube", "polyline", "gltf"].includes(p.prim)) unknown = true;
      // A part that is a record of its own (a monitor on a desk) selects that record; the rest select their entity.
      const rec = p.record && p.record !== e.record?.uid ? doc.records?.[p.record] : undefined;
      const picked: Picked | null = rec ? { uid: rec.uid, name: rec.name ?? "", key: rec.key, type: rec.type ?? "" } : own;
      for (const o of made) {
        o.userData = { ...o.userData, part: p.part, prim: p.prim, owner: picked?.uid ?? null };
        if (picked && !o.userData.edges) {
          Object.assign(o.userData, picked);
          pickable.push(o);
          if (rec && !byUid.has(rec.uid)) byUid.set(rec.uid, o);
        }
        g.add(o);
        if (p.prim === "gltf" && p.asset && p.bounds) awaited.push({ part: p, box: o, group: g });
      }
    }
    if (unknown && geometry?.bounds) {
      const { min, max } = geometry.bounds;
      const box = new THREE.Mesh(new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]),
        material({ prim: "box", colour: "#94a3b8", opacity: 0.5 }));
      box.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
      if (own) { Object.assign(box.userData, own); pickable.push(box); }
      g.add(box);
    }
    // In its parent's frame (a unit in its rack), else on its layer of the plan.
    const parent = byId.get(e.parent);
    if (parent) build(parent).add(g);
    else {
      groups[layerOf(e)].add(g);
      if (own && !e.on_plan && e.role === "equipment") movable.set(own.uid, g);
    }
    return g;
  };
  for (const e of doc.entities) build(e);

  // Each file is fetched and read once; what cannot be stays a box of its size.
  let dropped = false;
  if (models && awaited.length) {
    const files = new Map<string, typeof awaited>();
    for (const a of awaited) files.set(a.part.asset!, [...(files.get(a.part.asset!) ?? []), a]);
    for (const [asset, uses] of files) {
      void Promise.all([import("./models"), models.fetch(asset)]).then(async ([m, data]) => {
        const read: ModelMesh[] = await m.readModel(data);
        if (dropped) {
          read.forEach((x) => { x.geometry.dispose(); x.material.dispose(); });
          return;
        }
        for (const { part, box, group } of uses) {
          const { root, meshes } = m.placed(read, part);
          for (const mesh of meshes) mesh.userData = { ...box.userData };
          pickable.splice(pickable.indexOf(box), pickable.includes(box) ? 1 : 0, ...(box.userData.uid ? meshes : []));
          group.remove(box);
          group.add(root);
        }
        models.arrived();
      }).catch(() => undefined);
    }
  }
  return { groups, objects, byUid, movable, pickable, entityOf, ...batchParts(Object.values(groups)),
           drop: () => { dropped = true; } };
}

/** The relations overlay as the page draws it: record uids, colour, and the point each ends on. */
export function relationsOf(doc: SceneDocument): { items: { from: string; to: string; type: string; colour: string }[];
                                                   anchors: Map<string, Vec3> } {
  const rel = doc.overlays.relations;
  const anchors = new Map<string, Vec3>();
  for (const [id, p] of Object.entries(rel?.anchors ?? {})) {
    const uid = uidOf(id);
    if (uid) anchors.set(uid, p);
  }
  const items = (rel?.items ?? []).flatMap((r) => {
    const from = uidOf(r.from), to = uidOf(r.to);
    return from && to ? [{ from, to, type: r.type, colour: r.colour }] : [];
  });
  return { items, anchors };
}
