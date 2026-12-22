/**
 * Many identical parts drawn in one call each (docs/3d-architecture.md §11.1).
 *
 * The scene keeps a mesh per part: what is picked, measured, moved and highlighted. Where several opaque ones share a
 * buffer and a material, an InstancedMesh draws them and the meshes step aside to `PROXY`, a layer the camera does
 * not see and a raycaster must be told to (`ray.layers.enable(PROXY)`). A mesh whose material was changed (the
 * selection's tint) is drawn by itself until it has its own back. Transparent parts are left alone: they are drawn
 * in the order of their distance, which one call for all would lose.
 */
import * as THREE from "three";

export const PROXY = 1;

export interface Batch { mesh: THREE.InstancedMesh; parts: THREE.Mesh[]; material: THREE.Material }

/** Batches the meshes under each group that are repeated at least `min` times. Call `sync` after moving a part or
 *  changing its material. */
export function batchParts(groups: Iterable<THREE.Group>, min = 4): { batches: Batch[]; sync: () => void } {
  const batches: Batch[] = [];
  for (const group of groups) {
    const same = new Map<string, THREE.Mesh[]>();
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || Array.isArray(m.material) || m.material.transparent) return;
      const key = `${m.geometry.uuid}|${m.material.uuid}`;
      const list = same.get(key);
      if (list) list.push(m); else same.set(key, [m]);
    });
    for (const parts of same.values()) {
      if (parts.length < min) continue;
      const material = parts[0].material as THREE.Material;
      // Its own copy of the material: one used both ways would have its shader chosen again at every draw.
      const mesh = new THREE.InstancedMesh(parts[0].geometry, material.clone(), parts.length);
      mesh.name = "batch";
      group.add(mesh);
      batches.push({ mesh, parts, material });
    }
  }
  const at = new THREE.Matrix4(), inverse = new THREE.Matrix4(), none = new THREE.Matrix4().makeScale(0, 0, 0);
  const sync = () => {
    for (const { mesh, parts, material } of batches) {
      mesh.updateWorldMatrix(true, false);
      inverse.copy(mesh.matrixWorld).invert();
      parts.forEach((p, k) => {
        p.updateWorldMatrix(true, false);
        at.multiplyMatrices(inverse, p.matrixWorld);
        const own = p.material !== material;
        p.layers.set(own ? 0 : PROXY);
        if (own) at.multiply(none);      // nothing to draw here, at the place it stands
        mesh.setMatrixAt(k, at);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  };
  sync();
  return { batches, sync };
}
