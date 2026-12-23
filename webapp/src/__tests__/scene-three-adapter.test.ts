/**
 * The three.js adapter draws what the 3D page drew before it (docs/3d-architecture.md roadmap P2).
 *
 * For each fixture, the server's compiled scene (docs/scene/fixtures/*.scene.json) is built by the adapter into a
 * three.js scene. What three.js then holds is read back in world space: each mesh's centre, size, turn, colour and
 * opacity, the room extrusions, the routes and the beam pipe. It must equal what the page drew from the same records
 * (*.legacy.json, written by scene-legacy-parity.test.ts from the page's own code) to a millimetre. The backend's
 * test_scene_compiler.py holds the compiler to the same files, so the server, the adapter and the old drawing
 * cannot drift apart.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PROXY } from "../scene/renderers/three/batches";
import { engineOf } from "../pages/map/Plan3DPage";
import { buildScene, relationsOf, type BuiltScene } from "../scene/renderers/three/adapter";
import type { SceneDocument, Vec3 } from "../scene/types";

const DIR = join(__dirname, "../../../docs/scene/fixtures");
const LAYERS = ["places", "racks", "beamline", "fixed", "devices", "zones", "paths"];
const MM = 0.001;
type V3 = [number, number, number];

interface Legacy {
  bodies: { owner: string | null; part: string; prim: string; centre: V3; size: V3; yaw: number; colour: string; opacity: number }[];
  extrusions: { owner: string | null; kind: string; points: [number, number][]; base_y: number; height: number }[];
  polylines: { owner: string; points: V3[] }[];
  tubes: { from: V3; to: V3; radius: number }[];
  anchors: Record<string, V3>;
}

/** What the three.js scene holds, in the shape of a *.legacy.json. */
function drawn(root: THREE.Object3D, built: BuiltScene): Legacy {
  const instanceParts = new Map(built.batches.map((b) => [b.mesh, b.parts]));
  root.updateMatrixWorld(true);
  const out: Legacy = { bodies: [], extrusions: [], polylines: [], tubes: [], anchors: {} };
  const kinds: Record<string, string> = { walls: "room", area: "zone", slab: "room_slab" };
  const seen: THREE.Object3D[] = [];      // what a camera draws: the meshes on its layer, and each batch's instances
  root.traverse((o) => {
    const batch = o as THREE.InstancedMesh;
    if (batch.isInstancedMesh) {
      const parts = instanceParts.get(batch)!;
      for (let k = 0; k < batch.count; k++) {
        const m = new THREE.Mesh(batch.geometry, batch.material);
        batch.getMatrixAt(k, m.matrixWorld);
        m.matrixWorld.premultiply(batch.matrixWorld);
        if (Math.abs(m.matrixWorld.determinant()) < 1e-12) continue;
        m.userData = parts[k].userData;
        seen.push(m);
      }
    } else if (o.layers.isEnabled(0)) seen.push(o);
  });
  seen.forEach((o) => {
    const d = o.userData as { part?: string; prim?: string; owner?: string | null; edges?: boolean };
    if (!d.prim || d.edges) return;
    const mesh = o as THREE.Mesh;
    const mat = (mesh.material as THREE.MeshBasicMaterial);
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
    o.matrixWorld.decompose(pos, quat, scale);
    const owner = d.owner ?? null;
    if (d.prim === "box" || d.prim === "cylinder" || d.prim === "plane") {
      // Its extent as drawn (a cylinder lying along the beam, a plane facing +z), not the numbers it was made with.
      mesh.geometry.computeBoundingBox();
      const size = mesh.geometry.boundingBox!.getSize(new THREE.Vector3()).toArray() as V3;
      out.bodies.push({ owner, part: d.part!, prim: d.prim, centre: pos.toArray() as V3, size,
                        yaw: new THREE.Euler().setFromQuaternion(quat, "YXZ").y, colour: `#${mat.color.getHexString()}`,
                        opacity: mat.opacity });
    } else if (d.prim === "extrusion") {
      const g = mesh.geometry as THREE.ExtrudeGeometry;
      const shape = g.parameters.shapes as THREE.Shape;
      // The footprint, from the shape's points (x, -z) carried to world space by the mesh's turn and its group.
      const pts = shape.getPoints().map((p) => {
        const w = new THREE.Vector3(p.x, p.y, 0).applyMatrix4(o.matrixWorld);
        return [w.x, w.z] as [number, number];
      });
      out.extrusions.push({ owner, kind: kinds[d.part!], points: pts, base_y: pos.y,
                            height: g.parameters.options.depth ?? 0 });
    } else if (d.prim === "polyline") {
      const a = (mesh.geometry.getAttribute("position") as THREE.BufferAttribute);
      const pts: V3[] = [];
      for (let k = 0; k < a.count; k++) pts.push(new THREE.Vector3().fromBufferAttribute(a, k).applyMatrix4(o.matrixWorld).toArray() as V3);
      out.polylines.push({ owner: owner!, points: pts });
    } else if (d.prim === "tube") {
      const g = mesh.geometry as THREE.CylinderGeometry;
      const half = new THREE.Vector3(0, g.parameters.height / 2, 0).applyQuaternion(quat);
      out.tubes.push({ from: pos.clone().sub(half).toArray() as V3, to: pos.clone().add(half).toArray() as V3,
                       radius: g.parameters.radiusTop });
    }
  });
  return out;
}

