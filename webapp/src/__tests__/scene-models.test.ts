import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { joined, placed } from "../scene/renderers/three/models";
import { marksOf } from "../scene/renderers/three/marks";

const box = (m: THREE.Material, at: [number, number, number] = [0, 0, 0]) => {
  const o = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m);
  o.position.set(...at);
  return o;
};

describe("uploaded models", () => {
  it("are joined into a mesh per material, lit as the rest of the scene", () => {
    const steel = new THREE.MeshStandardMaterial({ color: "#888888" }), red = new THREE.MeshStandardMaterial({ color: "#ff0000" });
    const root = new THREE.Group();
    const mirrored = box(steel, [2, 0, 0]);
    mirrored.scale.x = -1;
    root.add(box(steel), mirrored, box(red, [0, 3, 0]));
    const got = joined(root);
    expect(got).toHaveLength(2);
    expect(got.every((x) => x.material instanceof THREE.MeshLambertMaterial)).toBe(true);
    // Every face looks outwards, a mirrored one too: its corners turn about its own normal.
    const { position, normal } = got[0].geometry.attributes, v = (a: THREE.BufferAttribute, i: number) => new THREE.Vector3().fromBufferAttribute(a, i);
    for (let i = 0; i < position.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => v(position as THREE.BufferAttribute, i + k));
      expect(b.sub(a).cross(c.sub(a)).dot(v(normal as THREE.BufferAttribute, i))).toBeGreaterThan(0);
    }
  });

  it("stand turned, at the size and the place the scene says", () => {
    const g = new THREE.BoxGeometry(100, 200, 300).translate(50, 100, 150);
    const { root } = placed([{ geometry: g, material: new THREE.MeshLambertMaterial() }],
      { prim: "gltf", bounds: { min: [0, 0, 0], max: [100, 200, 300] }, size: [0.3, 0.4, 0.1], at: [5, 0.2, 7], yaw: Math.PI * 1.5 });
    const b = new THREE.Box3().setFromObject(root), near = (a: THREE.Vector3, x: number[]) => a.toArray().forEach((n, k) => expect(n).toBeCloseTo(x[k], 5));
    near(b.min, [4.85, 0, 6.95]);
    near(b.max, [5.15, 0.4, 7.05]);
  });
});

describe("restricted areas over one another", () => {
  it("the strictest is drawn first and stronger, and all is as before without the mark", () => {
    const scene = new THREE.Scene(), mat = new THREE.MeshLambertMaterial({ transparent: true });
    const area = (uid: string) => { const g = new THREE.Group(); g.userData = { uid, area: true }; const m = box(mat); m.userData.part = "floor"; g.add(m); scene.add(g); return [uid, g] as const; };
    const by = new Map<string, THREE.Object3D>([area("site"), area("bunker")]);
    const marks = marksOf(scene, by, { restricted_area: { colour: "#b91c1c" } }, () => undefined);
    marks.set({ restricted_area: ["site", "bunker"] }, new Map([["site", 1], ["bunker", 3]]));
    const [site, bunker] = ["site", "bunker"].map((x) => by.get(x)!.children[0] as THREE.Mesh);
    const m = (x: THREE.Mesh) => x.material as THREE.MeshLambertMaterial;
    expect(bunker.renderOrder).toBeLessThan(site.renderOrder);
    expect(m(bunker).opacity).toBeGreaterThan(m(site).opacity);
    expect([m(site).stencilWrite, m(site).stencilRef, m(bunker).stencilRef]).toEqual([true, 1, 3]);
    marks.set({});
    expect([site.material, site.renderOrder]).toEqual([mat, 0]);
  });
});
