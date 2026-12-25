# One 3D for the web, ARGUS Field and AR

Status: **revision 3, final for implementation** (2026-12-20). P0, P1 and P2 are implemented, P5 and the first of the tours in part (§17); the rest is
the agreed direction. Each phase ships on its own; the current 3D (web page and the app's embedded view) stays
until its replacement passes the compatibility and parity tests of §13.

**Kept from revisions 1–2:** the backend scene compiler; the Geometry Library; the renderer-independent, versioned
scene contract; shared glTF/GLB assets; a native Flutter renderer (no WebView); the navigation graph; the AR
architecture (references, solver, quality, independent validation).
**Added in revision 3:** declarative, extensible templates (§3.4); multiple representations per entity (§3.5);
functional positions distinct from installed equipment (§5.3); historical, planned and configuration scenes
(§5.4); independent semantic overlays (§5.5); the camera and projection contract (§5.6); complete patches (§9.2);
secure imports, permission-aware caching and revocation (§9.4–9.6); typed actions (§7.3); explicit transform and AR
accuracy tests (§13).
**Corrected:** the facing convention (§2.1) is the one the data already uses — an object faces **-Z** — not glTF's
+Z; imported models are turned once, at import.

**Not duplicated, not changed:** existing APIs (`/v1/plans/{uid}/scene`, indoor, racks, spatial, beam model) and the
records that are authoritative for infrastructure: assets and relations, `IndoorPlacement`, `RackMounting`,
`SpatialFeature`, levels and plans, the beam model (components, datasets, bindings). The compiler *reads* them
through the services that already serve them (`plan_layers.scene` and its permission check); 3D-only data is added
*beside* them (geometry definitions, navigation graph, alignment references); no 3D feature writes a placement or a
mounting except through their existing endpoints.

---

## 0. Where we are

| | Today |
|---|---|
| Data | `GET /v1/plans/{uid}/scene` (`services/plan_layers.scene`): points in plan **pixels**, `metres_per_px` with `scale_from` (map / beamline / assumed), `floor_m`, rack units (`start_u`, `height_u`, `face`, `kind`), relations, drawn rooms, peripherals, beam element kind / length / `s`; filtered per viewer (`may`). |
| Geometry | **Decided in the web**: `lib/scene3d.ts` (`bodyOf`, `rackHeight`, `unitBox`, `deskParts`, `elementParts`, `pipeSegments`, `floorSlabs`, `anchors`), `lib/beamSymbols.ts` (`beamAxis`, `onBeam`: elements put on the beam), and composition inside `pages/map/Plan3DPage.tsx` (rack bodies, unit boxes, screen faces, room walls and slabs, the pipe). `lib/lattice3d.ts` draws the beam model in its own survey frame. |
| Web | three.js 0.169, one `Mesh` per part, raycast picking by `userData.uid`, move/turn with `PUT /v1/assets/{uid}/indoors`. |
| Flutter | `features/places/plan3d_screen.dart`: the web page in a WebView. Offline: `data/caching_client.dart` (only what the server sent this person, A72; retention U22), `data/command_queue.dart` (offline writes). |
| Records that help | product models (`instance of`), `asset_labels` (QR), attachments (SHA-256), `asset_history`, field restrictions by type (I-ACL-1), beam model components vs. bindings to physical assets, datasets (design, measured…), `geometry.alignment`, `fiducial` components; reserved rack mountings; `valid_from`/`valid_until` histories. |
| Missing | glTF; any navigation data; AR. |
| Size (ELI, 2026-12-20) | AB1 plan 41 placed records, areas plan 30, ANNEX 5; 18 racks, 119 mounted units. |

---

## 1. Principles

1. **One place generates geometry: the backend.** Clients draw what they are given. A geometry rule exists once —
   as a declarative template or a definition — evaluated by one engine with tests.
2. **Records stay authoritative.** The scene is a compiled, read-only view; edits go to the owning record through
   its API and come back as a revision.
3. **Everything spatial says where it came from and how sure it is** (provenance, uncertainty).
4. **Frames are explicit**; composition is written down.
5. **Same identity, same behaviour** in web, Flutter and AR, checked by shared fixtures.
6. **Permissions travel with the data**: scenes, patches, overlays, assets and caches contain only what the viewer
   may read, and are revoked when that changes.
7. **Semantics are not geometry.** Status, incidents, maintenance, control, physics and navigation are overlays
   keyed by entity id, delivered and permissioned independently of shapes.

---

## 2. Coordinate frames, transforms, provenance, uncertainty

### 2.1 Conventions

- **Units**: metres; radians in maths (degrees only where records store them: `rotation_deg`); seconds.
- **Axes**: right-handed, **+Y up**, horizontal plane x-z (glTF's handedness and up axis).
- **Facing**: an object **faces -Z** in its own frame, +X to its right as it faces. This is what the data already
  means: `rotation_deg` 0 is "facing the plan's up", and the plan's up is -Z. Concretely: a rack's front door is on
  its -Z side; a desk faces where its user looks (-Z), the user sitting on its +Z side; a beam element passes the
  beam towards -Z. glTF assets (front +Z) are turned 180° about Y **once, at import** (§4.2).
- **Yaw** from a placement: `yaw = -rotation_deg · π/180` about +Y.
- **Rotations** in the contract: `yaw` (radians) when upright, else a unit quaternion `q = [x, y, z, w]`.
- **Matrices**: 4×4, column-major; `T_a←b` maps coordinates in *b* to *a*.
- **Precision**: float64 on the server; float32-safe chunk-local coordinates in the contract.

### 2.2 Frames

| Frame | Definition | Available |
|---|---|---|
| `geo` | WGS 84 lon, lat, ellipsoidal height | where mapped |
| `enu:<lon>,<lat>` / `site:<id>` | local east-north-up tangent plane in contract axes: **x = east, y = up, z = south** | per site, or at a plan's georeferenced origin |
| `plan:<uid>` | top-left pixel origin, x = plan +x, z = plan +y (down the drawing), y up from the plan's ground; metres = px × scale | always |
| `level:<uid>` | the plan frame raised by the level's floor height | where levels have heights |
| `object:<entity>` | an entity's own frame (§2.1) | always |
| `point:<entity>/<name>` | a mounting, connection or access point of its geometry (§3.3) | when defined |
| `beam:<model>/<path>` | beam model survey frame (x along, y left), placed by `geometry.placement` | when placed |
| `camera` | a view's camera: looks along -Z, +Y up (§5.6) | per view |
| `device` | ARKit/ARCore world (gravity-aligned, y up, arbitrary origin) | AR only, never stored |

### 2.3 Composition

A pose is `parent frame + local transform`; world poses are products along the parent chain:

```
T_site←unit = T_site←plan · T_plan←rack · T_rack←slot(start_u, face) · T_slot←unit-origin
```

- `T_site←plan` from the plan's map fit (`FloorPlan.transform`): the affine pixel → lon/lat converted to ENU with the
  same constants as `plan_layers.metres_per_px`; its rotation and scale separated, shear and scale error reported,
  `residual_m` kept.
- `T_plan←rack` from `IndoorPlacement` (`plan_x`, `plan_y` × scale, floor height, yaw from `rotation_deg`).
- `T_rack←slot` from the rack's template (§3.4) and `RackMounting`; `T_slot←unit-origin` from the unit's geometry.

The compiler resolves chains and sends each entity's pose **relative to its parent entity** plus each root's
`to_site`; AR adds `T_device←site` (§8), held only on the device.

### 2.4 Provenance

Every pose and dimension carries `{"source", "record", "by", "at"}`; `source` is one of `survey`, `beam_model`,
`map_fit`, `plan_point`, `drawing`, `field`, `rack_mounting`, `catalogue`, `product_model`, `asset_type`, `parametric`,
`assumed`; `record` names the authoritative record (e.g. `indoor_placement:<uid>`).

### 2.5 Uncertainty

`{"h_m", "v_m", "yaw_rad"}` (1σ). Per source: `survey` from the survey; `map_fit` from `residual_m`; `plan_point`
from the scale source (`map`: residual; `beamline`: spread of the beam scale; `assumed`: 25 % of the distance from
the plan origin) plus half a pixel; `rack_mounting` ½ U vertically; `field` as reported. Independent σ add in
quadrature along a chain; a parent's yaw σ adds `distance × σ_yaw` to its children's horizontal σ. Clients say σ >
0.5 m or `assumed` of the record selected, and draw such records translucent on request (on a plan whose scale is
assumed that is all of them); AR refuses to anchor a root whose scale is `assumed`.

---

## 3. Geometry Library

### 3.1 Resolution order

Per entity and representation, the first that exists:

1. **asset-specific** definition (this record);
2. **product model** definition (the model it is an `instance of`);
3. **asset type** definition (its type, inherited up the type tree);
4. **parametric**: a built-in template chosen by what the record is (rack, workstation, beam element of a kind…)
   and filled with the record's own numbers;
5. **generic**: the layer's default box.

The resolved level is part of the scene (`geometry.resolved_from`) and shown in the editor.

### 3.2 A geometry definition

A definition is data (table `geometry_definitions`, §3.6):

```json
{
  "scope": {"kind": "product_model", "target": "<asset uid>"},     // asset | product_model | asset_type
  "representation": "physical",                                    // §3.5
  "version": 3, "state": "confirmed",                              // proposed | confirmed | superseded
  "body": {"template": "rack_device", "params": {"units": 2}},     // or {"parts": [...]} or {"gltf": "sha256:…"}
  "dims": {"w": 0.482, "h": 0.0889, "d": 0.71, "tolerance_m": 0.002},
  "origin": "rack_front_bottom_left",                              // or bottom_centre | centre | custom offset
  "materials": {"default": {"colour": "#1f2937", "metalness": 0.6, "roughness": 0.4, "texture": "sha256:…"}},
  "points": [
    {"name": "rail", "kind": "mount.rack_19in", "pose": {"t": [0, 0, 0]}},
    {"name": "psu1", "kind": "connect.power_c14", "pose": {"t": [0.41, 0.03, 0.70], "yaw": 3.1416},
     "port_record": "<asset uid of the existing `port of` record>"},
    {"name": "access", "kind": "access", "pose": {"t": [0, 0, -0.8]}}
  ],
  "provenance": {"source": "datasheet", "attachment": "<attachment uid>"}
}
```

Params may read the record (`"units": "=record.attributes.height_u"`), so dimensions stay where ARGUS keeps them.

### 3.3 Points

Named frames in the object frame, by kind:

- `mount.*` — where it attaches (19" rails, wall bracket, floor feet, beam flange). Placement of children uses
  them: a unit's `rail` point goes on its rack's slot frame.
- `connect.*` — 3D ports (power, network, fibre, RF, vacuum, water, signal), optionally linked to the existing port
  record (`port of`). Cables and `connected to`/`feeds` relations end on them when both ends have one.
- `access` — where a person stands to work on it; the navigation graph's access points come from these (§6).

### 3.4 Declarative templates

Templates are **data**, not code: JSON documents validated against
`docs/scene/argus.geometry-template-1.schema.json`, evaluated by one engine (`backend/app/scene/templates.py`).
Built-in templates live in `backend/app/scene/templates/`; later, packages and definitions can add their own
(inline or by id) without a code change.

```json
{
  "id": "rack", "version": 1, "representation": "schematic",
  "params": {"units": {"type": "number", "default": null}},
  "let": {"h": "units * 0.04445 + 0.1 if is_int(units) and 1 <= units <= 100 else 2.0"},
  "dims": {"w": "0.6", "h": "h", "d": "1.0"},
  "parts": [{"part": "cabinet", "prim": "box", "size": ["0.6", "h", "1.0"], "at": ["0", "0.1 + h / 2", "0"],
             "material": "rack_glass", "edges": true}],
  "slots": {"rack_unit": {"…": "pose of a unit by start_u, height_u, face (expressions)"}}
}
```

- **Expressions** are a small, safe language (parsed, never `eval`ed): numbers, arithmetic, comparisons,
  `a if c else b`, `and/or/not`, lists, `x.y` on params, and the functions `min max abs floor ceil round sqrt sin cos
  atan2 len is_int pick(list, key, value) omit(list, key, value)`. Unknown names fail validation.
- **Structure**: `let` (named values), `parts` (primitives), `repeat` (`over` a list or `count`, with `as` and
  `index`), `when` (condition), `variants` (choose a part list by a param, with a default — e.g. beam element
  kinds), `slots` (poses for children), `points` (§3.3).
- **Primitives**: `box`, `cylinder` (axis along local z), `extrusion` (polygon in x-z, height along y),
  `tube` (from–to, radius), `polyline`, `plane` (facing local +z), `label`, `gltf` (asset by hash).
- **Versioned**: a template's `id@version` is part of every compiled geometry's identity; a change is a new version.

The current client rules are the first templates: `generic`, `rack`, `rack_unit`, `desk`, `beam_element` (all
kinds), `room`, `route`, `slab`, `beam_pipe`, `room_floor`, and `plan_walls` (walls, doors and windows read from the plan's PDF,
`docs/plan-drawing.md`). Building plant has its own: `air_conditioner` (by its kind of unit),
`radiator`, `boiler`, `fan_coil`, `distribution_panel`, `emergency_light`, chosen by the record's type or the nearest
type above it (`library.TYPE_TEMPLATES`).

### 3.5 Representations

One entity, several geometries, each resolved by §3.1 independently:

| Representation | What | Default source |
|---|---|---|
| `schematic` | readable symbols at plan scale (today's look) | built-in templates |
| `physical` | real dimensions and shape | product model / type definitions, GLB |
| `detailed` | high-detail shape (doors, ports, labels) | built-in templates by type (`library.DETAILED_TYPES`), a model uploaded |
| `functional` | what it does, not what it looks like: functional positions, signal/beam flow | beam model components, positions |
| `maintenance` | access envelopes, service clearances, replaceable parts, access points | definitions (points, envelopes) |
| `physics` | apertures, effective lengths, field regions, the beam's reference trajectory | beam model (definitions, datasets) |

A scene states which representations it carries; a client chooses per view (and AR defaults to `physical`).
Missing ones fall back to `schematic`.

### 3.6 Storage

| Table | Holds |
|---|---|
| `geometry_definitions` (P1) | scope, target, representation, version, state, body, dims, origin, materials, points, provenance, history (`valid_from`/`valid_until`) |
| `geometry_blobs` (P5) | GLB and textures by SHA-256, validation report, limits, uploader |
| templates | built-in JSON (P1); package-provided (P5) |

---

## 4. Geometry management in the Knowledge Hub

### 4.1 Editing

A **3D** tab on asset, product model and asset type pages: the resolved geometry per representation and where it
comes from; upload a model; dimensions, origin, facing; points placed by clicking on the preview; materials and
textures; choose a template and its params; history and diff.

### 4.2 Import pipeline (server; see §9.4 for the security side)

Validate → normalise (metres, +Y up, **turn 180° about Y so the model faces -Z**; the uploader confirms the facing)
→ move to the declared origin → compare bounds with declared `dims` (beyond tolerance: refused, with the
difference) → limits → meshopt compression and LODs → store by hash with the report.

### 4.3 Permissions and review

Asset-specific: `modify` on the asset; product model or type: modify on that record or type (global models:
catalogue curators). Proposals (people without the right, imports, assistants through the existing proposals
flow) are confirmed by someone with it; only `confirmed` definitions reach scenes.

### 4.4 API

P1 (read): `GET /v1/assets/{uid}/geometry?representation=` — the resolved definition, where it came from, and the
compiled geometry. P5 (write): `POST /v1/geometry/definitions`, `PATCH /v1/geometry/definitions/{uid}`, `POST
/v1/geometry/blobs`, `POST /v1/geometry/preview`.

---

## 5. The scene contract (`argus.scene/1`)

Normative schema: `docs/scene/argus.scene-1.schema.json`. Fixtures: `docs/scene/fixtures/`.

### 5.1 Document

```json
{
  "contract": "argus.scene/1.0",
  "scene": {"id": "plan:<uid>", "name": "ANNEX — control room", "variant": "current",
            "as_of": null, "configuration": null},
  "revision": {"etag": "…", "counter": null},
  "frame": {"id": "plan:<uid>", "kind": "plan", "units": "m",
            "scale": {"metres_per_px": 0.02311, "from": "map"},
            "extent": {"w": 23.1, "d": 15.0},
            "to_site": {"site": "enu:26.0507,44.3504", "matrix": [/* 16 */], "shear": 0.001, "residual_m": 0.4}},
  "representations": ["schematic"],
  "layers": [{"id": "racks", "label": "Racks", "on": true}],
  "materials": {"rack_glass": {"colour": "#1e293b", "opacity": 0.25}},
  "geometries": {"g:<hash>": {"template": "rack@1", "representation": "schematic", "parts": [], "bounds": {}}},
  "entities": [],
  "overlays": {"relations": {}},
  "actions": {},
  "styles": {},
  "views": {"default": {"camera": {}}}
}
```

Geometries are **renderer-ready** (parameters substituted, primitives only) and shared: entities with the same
geometry id are instanced.

### 5.2 Entity

```json
{
  "id": "asset:<uid>", "kind": "rack", "parent": "plan:<uid>",
  "record": {"uid": "…", "key": "…", "name": "…", "type": "Rack"},
  "layer": "racks",
  "pose": {"t": [3.21, 0, 7.95], "yaw": -1.5708,
           "provenance": {"source": "plan_point", "record": "indoor_placement:…"},
           "uncertainty": {"h_m": 0.42, "v_m": 0.05, "yaw_rad": 0.09}},
  "geometry": {"schematic": "g:<hash>"},
  "resolved_from": {"schematic": "parametric"},
  "dims": {"w": 0.6, "h": 1.967, "d": 1.0, "from": "parametric"},
  "role": "equipment",
  "flags": {"selectable": true, "movable": true, "turnable": true},
  "state": {"tickets": 0, "activities": 1},
  "actions": ["open", "move", "turn"]
}
```

Ids derive from existing keys: `asset:<uid>` (records), `plan:<uid>`, `level:<uid>`, `slab:<plan>/<floor m>`,
`pipe:<plan>/<n>`, `component:<model>/<id>` (beam positions). A part that is a record of its own (a monitor on a
desk) carries `record` inside its geometry part and selects that record; other parts select their entity.

### 5.3 Functional positions and installed equipment

Two roles, never merged:

- **`position`** — a functional place that exists whether or not something is installed: a beam model component
  (`QUAA101`), a reserved rack mounting, a planned desk. Its identity is the position's own.
- **`equipment`** — an installed physical record (an asset).

Links between them come from where ARGUS already keeps them: beam model bindings (`implemented_by`,
`mounted_on`…, `docs/beam-asset-sync.md`), `RackMounting` (an asset or a reservation), `IndoorPlacement`. The scene
carries `realizes: "component:<model>/<id>"` on equipment and `realized_by: ["asset:…"]` on positions. The
`functional` and `physics` representations draw positions; `physical` draws equipment; overlays can show the
mismatches (a position with nothing installed, equipment away from its position). Replacing a magnet changes the
binding, never the position.

### 5.4 Variants: current, historical, planned, configuration

`scene.variant` and its parameters, all derived from existing data:

| Variant | Parameter | Built from |
|---|---|---|
| `current` | — | confirmed placements, mountings, features (P1) |
| `historical` | `as_of` (timestamp) | the same tables' `valid_from` / `valid_until` and superseded rows |
| `planned` | `plan` (a proposal set, an activity, or "all proposed") | `proposed` placements/mountings/definitions, reserved mountings, planned activities |
| `configuration` | `configuration` (beam model dataset id: design, measured, current_model…) | the beam model's datasets for physics/functional representations |

Requests add `?variant=&as_of=&configuration=`. P1 serves `current`; the fields are in the schema from 1.0 so later
variants are additive. Historical and planned scenes are read-only and say so in every entity's flags.

### 5.5 Semantic overlays

Independent layers of meaning, keyed by entity id, delivered with the scene or separately
(`GET /v1/plans/{uid}/scene3d/overlays/{name}`), each with its own permission and revision:

| Overlay | Content | Source |
|---|---|---|
| `relations` | typed links with anchor points and colour | relations (today's arcs) |
| `status` | live state (on/off, alarm) | control system bindings (ledger `control_binding`), when connected |
| `incidents` | open tickets per entity, severity | issues (`may_read_tickets`) |
| `maintenance` | activities, due checks, access envelopes | activities, `maintenance` representation |
| `control` | PVs/IOCs bound to entities | control bindings |
| `physics` | beam parameters per position (s, optics, aperture) | beam model datasets |
| `navigation` | graph and routes (§6) | navigation graph |

An overlay never changes geometry; renderers apply it through highlight styles (§7.2), labels and lines. P1
delivers `relations` (anchors computed by the compiler) and the counts already in the scene (`state`).

### 5.6 Camera and projection

```json
"camera": {
  "frame": "plan:<uid>",
  "pose": {"t": [11.5, 14.2, 15.8], "q": [-0.42, 0, 0, 0.91]},      // camera looks along its -Z, +Y up
  "target": [11.5, 0, 7.5],
  "projection": {"kind": "perspective", "fov_y_rad": 0.785, "near": 0.05, "far": 2000}
}
```

- `perspective` (vertical field of view; aspect from the viewport), `orthographic` (`height` in metres), or
  `intrinsics` (`fx, fy, cx, cy, width, height` in pixels; AR, from ARKit/ARCore per frame) — all with `near`/`far`.
- The projection matrix is defined in the schema's description (OpenGL convention, right-handed, NDC z −1…1; a
  renderer with another depth range converts), so **picking and screen positions agree across clients**: a fixture
  gives a camera, a viewport and points with their expected pixels.
- The scene gives `views.default` (today's opening view: centre of the extent, ~55° above the floor); clients may
  add their own.

### 5.7 Versioning

Minor versions only add (clients ignore unknown fields, draw unknown primitives as their bounds); a major version is
a new path. ARGUS Field must send its version in a header before its native renderer ships.

### 5.8 Endpoints

`GET /v1/plans/{uid}/scene3d` (P1; `ETag`/`If-None-Match`), `GET /v1/places/{uid}/scene3d` (building, P8),
overlays (P4+). `/v1/plans/{uid}/scene` stays unchanged.

---

## 6. Indoor navigation graph

One graph for 2D, 3D, walkthrough and AR (unchanged from revision 2, with access points now from geometry `access`
points, §3.3):

- **Nodes** (level frame, with uncertainty): door, junction, stairs, lift, ramp, room entry, access point, exit,
  assembly point; optionally linked to a room, door or asset.
- **Edges**: length, level change, `step_free`, `stairs`, `lift`, `one_way`, `width_m`, `restricted` (zone and
  condition/group), `closed` (until).
- **Authoring**: proposed from drawn rooms/doors, outlines and access points; edited on the 2D plan; history.
- **Routing**: server endpoint with profiles and per-viewer restrictions; offline routing in the app with the same
  specified algorithm, checked against shared server answers.
- **Views**: 2D polyline, 3D tube, walkthrough camera at 1.6 m, AR path through `T_device←site`.

### 6.1 As built (web and server)

- **Kept** in `indoor_ways`: one row per save of a plan, the last `confirmed`, those before `superseded`. Points are in the
  plan's own pixels, like its records'. A stairway, lift, ramp, door or exit joins two plans by `to: {plan_uid, node}`,
  written on one side and used both ways.
- **API** (`backend/app/routers/ways.py`): `GET`/`PUT /v1/plans/{uid}/ways` (with the `version` that was edited, else 409),
  `GET /v1/plans/{uid}/ways/proposal`, `GET /v1/routes?to=&from=` or `&plan=&x=&z=`, with `step_free`.
- **Proposed, then confirmed.** The proposal (`scene/ways.py`) joins the doors read from the drawing through the middle of the
  spaces they open on. It is not kept, and no route uses it, until a person confirms it. It names no exit and says nothing about
  steps. A plan drawn in ARGUS is a schematic, and the page says so: its doors are only drawn on the side facing the middle.
- **A route** is the one with the least of it in restricted areas, then the shortest; a zone that only asks for a badge is
  told but not walked around. It ends at the closest place of the ways in the same room. Nobody goes through what is closed.
- **What it says**: length along the ways, restricted areas gone through (one the viewer may not see is told as "A restricted
  area"), and what is not known: a length between plans, steps nobody has stated, a straight line outdoors. It never says
  that somebody may enter.
- **Seen** on the plan and in 3D (`RoutePanel.tsx`, `route.ts`), where it can be walked; drawn with `WaysEditor.tsx`.
- **Without a network** the app finds the way itself. `GET /v1/plans/{uid}/ways/kept`, asked for when a plan is opened in 3D,
  gives the network of that plan and of those joined to it, where each record the person may see joins it, and which
  stretches are in restricted areas. The walls and the shapes of the areas stay on the server. The app
  (`mobile/app/lib/scene/ways.dart`) only looks for the shortest way; `docs/scene/fixtures/routes.kept.json` holds it to the
  server's answers. The panel says that it was worked out on the phone, and that what was closed since is not known.
- **Not built**: profiles by group, an arrow in AR, outdoor paths.

---

## 7. One interaction model

### 7.1 Identity

The entity id is the only key in picking, URLs (`?focus=asset:…`), deep links (`argus://entity/asset:…`) and between
clients.

### 7.2 Selection and highlight

State machine `none → hovered → selected → focused`, related entities derived from the selection. Highlight styles
are **named tokens** in the scene (`styles`): `selected`, `hovered`, `related`, `search_hit`, `has_open_ticket`,
`uncertain`, `restricted_area`, `position_empty` — colour, emissive, outline, pin.

### 7.3 Typed contextual actions

The scene lists, per entity, the action ids **this viewer** may use; `actions` defines each:

```json
"actions": {
  "open": {"kind": "open_record", "label": "Open", "target": {"route": "/assets/{record.uid}"}},
  "move": {"kind": "api", "label": "Move", "mode": "drag_on_floor",
           "request": {"method": "PUT", "path": "/v1/assets/{record.uid}/indoors",
                       "body": {"place_uid": "{placement.place_uid}", "level_uid": "{placement.level_uid}",
                                "plan_uid": "{scene.plan_uid}", "x": "{input.x}", "y": "{input.y}",
                                "rotation": "{placement.rotation}"},
                       "input": {"x": {"type": "number", "unit": "px"}, "y": {"type": "number", "unit": "px"}}},
           "requires": "modify:objects", "applies_to": ["equipment"], "confirm": false}
}
```

Kinds: `open_record`, `navigate` (client route), `api` (an existing endpoint with a typed body and input), `mode`
(client mode: move, turn, route-to, AR place). Clients render and execute; they never decide permission. Results
come back as patches.

### 7.4 Conformance

Scripted interaction fixtures (select → highlight, related set, actions; act → expected request) run in each client.

---

## 8. AR foundation

Unchanged from revision 2: `p_device = T_device←site · p_site` (4 DoF by default), held only in the AR session;
alignment references (`scene_references`: QR labels with where they are stuck, surveyed markers and beam fiducials,
calibrated anchors) with their own uncertainty; weighted yaw-constrained least squares with outlier checks; quality
states (`aligned` < 5 cm, `rough` < 30 cm, `limited`, `lost`, `relocalised` anchor-relative, drift-limited); AR
draws the `physical` representation, and refuses `assumed` scales.

**The trial (2026-12-23), before any of it is built into the app.** `/plans/{uid}/ar` in the web app
(`webapp/src/pages/map/PlanARPage.tsx`; WebXR, so Chrome on an Android phone that ARCore supports; offered on the 3D
page where the browser can) answers one question first: how far off is a plan laid over its room by hand. Two records
are marked on the floor under them, the farthest apart by default; the plan is turned and moved onto them, never
stretched (`webapp/src/scene/ar/align.ts`, the least squares above with equal weights); others are then marked where
they really are, with nothing drawn meanwhile. It tells each one's distance from its drawing, the middle and the worst,
the first marks taken again (the phone's drift), and the best fit of all the marks with the room's scale against the
plan's, which tells a plan that is wrong from a mark that is. The result stays in the browser; the server learns
nothing. The checked points are not surveyed, so this does not replace §10.

---

## 9. Revisions, patches, delivery, offline, security

### 9.1 Revisions

A workspace revision counter (P4) advances on every change that can affect a scene, from where changes are already
recorded (placement/mounting/feature histories, `asset_history`, geometry definitions, navigation graph). Until
then (P1), the revision is an `etag`: a hash of the compiled document, which is compiled per viewer. The document is
compiled to answer "unchanged" too, so compiling has to be quick: what is read of the database stays read until it is done
(`app.db.keeping`) and is read for all the records at once, not record by record — a site plan showing 1,500 records asks
about 130 questions, as many as a small one (`tests/test_plan_speed.py`). The map's requests are read the same way, and
its page asks once for all that is located, then picks what is in view itself (view by view only past
`spatial.MAP_LIMIT` locations). Lists are in a fixed order, so that the
revision is the same after the server has restarted.

### 9.2 Complete patches

`?since=<counter>` returns an ordered list of operations covering **every part of the document**:

```json
{"from": 18230, "to": 18234, "ops": [
  {"op": "upsert", "path": "geometries", "id": "g:…", "value": {…}},
  {"op": "upsert", "path": "materials", "id": "rack_glass", "value": {…}},
  {"op": "patch", "path": "entities", "id": "asset:…", "value": {"pose": {…}, "geometry": {"physical": "g:…"}}},
  {"op": "remove", "path": "entities", "id": "asset:…"},
  {"op": "upsert", "path": "overlays/incidents", "id": "asset:…", "value": {…}},
  {"op": "replace", "path": "frame", "value": {…}}
]}
```

`upsert` (add or replace whole), `patch` (JSON merge of fields), `remove`. Order: geometries and materials before
entities that use them, removals last; a geometry no entity references any more is removed. A client that cannot
apply a patch (unknown op, missing base) reloads.

### 9.3 Per-viewer compilation

Scenes, patches and overlays are compiled for the viewer: a record that became hidden is `remove`d, one that became
visible `upsert`ed. The `ETag` includes a **scope fingerprint** (hash of the grants and field restrictions that shape
the result), so caches never cross people.

### 9.4 Secure geometry imports

- Accepted: `.glb`, or `.gltf` with its buffers and images uploaded together; **no external URIs** (only embedded or
  co-uploaded relative files), no `data:` URIs beyond limits.
- Extensions allow-list (`KHR_materials_*`, `KHR_texture_transform`, `EXT_meshopt_compression`,
  `KHR_mesh_quantization`); others refused. `extras` stripped.
- Parsed and validated in a **separate process with CPU, memory and time limits**; images decoded with
  decompression-bomb limits; size, triangle, node, texture-dimension limits.
- Content type sniffed, never trusted from the upload; stored by SHA-256 only after passing; the validation report
  kept; optional antivirus hook.
- Assets are never served from user-chosen names or paths; responses carry `Content-Type: model/gltf-binary` and
  `X-Content-Type-Options: nosniff`.

### 9.5 Delivery

Blobs are content-addressed and immutable; served only to someone allowed to read a record or definition that uses
them (global product models and installed packages: any signed-in user of the installation). A scene references only
blobs its viewer may fetch.

A plan's drawing (`GET /v1/plans/{uid}/image`) is sent whole for a plan opened by itself. `?width=` says how many pixels are
enough: a copy 512, 1024 or 2048 wide, as WebP, made once and kept beside the drawing. The map asks for as much as is
sharp where it shows the plan and for more when it is zoomed in, since it shows every building of a floor at once.

### 9.6 Offline caching and revocation

- Cache key: (person, workspace, scene, variant, scope fingerprint); blobs by hash per (person, workspace).
- The existing caching rules apply: only what this person was sent (A72); not served past the retention, then
  removed (U22); wiped on sign-out and when a workspace is removed.
- **Revocation**: every API response carries the viewer's current scope fingerprint; when it differs from a cached
  entry's, the entry and the blobs only it used are dropped before anything is shown. A permission removed while a
  device is offline takes effect at its next contact, and at the latest at the retention limit.
- Offline edits go through the command queue and show as *pending* until confirmed.

**As built** (`mobile/app/lib/data/caching_client.dart`, `core/file_cache_store.dart`):

- A plan opened in the app is kept: its scene, its drawing, the models drawn on it and its ways (§6.1), encrypted like the
  saved records. With a network each is always asked about again, and sent only if it changed (`ETag`). A copy over 24 MB is
  not kept; past 200 MB in all, the oldest go. A browser keeps only what is under 200 KB.
- A tour that is begun has the plans of all its stops kept in the same way, without opening them; leaving the tour ends it.
- What arrives after a sign-out, or a change of workspace, is not kept.
- `X-ARGUS-Scope`, on every answer to somebody signed in, refusals included, is a fingerprint of what they may do in the
  workspace. When it changes, **every** copy on the device goes, not only those of the scene. An answer to a sign-in that ran
  out carries none, so that it wipes nothing.
- A plan refused or gone (403, 404) takes with it all that was kept of it, and the models it was drawn with.
- **Not covered**: one record becoming hidden without any change of role is known to the device only when it asks about that
  plan or record again, or at the retention limit.

---

## 10. Independent AR validation

Unchanged from revision 2: hold-out surveyed check points; a validation mode that logs predicted vs. surveyed
positions, the pose stream, tracking states and relocalisations; metrics computed by the backend (check-point error,
drift per metre and per minute, relocalisation rate, time and error, jitter, camera-composition misregistration);
replay of recorded sessions against new builds; proposed acceptance: median ≤ 5 cm, p95 ≤ 10 cm, drift ≤ 1 % of
distance, relocalisation ≤ 5 s in ≥ 90 % of trials with error ≤ 10 cm.

---

## 11. Rendering

### 11.1 Adapters

`load / apply(patch) / setRepresentation / setLayerVisible / setHighlight / focus / pick / setCamera /
setBackground(cameraTexture) / dispose`. Library code only behind adapters (web `webapp/src/scene/renderers/three/`,
Flutter `mobile/app/lib/scene/renderer/`, AR `argus_ar`).

### 11.2 Flutter backend: real-device benchmark before choosing

**Chosen on 2026-12-24: flutter_scene**, drawing below full resolution, from measurements on one phone
([3d-engine-benchmark.md](3d-engine-benchmark.md)). The other devices of the protocol are still to be measured; one that fails
reopens the choice.

Candidates on pub.dev (checked 2026-12-20): flutter_scene 0.25.1 (Flutter GPU/Impeller; needs Flutter ≥ 3.47.6, the
app builds with 3.47.5), thermion_flutter 0.8.0 (Filament), three_js 0.3.1 (fallback). Excluded: model_viewer_plus
(WebView), flutter_unity_widget (unmaintained bridge). No maintained cross-platform AR plugin: a minimal `argus_ar`
prototype is part of the benchmark.

Protocol: devices (mid-range Android at minSdk 24, recent ARCore Android, ARKit iPhone, the field tablets); scenes
(fixtures + a 2,000-entity stress scene with 20 GLBs); rendering metrics (p50/p95 frame time orbiting and walking,
memory, cold start, runtime GLB load, instancing, picking latency, size, battery); **camera composition**
(misregistration on a surveyed checkerboard, pose-to-photon latency, same-frame pose and image); **AR tracking**
(QR alignment, 30 m course, §10 metrics). Decision rule: passes on every device; flutter_scene if both pass;
Filament natively inside `argus_ar` for AR if only composition fails. Report and raw data kept in `docs/`.

---

## 12. Performance

Instancing by geometry and material; LODs per geometry; selective loading by chunk (level, room, layer, bounds);
patches; immutable blobs; chunk-local coordinates; compressed textures.

---

## 13. Tests

| Level | What |
|---|---|
| Contract | every fixture and every live `scene3d` response validates against `argus.scene-1.schema.json`; templates against `argus.geometry-template-1.schema.json` |
| **Parity** (P1–P2) | the same input scenes (`docs/scene/fixtures/*.view.json`) → the web's own drawing before P2 produced `*.legacy.json` (world-space bodies, outlines, anchors); the compiler's output, composed to world space, must match it to 1 mm and 1 mrad. Both sides test against the same committed file |
| Golden | the compiler's output for each fixture is committed (`*.scene.json`) and compared |
| **Transforms** | known chains (plan → rack → slot → unit), yaw convention (`rotation_deg` 0 faces -Z, 90 faces +X: clockwise seen from above), floor heights, plan ↔ ENU ↔ WGS 84 round trips against the plan's fit, shear and scale-error detection, uncertainty propagation |
| Templates | expression language (allowed and refused constructs), repeat/when/variants, parameter defaults and types, version identity |
| Library | resolution order asset → product model → type → parametric → generic, per representation; proposed definitions ignored |
| Permissions | a hidden record is absent from scene, relations and units; `move`/`turn` only with modify rights |
| Renderers (P2/P4) | fixtures drawn by web and Flutter, screenshots within tolerance; picking returns the same ids at the same pixels for the fixture camera |
| Interaction | §7.4 conformance |
| **AR accuracy** | synthetic: simulated reference sightings with known noise → solver error within predicted σ; outlier rejection; drift model; replay of recorded sessions (P7); on site, §10 |

---

## 14. Compatibility

- The web's 3D page, and so the app's embedded 3D, draws `scene3d` only since P2; `/v1/plans/{uid}/scene` stays for the
  app's 2D plan. `scene3d.ts` keeps its helpers and the beam model's shapes.
- The 2D plan's beam symbols (`beamSymbols.ts`) stay in the web until the 2D plan reads resolved poses from the
  compiler; the compiler's port of `beamAxis`/`onBeam` is parity-tested against it meanwhile.
- New tables are additive; nothing existing is migrated.

---

## 15. Open questions

Physical sizes (who records them); label placement capture; survey of check points at ELI; restricted-area
conditions and their live source; iOS distribution.

---

## 16. Facility Explorer and tours

Exploring and touring are ways of looking at the scenes above, not another system. There is no second geometry, no
second renderer and no second identity: a mode moves the camera, a tour lists places to look from.

### 16.1 One scene, several modes

| Mode | What moves | State |
|---|---|---|
| orbit | the camera about a point | web, app |
| walk | the eyes, 1.65 m above the floor; arrows or W A S D, drag to look, buttons for touch; in the app a thumb stick, a finger to look | web, app |
| fly | the same, up and down too; in the app faster the higher one is | web, app |
| tour | the camera, from stop to stop, in the mode each stop names | web, app |
| AR | the device, through `T_device←site` (§8) | P7, P8 |

The mode is a property of the view (`webapp/src/scene/renderers/three/walk.ts`, `mobile/app/lib/scene/camera.dart`),
never of the scene, and what is
selected is kept when it changes. Coming down to walk, or going up to a thing on foot, one never stands in a cabinet,
a machine or a wall: the nearest free place is taken, with something to see ahead and no wall in between where there is
one (`webapp/src/scene/footing.ts`, `mobile/app/lib/scene/footing.dart`, both held to
`docs/scene/fixtures/footing.kept.json`). While walking nothing stops the eyes at a wall yet: that comes with the
navigation graph (§6).

### 16.2 A tour

`facility_tours`: `uid, workspace_id, name, description, published, stops[], version, created_by, updated_by`. A stop:

```json
{"id": "…", "title": "RF gun", "text": "Here the beam is born…", "plan_uid": "…", "record_uid": "…",
 "mode": "walk", "camera": {"t": [6.1, 1.65, 9.2], "target": [5.2, 1.2, 8.0]}, "dwell_s": 8}
```

- The camera is in metres in the frame `plan:<uid>`: the same numbers serve any adapter, and AR through that frame's
  transform. It is what was seen when the stop was made; a record moved since is still the one named.
- `record_uid` is what the stop is about: its page, its tickets and its documents are the record's, not copied.
- Stops may be on several plans. Going to one on another floor or in another building opens that plan's scene at it.
- The tour and the stop are in the address (`/plans/{uid}/3d?tour=…&stop=3`): a link, a reload and another floor keep
  the place. The same pair is what carries progress into the app and AR.

### 16.3 Permissions

A tour never shows more than its viewer may see. A draft is read by who may modify the workspace, a published one by who
may read it. Each scene is compiled for the viewer (§9.3). A stop on a plan they may not see is left out and only counted
(`left_out`); a record they may not see is not named. Who sees only part of a tour cannot save it, so as not to lose the
rest. What a stop's **text** says is read by everyone the tour is for: the editor is who minds that.

### 16.4 API

`GET /v1/tours`, `GET /v1/tours/{uid}`, `POST /v1/tours`, `PUT /v1/tours/{uid}` (with the `version` that was edited;
409 when it is no longer the last), `DELETE /v1/tours/{uid}`. Tours travel in workspace bundles and in archives.

### 16.5 The editor

On the 3D page itself: go where the stop should be, select what it is about, **Add the view shown now**, write what to
say. Stops are reordered, retaken from the view, given their time, removed. Nothing is typed as coordinates.

### 16.6 What comes next, on the parts it needs

| Step | Needs | Delivers |
|---|---|---|
| T1 (done) | — | walk and fly; tours made and followed on the web |
| T2 pictures and film | attachments | a stop's media, as attachments of records, by the reader's rights |
| T3 site to equipment | building scenes (P8), levels | going down from the site's map to a building, a floor, a room; a stairs or lift transition in place of opening a page |
| T4 paths (in part) | navigation graph (P6) | done: on foot, **Next** walks the drawn way to a stop on the same plan; to do: walls that stop the eyes |
| T5 the app (done) | native renderer (P4) | tours followed in the app's own 3D, where it is switched on: the stop's words, read by the phone's voice when asked, on by itself or by hand, also over several plans; a way found is walked. Tours are made and changed on the web |
| T6 offline (in part) | revisions, caching and revocation (P4, §9.6) | done: the tours read last are kept, and forgotten with the right to them; the plans of all its stops are fetched when a tour is begun, one after the other (`app/tour_keeping.dart`), and the app says whether all are on the phone. To do: the records its stops open |
| T7 on foot, in AR | alignment (P7), AR view (P8) | the same stops reached by walking to them: near one, its words; tour, stop and selection kept when changing mode |

Loading as one goes and levels of detail (§9.5, §12) serve tours as they do the rest: a tour adds no loading of its own.

### 16.7 Ask ARGUS as the guide

Ask ARGUS finds, shows and puts tours together on the same scenes. **The model names records; it never gives a
coordinate, a camera, a distance or a way to walk.** The server compiles the scene for the person asking
(`services/scene_guide.py`) and works those out.

| Tool | Does | Changes |
|---|---|---|
| `scene_plans` | the plans that can be seen, with their buildings | nothing |
| `scene_find` | what stands on a plan: its room, straight-line distance from a record or from the person, open tickets, restriction, how well its place is known | nothing |
| `show_in_3d` | sends the page a `view` event: camera, the record, others outlined, an overlay (tickets, restricted areas, relations) | the person's view only |
| `scene_route` | the way on foot from a record or the person to a record (§6.1): length, doors, stairs and lifts, restricted areas, what is not known; the page draws it | the person's view only |
| `propose_tour` | a new tour, or a change to one, kept as a proposal of the conversation | nothing until applied |

What things are and what is true of them comes from Ask's other tools (records, documents, tickets, graph, root causes,
beam model). The instructions say what each kind of tour (general, educational, operational, maintenance, diagnostic,
physics) draws on.

**Where to look from** (`scene/viewpoint.py`): places around the record at eye height, its front first; not inside
anything, inside its room, nothing in the line of sight. When there is none it looks from above, and the proposal says how
many stops are so. A room is seen whole.

**What is checked in a proposal**: every record is there, visible to the person, and drawn on a plan; every stop has
words; every key in `based_on` is found again for that person. All that is wrong is told at once, for the model to correct.
A stop then has, beside §16.2:

```json
{"also": ["…"], "basis": ["PROC-012", "VL-CH-1"], "origin": "ask"}
```

`also` are other records outlined there, `basis` is what the text rests on (shown to editors only, as it may name a ticket),
`origin` is `ask` until a person has read or changed the text, then `ask_read`. The check is that sources exist, not that
each sentence follows from them: that is what reading is for.

**A person decides, twice.** Applying a proposal keeps a draft, with that person's rights. Publishing is refused (422)
while any stop is still `ask`. A published tour is never changed by a proposal: the change is a new draft.

**Follow-ups**: a question from the 3D page carries where the person is (`scene` in `POST /v1/ai/chat`: plan, camera, mode,
selection, tour and stop). It is looked up again with their rights and given to the model as data: what is selected, the
room, what is ahead, the tour's stops and the words of the present one. So "this", "after this" and "make it shorter" work,
and what is shown leaves the tour where it was, to return to.

**Voice**: a question can be spoken (the workspace's speech-to-text model); stops and answers are read aloud by a
voice of the browser (the best one on the device, or the one chosen there; an online voice only when chosen), and a playing tour goes on when the words are said.

| Step | Needs | Delivers |
|---|---|---|
| G1 (done) | — | the tools above, the panel on the 3D page, spoken questions and narration on the web |
| G2 (done) | navigation graph (P6) | `scene_route`; the stops of a proposed tour told apart on foot |
| G3 | T5, native renderer (P4) | the same `view` events and tours in the app's own 3D, with its hands-free voice; until then in the embedded page |
| G4 | T2 | documents' figures and pictures proposed for a stop |
| G5 | revisions (P4), T6 | tours and their scenes offline; Ask itself needs the network, a kept tour and its narration do not |
| G6 | T7, AR (P7, P8) | the guide in AR: `view` becomes an arrow to the thing, never a moved camera |
| G7 | — | what a tour names checked again later: a stop whose record moved or was retired is told to its editors |

---

## 17. Roadmap

| Phase | Delivers | Exit |
|---|---|---|
| **P0 Contract** | this document; `argus.scene-1.schema.json`; `argus.geometry-template-1.schema.json`; fixtures (`*.view.json` inputs built from synthetic data covering desks, racks with every kind of unit, rooms/zones/routes, upper floors, beamlines with snapping and gaps); `*.legacy.json` produced by today's TypeScript | schema validates the fixtures; the TypeScript reproduces the legacy files in CI |
| **P1 Library core + compiler** | template engine and built-in templates; `geometry_definitions` table; resolver; frames, composition, provenance, uncertainty; compiler on top of `plan_layers.scene`; `GET /v1/plans/{uid}/scene3d`, `GET /v1/assets/{uid}/geometry`; golden and parity tests | parity to 1 mm on every fixture; schema-valid live responses; permission tests; `/scene` unchanged |
| **P2 Web adapter** | three.js adapter (instancing, styles, typed actions); `Plan3DPage` on `scene3d` behind a switch until screenshot parity | screenshots and interaction conformance pass; switch removed |
| P3 Flutter benchmark (in part) | prototypes, `argus_ar` minimal, Flutter ≥ 3.47.6, app version header | report; backend chosen |
| P4 Flutter renderer, revisions, offline | **in part**: the native renderer beside the WebView, off unless switched on in Settings (`mobile/app/lib/scene/`: document, shapes, camera, renderer behind an interface; parity with the fixtures in `test/scene3d_test.dart`). With search, relations, routes, walking, flying, tours, and moving things: *Move it*, for what the server's `actions` allow on this plan, then a touch on the floor or a drag, and turns by 15° or 90°; saved online only, as on the web, and drawn without building the view again (`scene/moving.dart`). Missing: WebView 3D removed after parity; revision counter, complete patches. Plans opened once open again offline, and are dropped when what the person may do changes (§9.6) | parity with the web on fixtures; offline from cache; revocation test |
| P5 Geometry management (in part) | 3D tab; secure import pipeline; blobs; points; proposals | GLB on a product model shown on web and app; units mount by points; cables on ports |
| P6 Navigation (in part) | graph, authoring, routing, offline routing, 2D/3D/walkthrough; tours' paths (T4) | routes correct per profile and viewer |
| P7 AR alignment + validation | references, label capture, solver, quality, validation mode, metrics, replay | §10 acceptance at ANNEX and AB1 before release |
| P8 AR use and more variants | AR view with actions and navigation; beam fiducials; building scenes; historical/planned/configuration variants; physics/functional representations from the beam model | LINAC aligned on fiducials; variants schema-valid and parity-tested |

**Status (2026-12-24).** P0, P1 and P2 are implemented. The app shows the web's view. P3: flutter_scene is chosen
([3d-engine-benchmark.md](3d-engine-benchmark.md)); more devices and `argus_ar` are open.

- Contract: `docs/scene/argus.scene-1.schema.json`, `docs/scene/argus.geometry-template-1.schema.json`.
- Fixtures: `docs/scene/fixtures/{annex-desks,rack-room,beamline,floors}.{view,legacy,scene}.json`. The `legacy`
  files were written by the web's own drawing, now gone; the `scene` files are by
  `backend/tests/test_scene_compiler.py` (`SCENE_FIXTURES_WRITE=1`).
- Library and compiler: `backend/app/scene/` (`expr.py` the expression language, `templates.py` and `templates/*.json`,
  `library.py` the resolver, `frames.py`, `placement.py` the beam snapping, pipe and floor slabs ported from
  `scene3d.ts`, `compiler.py`).
- Storage and API: `backend/app/models/geometry.py` with migration `6c9f2a4b8d13`; `backend/app/routers/scene3d.py`.
- Tests: `test_scene_compiler.py` (schema, golden, parity to 1 mm, transforms, the site frame, templates, refused
  expressions, resolution order, permissions, ETag/304).
- Real sizes (first part of P5): `GET/PUT/DELETE /v1/assets/{uid}/geometry/size` and **Size in 3D** on a record's page
  (`SizeCard.tsx`), for the record or for every unit of its product model. A size is a confirmed definition with `dims`
  (metres; `bottom` is its underside above the floor) and a colour, and `fit.py` stretches the template to it. A new
  one supersedes the last. Racks, units in them and desks keep the size that follows from what they hold.
- Uploaded models (P5): `POST /v1/assets/{uid}/geometry/model/check`, `PUT/DELETE …/geometry/model`,
  `GET /v1/geometry/blobs/{sha256}`, and **Upload a 3D model** on the same card. A GLB is read in a process of its own with
  limits (`scene/glb.py`, `scene/models.py`), kept as an attachment of its record, and drawn in place of the usual shape.
- Detailed shapes: `*_detailed.json` templates by type, shown by default and switched on the page; waveguides are drawn from the
  klystron that `feeds` a structure to the structure they `connect to` (`scene/waveguides.py`). They are what such things
  usually look like: neither surveyed nor the maker's. Racks are open frames whose units show what they are (servers,
  GPU servers, storage, switches, power strips); plant, boards, doors, and fire and emergency equipment have shapes too.
- The lines drawn to what the selected record is related to say how it is related, up to 12 of them; past that, on hover.
- Restricted areas are tinted by how strict they are, and where they overlap the strictest one shows.
- Walk, fly and tours (§16, T1): `backend/app/routers/tours.py`, `webapp/src/components/TourPanel.tsx`, migration
  `a1c4e7b9d250`. The linac demo comes with one (`backend/scripts/demo_tours/medium-linac.json`).
- Ask ARGUS in 3D (§16.7, G1): `backend/app/services/scene_guide.py`, `backend/app/scene/viewpoint.py`,
  `webapp/src/components/GuidePanel.tsx`; tests `test_scene_guide.py`, `guidePanel.test.tsx`.
- Ways to walk and routes (§6.1, P6 without the app): `backend/app/scene/ways.py`, `backend/app/services/routes.py`, migration
  `b7d2f0a4c613`; tests `test_ways.py`, `ways.test.tsx`. The linac demo has its ways drawn (`backend/scripts/demo_ways/`).
- Not yet built: points and proposals (the rest of P5). Revision counters and patches come
  in P4; navigation, AR and variants later.

**P2 is done.** The web's three.js adapter draws `scene3d`: `webapp/src/scene/types.ts` (the contract's
types), `webapp/src/scene/renderers/three/adapter.ts` (`buildScene`: one group per entity at its pose, units inside
their rack's group, a mesh per part, buffers and materials shared between identical parts, picking data per mesh,
unknown primitives drawn as their bounds; `relationsOf`). `Plan3DPage` draws through the
adapter, and only so: the drawing before it is gone. The page also takes from the scene what it shows beside it (names, relations and their anchors, the scale
note) and whether a record may be moved (its `move` action); the move request uses the entity's `placement`. The
document gained `records` (records that are parts of another entity's geometry, such as a monitor on a desk, so a
pick can name them). Parity: `webapp/src/__tests__/scene-three-adapter.test.ts` builds each fixture with the adapter
and reads back what three.js holds (world centres, extents as drawn, turns, colours, opacity, extrusions, routes,
the pipe, relation anchors), and must equal `*.legacy.json` to 1 mm. Repeated opaque parts are drawn in
one call each (`batches.ts`: an `InstancedMesh` draws them, the meshes stay for picking, moving and measuring);
the largest live plan goes from 257 draw calls to about 19. The selection's look comes from the scene's `selected`
style (`colour`, `emissive`, `outline`, `pin`, `pin_colour`). Compared on live plans on 2026-12-22 (AB1, ANNEX, the
ELI-NP areas, the demo's accelerator building): no difference seen.

What stands out (§7.2) is drawn by `marks.ts` from the scene's styles: what is pointed at, what is related to the
selection, what was searched for (**Find on this plan**: key, name and type, `webapp/src/scene/find.ts`), and on
request what is not known to stand within half a metre (**Approximate positions**). A part under two marks shows the
stronger: selected, hovered, related, found. The outlines of a style are one draw call. What
the records say of themselves is weaker than all of these:

- **Open tickets** (`overlays.incidents`, only for a viewer who may read them): a numbered badge over the record
  (`badges.ts`), the same size from any distance; a unit's tickets are on its rack's badge. Selecting the record
  lists them.
- **Restricted areas** (`state.restricted`, the reason as text): rooms and zones with a radiation classification, an
  interlocked or radiation-controlled entry, or a type that says so; tinted on request. A door opened by a badge is
  not one.
- **Empty positions** (`state.empty`): a position that had a confirmed installation and has none now is faint, in a
  dashed outline. One the ledger says nothing about is not called empty.

The `*.legacy.json` files are what the page drew by itself, as last written by its own code; the compiler and the
adapter are both held to them. After an intended change of how something looks they are corrected by hand.