const close = (a: number[], b: number[], tol = MM) => a.length === b.length && a.every((x, k) => Math.abs(x - b[k]) <= tol);
const angle = (a: number, b: number) => { const d = (((a - b) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); return Math.min(d, 2 * Math.PI - d); };
const key = (b: Legacy["bodies"][number]) => `${b.owner ?? ""}|${b.part}|${b.centre.map((c) => c.toFixed(2)).join(",")}`;
const byKey = <T,>(xs: T[], k: (x: T) => string) => [...xs].sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0));

const fixtures = readdirSync(DIR).filter((f) => f.endsWith(".scene.json")).sort();
const load = (f: string) => JSON.parse(readFileSync(join(DIR, f), "utf8")) as SceneDocument;

describe("the three.js adapter draws what the page drew", () => {
  it("has fixtures", () => expect(fixtures.length).toBeGreaterThanOrEqual(4));
  for (const f of fixtures) {
    it(f, () => {
      const root = new THREE.Group();
      const got = drawn(root, buildScene(load(f), root, LAYERS));
      const want = JSON.parse(readFileSync(join(DIR, f.replace(".scene.json", ".legacy.json")), "utf8")) as Legacy;

      expect(got.bodies.length).toBe(want.bodies.length);
      const gb = byKey(got.bodies, key), wb = byKey(want.bodies, key);
      gb.forEach((g, k) => {
        const w = wb[k], where = `${w.owner} ${w.part}`;
        expect([g.owner, g.part, g.prim, g.colour], where).toEqual([w.owner, w.part, w.prim, w.colour]);
        expect(close(g.centre, w.centre) && close(g.size, w.size), `${where} ${JSON.stringify(g)} ${JSON.stringify(w)}`).toBe(true);
        expect(angle(g.yaw, w.yaw), where).toBeLessThan(1e-3);
        expect(g.opacity, where).toBeCloseTo(w.opacity, 9);
      });

      expect(got.extrusions.length).toBe(want.extrusions.length);
      const ek = (x: Legacy["extrusions"][number]) => `${x.owner ?? ""}|${x.kind}`;
      const ge = byKey(got.extrusions, ek), we = byKey(want.extrusions, ek);
      ge.forEach((g, k) => {
        const w = we[k];
        expect([g.owner, g.kind]).toEqual([w.owner, w.kind]);
        // three.js closes a shape itself: a footprint given closed (last point = first) is drawn the same.
        const wp = w.points.length > 1 && close(w.points[0], w.points[w.points.length - 1]) ? w.points.slice(0, -1) : w.points;
        const gp = g.points.length > 1 && close(g.points[0], g.points[g.points.length - 1]) ? g.points.slice(0, -1) : g.points;
        expect(gp.length).toBe(wp.length);
        gp.forEach((p, n) => expect(close(p, wp[n]), `${w.kind} ${n}`).toBe(true));
        expect(Math.abs(g.base_y - w.base_y)).toBeLessThanOrEqual(MM);
        expect(Math.abs(g.height - w.height)).toBeLessThanOrEqual(MM);
      });

      expect(got.polylines.map((p) => p.owner)).toEqual(want.polylines.map((p) => p.owner));
      got.polylines.forEach((g, k) => g.points.forEach((p, n) => expect(close(p, want.polylines[k].points[n])).toBe(true)));

      expect(got.tubes.length).toBe(want.tubes.length);
      const tk = (t: Legacy["tubes"][number]) => t.from.map((c) => c.toFixed(2)).join(",");
      const gt = byKey(got.tubes, tk), wt = byKey(want.tubes, tk);
      gt.forEach((g, k) => expect(close(g.from, wt[k].from) && close(g.to, wt[k].to) && g.radius === wt[k].radius).toBe(true));

      // The relations are drawn between the same points.
      const { anchors } = relationsOf(load(f));
      expect([...anchors.keys()].sort()).toEqual(Object.keys(want.anchors).sort());
      for (const [uid, p] of anchors) expect(close(p, want.anchors[uid]), uid).toBe(true);
    });
  }
});

