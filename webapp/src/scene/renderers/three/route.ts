import * as THREE from "three";

/** A way drawn on a floor: a band along it, seen through what stands on it, with a ball where it ends. */
export function drawRoute(points: [number, number][], floorY: number, colour = "#2563eb"): THREE.Group {
  const group = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.8, depthTest: false, side: THREE.DoubleSide });
  const flat = (geo: THREE.BufferGeometry, x: number, z: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, floorY + 0.04, z);
    m.renderOrder = 5;
    group.add(m);
    return m;
  };
  points.forEach(([x, z], k) => {
    flat(new THREE.CircleGeometry(k === 0 || k === points.length - 1 ? 0.3 : 0.12, 20), x, z);
    const n = points[k + 1];
    if (!n) return;
    const long = Math.hypot(n[0] - x, n[1] - z);
    flat(new THREE.PlaneGeometry(long, 0.24), (x + n[0]) / 2, (z + n[1]) / 2).rotation.z = Math.atan2(-(n[1] - z), n[0] - x);
  });
  return group;
}

/** Where one is after so many metres of a way, and a point ahead to look at; `done` at its end. */
export function along(points: [number, number][], m: number): { at: [number, number]; done: boolean } {
  let left = m;
  for (let k = 0; k + 1 < points.length; k++) {
    const [a, b] = [points[k], points[k + 1]], long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left <= long && long > 0) return { at: [a[0] + ((b[0] - a[0]) * left) / long, a[1] + ((b[1] - a[1]) * left) / long], done: false };
    left -= long;
  }
  return { at: points[points.length - 1], done: true };
}

/** The way from where one stands at a stop to where one stands at the next: along the route between what they are about,
 * leaving out its ends, which are those things themselves. */
export function tourWay(from: [number, number], route: [number, number][], to: [number, number]): [number, number][] {
  return [from, ...route.slice(1, -1), to];
}
