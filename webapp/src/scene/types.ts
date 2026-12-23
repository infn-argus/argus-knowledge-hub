/**
 * The scene contract, `argus.scene/1.0` (docs/3d-architecture.md §5; normative schema
 * docs/scene/argus.scene-1.schema.json) — the part of it the web renders. Served by `GET /v1/plans/{uid}/scene3d`.
 * Fields this client does not use are left out; unknown fields are ignored (§5.7).
 */
export type Vec3 = [number, number, number];

export interface SceneRecord { uid: string; key: string | null; name: string | null; type: string | null }

export interface ScenePart {
  prim: "box" | "cylinder" | "plane" | "extrusion" | "tube" | "polyline" | "label" | "gltf" | string;
  part?: string;
  /** box: w, h, d; cylinder: diameter, diameter, length along local z; plane: w, h, 0 (facing local +z). */
  size?: Vec3;
  at?: Vec3;
  yaw?: number;
  /** tube */
  from?: Vec3;
  to?: Vec3;
  radius?: number;
  /** extrusion: [x, z] footprint; polyline: [x, y, z]. */
  points?: number[][];
  base?: number;
  height?: number;
  colour?: string;
  opacity?: number;
  edges?: boolean;
  /** gltf: the model's file (`sha256:…`) and the box it has there; `size` is as it stands, once turned by `yaw`. */
  asset?: string;
  bounds?: { min: Vec3; max: Vec3 };
  /** A part that is a record of its own (a monitor on a desk): picking it selects that record. */
  record?: string;
}

export interface SceneGeometry {
  ref?: string;
  representation: string;
  parts: ScenePart[];
  bounds?: { min: Vec3; max: Vec3 } | null;
}

export interface ScenePose {
  t: Vec3;
  yaw?: number;
  q?: [number, number, number, number];
  provenance: { source: string; record?: string | null; snapped_to_beam?: boolean; against_wall?: boolean };
  uncertainty: { h_m: number; v_m: number; yaw_rad: number };
}

export interface SceneEntity {
  id: string;
  kind: string;
  parent: string;
  record: SceneRecord | null;
  layer: string | null;
  pose: ScenePose;
  geometry: Record<string, string>;
  dims?: { w: number; h: number; d: number; from: string };
  role?: string;
  flags?: { selectable?: boolean; movable?: boolean; turnable?: boolean; area?: boolean };
  /** `restricted`: why a room or a zone is not entered freely, and how strictly (1 to 4); `empty`: a position whose
   *  unit was taken away. */
  state?: { tickets?: number; activities?: number; restricted?: string; restricted_level?: number; empty?: boolean };
  /** Placed on another plan: moved there, not here. */
  on_plan?: string;
  placement?: { uid: string; place_uid: string | null; level_uid: string | null; rotation: number | null;
                x: number | null; y: number | null };
  mounting?: { start_u: number | null; height_u: number | null; face: string | null; kind: string | null };
  /** The action ids this viewer may use on it (§7.3). */
  actions?: string[];
}

/** An open ticket on `entity`, shown in or on `at` (the rack a unit is in). */
export interface SceneTicket { entity: string; at: string; uid: string; key: string | null; title: string | null;
  state: string | null; priority: string | null }

export interface SceneStyle { colour?: string; emissive?: number; outline?: boolean; pin?: boolean; pin_colour?: string; opacity?: number;
  badge?: string; dashed?: boolean }

export interface SceneCamera {
  frame: string;
  pose: { t: Vec3; q: [number, number, number, number] };
  target: Vec3;
  projection: { kind: "perspective" | "orthographic" | "intrinsics"; fov_y_rad?: number; near: number; far: number };
  fit?: { extent: [number, number]; margin: number; depth_weight: number; direction: Vec3; reference_aspect: number };
}

export interface SceneDocument {
  contract: string;
  scene: { id: string; name: string | null; plan_uid?: string; variant: string };
  revision: { etag: string | null; counter: number | null };
  frame: { id: string; kind: string; units: "m"; scale: { metres_per_px: number; from: "map" | "beamline" | "assumed" | string };
           extent: { w: number; d: number } };
  representations: string[];
  layers: { id: string; label: string; on: boolean }[];
  geometries: Record<string, SceneGeometry>;
  entities: SceneEntity[];
  /** Records that are parts of another entity's geometry (a monitor on a desk), by uid. */
  records?: Record<string, SceneRecord>;
  overlays: { relations?: { anchors: Record<string, Vec3>;
                            items: { from: string; to: string; type: string; colour: string }[] };
              incidents?: { items: SceneTicket[] } };
  actions: Record<string, { kind: string; label: string; mode?: string }>;
  styles: Record<string, SceneStyle>;
  views: { default?: { camera: SceneCamera } };
}

/** The record uid of an entity id `asset:<uid>`; null for ids that are not records (slabs, pipes). */
export const uidOf = (id: string): string | null => (id.startsWith("asset:") ? id.slice(6) : null);