describe("picking and selection", () => {
  it("a desk's screen picks the monitor it stands for, named; its other parts pick the workstation", () => {
    const doc = load("annex-desks.scene.json");
    const built = buildScene(doc, new THREE.Group(), LAYERS);
    const ws = doc.entities.find((e) => e.kind === "workstation")!;
    const screens = built.pickable.filter((o) => o.userData.part === "screen");
    expect(screens.length).toBeGreaterThan(0);
    for (const s of screens) {
      expect(s.userData.uid).not.toBe(ws.record!.uid);
      expect(s.userData.name).toBeTruthy();                 // from the scene's records
      expect(built.byUid.has(s.userData.uid)).toBe(true);
    }
    const top = built.pickable.find((o) => o.userData.part === "top" && o.parent === built.objects.get(ws.id))!;
    expect(top.userData.uid).toBe(ws.record!.uid);
    expect(built.byUid.get(ws.record!.uid)).toBe(built.objects.get(ws.id));
  });

  it("units stand in their rack's group and say which rack; rooms are areas; slabs and the pipe are not picked", () => {
    const rr = load("rack-room.scene.json");
    const built = buildScene(rr, new THREE.Group(), LAYERS);
    const unit = rr.entities.find((e) => e.kind === "rack_unit")!;
    const rack = rr.entities.find((e) => e.id === unit.parent)!;
    expect(built.objects.get(unit.id)!.parent).toBe(built.objects.get(rack.id));
    expect(built.byUid.get(rack.record!.uid)!.userData.rack).toBe(true);
    expect(built.byUid.get(unit.record!.uid)!.userData.inRack).toBe(rack.record!.uid);
    const room = rr.entities.find((e) => e.kind === "room")!;
    expect(built.byUid.get(room.record!.uid)!.userData.area).toBe(true);
    expect(built.movable.has(unit.record!.uid)).toBe(false);   // a unit moves with its rack
    expect(built.movable.has(rack.record!.uid)).toBe(true);
    const bl = load("beamline.scene.json");
    const b2 = buildScene(bl, new THREE.Group(), LAYERS);
    expect(b2.pickable.some((o) => o.parent?.name.startsWith("pipe:"))).toBe(false);
  });

  it("each layer is a group, and what has no layer of its own goes to devices", () => {
    const rr = load("rack-room.scene.json");
    const root = new THREE.Group();
    const built = buildScene(rr, root, LAYERS);
    expect(Object.keys(built.groups).sort()).toEqual([...LAYERS].sort());
    const rack = rr.entities.find((e) => e.kind === "rack")!;
    expect(built.objects.get(rack.id)!.parent).toBe(built.groups.racks);
    const odd = { ...rr, entities: rr.entities.map((e) => (e.kind === "equipment" ? { ...e, layer: "nowhere" } : e)) };
    const b2 = buildScene(odd, new THREE.Group(), LAYERS);
    const eq = rr.entities.find((e) => e.kind === "equipment")!;
    expect(b2.objects.get(eq.id)!.parent).toBe(b2.groups.devices);
  });

  it("identical parts share one buffer and one material", () => {
    const rr = load("rack-room.scene.json");
    const built = buildScene(rr, new THREE.Group(), LAYERS);
    const meshes = built.pickable.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh && o.userData.part === "unit");
    const geos = new Set(meshes.map((m) => m.geometry)), mats = new Set(meshes.map((m) => m.material));
    expect(geos.size).toBeLessThan(meshes.length);
    expect(mats.size).toBeLessThan(meshes.length);
  });

  it("a primitive it does not know is drawn as the geometry's bounds", () => {
    const rr = load("rack-room.scene.json");
    const eq = rr.entities.find((e) => e.kind === "equipment")!;
    const gid = eq.geometry.schematic;
    const doc: SceneDocument = { ...rr, geometries: { ...rr.geometries, [gid]: { ...rr.geometries[gid],
      parts: [{ prim: "hologram", part: "x" }], bounds: { min: [-0.5, 0, -0.5], max: [0.5, 2, 0.5] } } } };
    const built = buildScene(doc, new THREE.Group(), LAYERS);
    const g = built.objects.get(eq.id)!;
    const box = g.children[0] as THREE.Mesh<THREE.BoxGeometry>;
    expect(box.geometry.parameters.height).toBe(2);
    expect(box.userData.uid).toBe(eq.record!.uid);
  });
});

