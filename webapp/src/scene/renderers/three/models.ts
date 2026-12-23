/**
 * Uploaded models (GLB) in a three.js scene (docs/3d-architecture.md §4, `gltf` parts). A file is read once, however
 * many records it draws, and joined into one mesh per material, so that a model of a thousand screws costs a few
 * draw calls. Its materials become the scene's own kind, lit as everything else and tinted by the same marks.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { ScenePart } from "../../types";

export interface ModelMesh { geometry: THREE.BufferGeometry; material: THREE.Material }
/** The file of a model, by its `sha256:…`. */
export type FetchModel = (asset: string) => Promise<ArrayBuffer>;

/** The meshes of a file, in its own frame. */
export async function readModel(data: ArrayBuffer): Promise<ModelMesh[]> {
  const { scene } = await new GLTFLoader().parseAsync(data, "");
  return joined(scene);
}

export function joined(scene: THREE.Object3D): ModelMesh[] {
  scene.updateMatrixWorld(true);
  const by = new Map<THREE.Material, THREE.BufferGeometry[]>();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material)) return;
    const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    const geo = new THREE.BufferGeometry();
    // Plain numbers, whatever the file packs them in, and only what is drawn: so that any two can be joined.
    const plain = (name: string, size: number) => {
      const a = src.getAttribute(name);
      if (!a) return;
      const out = new Float32Array(a.count * size);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++) out[i * size + k] = a.getComponent(i, k);
      geo.setAttribute(name, new THREE.BufferAttribute(out, size));
    };
    plain("position", 3);
    plain("normal", 3);
    if (!geo.getAttribute("normal")) geo.computeVertexNormals();
    if ((m.material as THREE.MeshStandardMaterial).map) {
      plain("uv", 2);
      if (!geo.getAttribute("uv")) geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(geo.getAttribute("position").count * 2), 2));
    }
    geo.applyMatrix4(m.matrixWorld);
    if (m.matrixWorld.determinant() < 0) {          // mirrored: its faces would be seen from inside
      for (const a of Object.values(geo.attributes) as THREE.BufferAttribute[]) {
        for (let i = 0; i < a.count; i += 3) for (let k = 0; k < a.itemSize; k++) {
          const x = a.getComponent(i + 1, k);
          a.setComponent(i + 1, k, a.getComponent(i + 2, k));
          a.setComponent(i + 2, k, x);
        }
      }
    }
    by.set(m.material, [...(by.get(m.material) ?? []), geo]);
    src.dispose();
    m.geometry.dispose();
  });
  return [...by].map(([mat, list]) => {
    const geometry = list.length > 1 ? mergeGeometries(list) : list[0];
    if (list.length > 1) list.forEach((g) => g.dispose());
    return { geometry, material: lambert(mat as THREE.MeshStandardMaterial) };
  });
}

function lambert(m: THREE.MeshStandardMaterial): THREE.MeshLambertMaterial {
  const out = new THREE.MeshLambertMaterial({
    color: m.color ?? new THREE.Color("#94a3b8"), map: m.map ?? null, transparent: m.transparent, opacity: m.opacity,
    alphaTest: m.alphaTest, side: m.side, depthWrite: !m.transparent || m.opacity >= 0.3,
  });
  if (m.emissive) { out.emissive.copy(m.emissive); out.emissiveIntensity = m.emissiveIntensity ?? 1; }
  m.dispose();
  return out;
}

/** The model as its part says: turned about its middle, stretched to the part's size, at its place. */
export function placed(meshes: ModelMesh[], p: ScenePart): { root: THREE.Group; meshes: THREE.Mesh[] } {
  const { min, max } = p.bounds!, size = p.size!, yaw = p.yaw ?? 0;
  const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
  const own = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const across = [own[0] * c + own[2] * s, own[1], own[0] * s + own[2] * c];
  const root = new THREE.Group(), turn = new THREE.Group(), middle = new THREE.Group();
  root.position.set(...(p.at ?? [0, 0, 0]));
  root.scale.set(...(across.map((a, k) => (a > 1e-9 && size[k] > 0 ? size[k] / a : 1)) as [number, number, number]));
  turn.rotation.y = yaw;
  middle.position.set(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -(min[2] + max[2]) / 2);
  root.add(turn.add(middle));
  const made = meshes.map((m) => new THREE.Mesh(m.geometry, m.material));
  if (made.length) middle.add(...made);
  return { root, meshes: made };
}
