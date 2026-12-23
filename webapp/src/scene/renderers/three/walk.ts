/**
 * Going through a scene on foot or in flight (docs/3d-architecture.md §16): drag to look, the arrows or W A S D to go,
 * Shift to go faster; in flight also Q and E, down and up. On foot the eyes stay at a person's height above the floor.
 * One camera with the orbiting view: leaving it, that turns about what was being looked at.
 */
import * as THREE from "three";

export const EYE_M = 1.65;
const SPEED = { walk: 1.8, fly: 4 };         // metres a second
const KEYS: Record<string, [number, number, number]> = {
  KeyW: [0, 0, 1], ArrowUp: [0, 0, 1], KeyS: [0, 0, -1], ArrowDown: [0, 0, -1], KeyA: [-1, 0, 0], ArrowLeft: [-1, 0, 0],
  KeyD: [1, 0, 0], ArrowRight: [1, 0, 0], KeyE: [0, 1, 0], KeyQ: [0, -1, 0],
};

export interface Walker {
  /** Moves the camera for this long; `held`: the direction of an on-screen button, right, up and ahead. */
  step: (seconds: number) => void;
  hold: (way: [number, number, number] | null) => void;
  /** Looks at a point from where the camera is. */
  look: (at: THREE.Vector3) => void;
  /** The point a few metres ahead. */
  ahead: () => THREE.Vector3;
  mode: "walk" | "fly";
  dispose: () => void;
}

export function walkerOf(camera: THREE.PerspectiveCamera, el: HTMLElement, floorY: number, mode: "walk" | "fly"): Walker {
  const down = new Set<string>(), euler = new THREE.Euler(0, 0, 0, "YXZ");
  let fast = false, held: [number, number, number] | null = null, from: [number, number] | null = null;
  euler.setFromQuaternion(camera.quaternion);
  euler.z = 0;
  const typing = (e: Event) => e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
  const onKey = (e: KeyboardEvent) => {
    fast = e.shiftKey;
    if (!KEYS[e.code]) return;
    if (e.type === "keyup") down.delete(e.code);
    else if (!typing(e) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      down.add(e.code);
      e.preventDefault();                    // the arrows would scroll the page
    }
  };
  const release = () => { down.clear(); from = null; held = null; };
  const onDown = (e: PointerEvent) => { from = [e.clientX, e.clientY]; };
  const onMove = (e: PointerEvent) => {
    if (!from) return;
    const k = 0.0045;
    euler.y += (e.clientX - from[0]) * k;    // the scene is pulled along, as when orbiting
    euler.x = THREE.MathUtils.clamp(euler.x + (e.clientY - from[1]) * k, -1.4, 1.4);
    from = [e.clientX, e.clientY];
    camera.quaternion.setFromEuler(euler);
  };
  const onUp = () => { from = null; };
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKey);
  window.addEventListener("blur", release);
  el.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  return {
    mode,
    step: (seconds) => {
      const go = new THREE.Vector3(...(held ?? [0, 0, 0]));
      for (const k of down) go.add(new THREE.Vector3(...KEYS[k]));
      if (mode === "walk") go.y = 0;
      if (go.lengthSq() > 0) {
        go.normalize().multiplyScalar(SPEED[mode] * (fast ? 3 : 1) * Math.min(seconds, 0.1));
        const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        if (mode === "walk") ahead.set(-Math.sin(euler.y), 0, -Math.cos(euler.y));
        const right = new THREE.Vector3(Math.cos(euler.y), 0, -Math.sin(euler.y));
        camera.position.addScaledVector(right, go.x).addScaledVector(ahead, go.z);
        camera.position.y += go.y;
      }
      if (mode === "walk") camera.position.y += (floorY + EYE_M - camera.position.y) * Math.min(1, seconds * 6);
      else camera.position.y = Math.max(floorY + 0.2, camera.position.y);
    },
    hold: (way) => { held = way; },
    look: (at) => {
      camera.lookAt(at);
      euler.setFromQuaternion(camera.quaternion);
      euler.z = 0;
    },
    ahead: () => new THREE.Vector3(0, 0, -4).applyQuaternion(camera.quaternion).add(camera.position),
    dispose: () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", release);
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    },
  };
}