describe("repeated parts are drawn in one call", () => {
  /** A hall of `n` copies of a fixture's first rack unit, each standing on the plan. */
  const hall = (n: number): SceneDocument => {
    const rr = load("rack-room.scene.json");
    const unit = rr.entities.find((e) => e.kind === "rack_unit")!;
    return { ...rr, entities: Array.from({ length: n }, (_, k) => ({ ...unit, id: `asset:u${k}`, parent: rr.scene.id,
      record: { ...unit.record!, uid: `u${k}` }, pose: { ...unit.pose, t: [k, 0, 0] as V3 } })) };
  };
  const where = (b: BuiltScene, k: number) => {
    const m = new THREE.Matrix4();
    b.batches[0].mesh.getMatrixAt(k, m);
    return { x: new THREE.Vector3().setFromMatrixPosition(m).x, size: m.determinant() };
  };

  it("one batch for all, each still picked as itself", () => {
    const root = new THREE.Group();
    const b = buildScene(hall(500), root, LAYERS);
    root.updateMatrixWorld(true);
    expect(b.batches.length).toBe(1);
    expect(b.batches[0].mesh.count).toBe(500);
    let calls = 0;
    root.traverse((o) => { if ((o as THREE.Mesh).isMesh && o.layers.isEnabled(0)) calls++; });
    expect(calls).toBe(1);
    const ray = new THREE.Raycaster(new THREE.Vector3(37, 10, 0), new THREE.Vector3(0, -1, 0));
    ray.layers.enable(PROXY);
    expect(ray.intersectObjects(b.pickable, false)[0].object.userData.uid).toBe("u37");
  });

  it("a tinted part is drawn by itself until it has its own material back; a moved one is drawn where it went", () => {
    const b = buildScene(hall(6), new THREE.Group(), LAYERS);
    const mesh = b.byUid.get("u2")!.children[0] as THREE.Mesh;
    const own = mesh.material;
    mesh.material = (own as THREE.Material).clone();
    b.sync();
    expect(mesh.layers.isEnabled(0)).toBe(true);
    expect(where(b, 2).size).toBe(0);
    expect(where(b, 3).size).toBeCloseTo(1);
    mesh.material = own;
    b.movable.get("u2")!.position.x = 90;
    b.sync();
    expect(mesh.layers.isEnabled(0)).toBe(false);
    expect(where(b, 2).size).toBeCloseTo(1);
    expect(where(b, 2).x).toBeCloseTo(90);
  });

  it("few, or see-through, parts are left as they are", () => {
    expect(buildScene(hall(3), new THREE.Group(), LAYERS).batches.length).toBe(0);
    const doc = hall(8);
    const gid = doc.entities[0].geometry.schematic, g = doc.geometries[gid];
    const glass = { ...doc, geometries: { ...doc.geometries, [gid]: { ...g, parts: g.parts.map((p) => ({ ...p, opacity: 0.5 })) } } };
    expect(buildScene(glass, new THREE.Group(), LAYERS).batches.length).toBe(0);
  });
});

describe("which drawing the page uses", () => {
  it("the server's scene, unless the previous one was asked for", () => {
    localStorage.clear();
    expect(engineOf(null)).toBe("scene3d");
    localStorage.setItem("argus.plan3d.previous", "1");
    expect(engineOf(null)).toBe("legacy");
    expect(engineOf("scene3d")).toBe("scene3d");
    localStorage.clear();
    expect(engineOf("legacy")).toBe("legacy");
  });
});

describe("a building's walls", () => {
  it("are drawn as one mesh per colour, and cannot be picked", () => {
    const box = (k: number) => ({ prim: "box", part: "wall", size: [1, 3, 0.3] as Vec3, at: [k, 1.5, 0] as Vec3, yaw: 0,
                                  colour: k % 2 ? "#cbd5e1" : "#94a3b8" });
    const doc = {
      contract: "argus.scene/1.0", entities: [{ id: "wall:p", kind: "wall", parent: "plan:p", record: null, layer: "walls",
        pose: { t: [0, 4, 0], yaw: 0, provenance: { source: "drawing" }, uncertainty: { h_m: 0, v_m: 0, yaw_rad: 0 } },
        geometry: { schematic: "g" }, flags: { selectable: false } }],
      geometries: { g: { representation: "schematic", parts: Array.from({ length: 20 }, (_, k) => box(k)) } },
      overlays: {}, layers: [], actions: {}, styles: {}, views: {},
    } as unknown as SceneDocument;
    const built = buildScene(doc, new THREE.Scene(), ["devices", "walls"]);
    const g = built.groups.walls.children[0];
    expect(g.children).toHaveLength(2);
    expect(built.pickable).toHaveLength(0);
    const at = new THREE.Box3().setFromObject(g);
    expect([at.min.y, at.max.y, at.max.x]).toEqual([4, 7, 19.5]);
  });
});
