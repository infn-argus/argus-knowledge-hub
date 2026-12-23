import * as THREE from "three";
import { afterEach, describe, expect, it } from "vitest";
import { EYE_M, walkerOf, type Walker } from "../scene/renderers/three/walk";

let w: Walker | null = null;
afterEach(() => { w?.dispose(); w = null; });
const start = (mode: "walk" | "fly") => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, EYE_M, 0);                 // looking along -z
  const el = document.createElement("div");
  document.body.append(el);
  w = walkerOf(camera, el, 0, mode);
  return { camera, w, el };
};
const key = (type: string, code: string, target: EventTarget = window) => target.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));

describe("going through a scene", () => {
  it("walks ahead at the height of the eyes, however it looks up", () => {
    const { camera, w } = start("walk");
    w.look(new THREE.Vector3(0, 9, -5));
    key("keydown", "KeyW");
    w.step(0.1);
    key("keyup", "KeyW");
    w.step(0.1);
    expect(camera.position.z).toBeCloseTo(-0.18);
    expect(camera.position.y).toBeCloseTo(EYE_M);
  });

  it("comes down to the floor when it starts from above", () => {
    const { camera, w } = start("walk");
    camera.position.y = 20;
    for (let k = 0; k < 60; k++) w.step(0.05);
    expect(camera.position.y).toBeCloseTo(EYE_M, 1);
  });

  it("flies the way it looks, not through the floor", () => {
    const { camera, w } = start("fly");
    w.look(new THREE.Vector3(0, -50, -1));
    w.hold([0, 0, 1]);
    for (let k = 0; k < 30; k++) w.step(0.1);
    expect(camera.position.y).toBeCloseTo(0.2);
  });

  it("turns when dragged, and leaves the keys to a field being typed in", () => {
    const { camera, w, el } = start("walk");
    el.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0 }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 100, clientY: 0 }));
    window.dispatchEvent(new MouseEvent("pointerup"));
    expect(w.ahead().x).toBeLessThan(-0.5);
    const input = document.body.appendChild(document.createElement("input"));
    key("keydown", "KeyW", input);
    w.step(0.1);
    expect(camera.position.z).toBeCloseTo(0);
  });
});
