/// The scene contract, `argus.scene/1.0` (docs/3d-architecture.md §5; normative schema
/// docs/scene/argus.scene-1.schema.json): the part of it the app draws. Served by `GET /v1/plans/{uid}/scene3d`.
/// Unknown fields are ignored (§5.7).
library;

import 'package:vector_math/vector_math.dart' show Matrix4, Quaternion, Vector3;
import '../i18n/i18n.dart';

Map<String, Object?> _map(Object? o) => o is Map ? o.cast<String, Object?>() : const {};
List<Object?> _list(Object? o) => o is List ? o : const [];
double _num(Object? o, [double or = 0]) => o is num ? o.toDouble() : or;
Vector3? _v3(Object? o) =>
    o is List && o.length >= 3 ? Vector3(_num(o[0]), _num(o[1]), _num(o[2])) : null;

class SceneRecord {
  const SceneRecord({required this.uid, this.key, this.name, this.type});
  final String uid;
  final String? key, name, type;

  /// What it is called: its name, else its key.
  String get title => [name, key].firstWhere((t) => t != null && t.isNotEmpty, orElse: () => uid)!;

  static SceneRecord? read(Object? o) {
    final m = _map(o);
    if (m['uid'] is! String) return null;
    return SceneRecord(uid: m['uid']! as String, key: m['key'] as String?, name: m['name'] as String?, type: m['type'] as String?);
  }
}

class SceneBounds {
  const SceneBounds(this.min, this.max);
  final Vector3 min, max;

  static SceneBounds? read(Object? o) {
    final m = _map(o), a = _v3(m['min']), b = _v3(m['max']);
    return a == null || b == null ? null : SceneBounds(a, b);
  }
}

/// A piece of a geometry, in its entity's frame (metres, y up).
class ScenePart {
  ScenePart(Map<String, Object?> m)
      : prim = m['prim'] as String? ?? '',
        part = m['part'] as String?,
        size = _v3(m['size']) ?? Vector3.zero(),
        at = _v3(m['at']) ?? Vector3.zero(),
        yaw = _num(m['yaw']),
        from = _v3(m['from']) ?? Vector3.zero(),
        to = _v3(m['to']) ?? Vector3.zero(),
        radius = _num(m['radius'], 0.025),
        points = [for (final p in _list(m['points'])) [for (final v in _list(p)) _num(v)]],
        base = _num(m['base']),
        height = _num(m['height']),
        colour = m['colour'] as String?,
        opacity = _num(m['opacity'], 1),
        edges = m['edges'] == true,
        asset = m['asset'] as String?,
        bounds = SceneBounds.read(m['bounds']),
        record = m['record'] as String?;

  /// box, cylinder, plane, extrusion, tube, polyline, label, gltf; others are drawn as the geometry's bounds.
  final String prim;
  final String? part;

  /// box: w, h, d; cylinder: diameter, diameter, length along local z; plane: w, h, 0 (facing local +z).
  final Vector3 size, at;
  final double yaw;

  /// tube
  final Vector3 from, to;
  final double radius;

  /// extrusion: [x, z] footprint; polyline: [x, y, z].
  final List<List<double>> points;
  final double base, height;
  final String? colour;
  final double opacity;
  final bool edges;

  /// gltf: the model's file (`sha256:…`) and the box it has there; `size` is as it stands, once turned by `yaw`.
  final String? asset;
  final SceneBounds? bounds;

  /// A part that is a record of its own (a monitor on a desk): picking it selects that record.
  final String? record;
}

class SceneGeometry {
  SceneGeometry(Map<String, Object?> m)
      : parts = [for (final p in _list(m['parts'])) ScenePart(_map(p))],
        bounds = SceneBounds.read(m['bounds']);
  final List<ScenePart> parts;
  final SceneBounds? bounds;
}

/// Where a record was placed, as saved: its room and floor, its point on the plan, the way it faces.
typedef ScenePlacement = ({String? placeUid, String? levelUid, double? x, double? y, double? rotation});

class SceneEntity {
  SceneEntity(Map<String, Object?> m)
      : id = m['id'] as String? ?? '',
        kind = m['kind'] as String? ?? '',
        parent = m['parent'] as String? ?? '',
        record = SceneRecord.read(m['record']),
        layer = m['layer'] as String?,
        t = _v3(_map(m['pose'])['t']) ?? Vector3.zero(),
        yaw = _num(_map(m['pose'])['yaw']),
        q = _map(m['pose'])['q'] is List ? [for (final v in _list(_map(m['pose'])['q'])) _num(v)] : null,
        uncertaintyM = _num(_map(_map(m['pose'])['uncertainty'])['h_m']),
        geometry = {for (final e in _map(m['geometry']).entries) if (e.value is String) e.key: e.value! as String},
        role = m['role'] as String?,
        selectable = _map(m['flags'])['selectable'] != false,
        area = _map(m['flags'])['area'] == true,
        onPlan = m['on_plan'] as String?,
        restricted = _map(m['state'])['restricted'] as String?,
        movable = _list(m['actions']).contains('move') && m['on_plan'] == null,
        placement = _placed(m['placement']);

  /// The same, standing at [t] and facing [yaw], as [placement] says when it was saved so.
  SceneEntity.moved(SceneEntity e, this.t, this.yaw, [ScenePlacement? placement])
      : id = e.id, kind = e.kind, parent = e.parent, record = e.record, layer = e.layer, uncertaintyM = e.uncertaintyM,
        q = e.q == null ? null : _turned(e.q!, yaw - e.yaw), geometry = e.geometry, role = e.role, selectable = e.selectable,
        area = e.area, onPlan = e.onPlan, restricted = e.restricted, movable = e.movable, placement = placement ?? e.placement;

  static List<double> _turned(List<double> q, double by) {
    if (q.length != 4) return q;
    final r = Quaternion.axisAngle(Vector3(0, 1, 0), by) * Quaternion(q[0], q[1], q[2], q[3]);
    return [r.x, r.y, r.z, r.w];
  }

  static ScenePlacement? _placed(Object? o) {
    if (o is! Map) return null;
    final m = _map(o);
    double? n(String k) => m[k] is num ? (m[k]! as num).toDouble() : null;
    return (placeUid: m['place_uid'] as String?, levelUid: m['level_uid'] as String?, x: n('x'), y: n('y'), rotation: n('rotation'));
  }

  final String id, kind, parent;
  final SceneRecord? record;
  final String? layer;
  final Vector3 t;
  final double yaw;
  final List<double>? q;
  final double uncertaintyM;

  /// Its geometry's id by representation (`detailed`, `schematic`).
  final Map<String, String> geometry;
  final String? role;
  final bool selectable;

  /// A room or a zone: chosen only when nothing else is under the finger, since everything stands inside one.
  final bool area;

  /// The plan it is placed on, when not this one.
  final String? onPlan;

  /// Why a room or a zone is not entered freely.
  final String? restricted;

  /// Whether this person may move it on this plan: the server says. One placed on another plan is moved on that one.
  final bool movable;
  final ScenePlacement? placement;
}

class SceneTicket {
  const SceneTicket({required this.entity, required this.at, required this.uid, this.key, this.title});

  /// The entity it is about, and the one it is shown on (the rack a unit is in).
  final String entity, at;
  final String uid;
  final String? key, title;
}

/// A typed link between two records that the plan shows.
class SceneRelation {
  const SceneRelation({required this.from, required this.to, required this.type, this.colour});

  /// Record uids.
  final String from, to;
  final String type;
  final String? colour;
}

class SceneDocument {
  SceneDocument(Map<String, Object?> m)
      : name = _map(m['scene'])['name'] as String?,
        contract = m['contract'] as String? ?? '',
        width = _num(_map(_map(m['frame'])['extent'])['w']),
        depth = _num(_map(_map(m['frame'])['extent'])['d']),
        scaleFrom = _map(_map(m['frame'])['scale'])['from'] as String?,
        metresPerUnit = _num(_map(_map(m['frame'])['scale'])['metres_per_px']),
        layers = [
          for (final l in _list(m['layers']).map(_map))
            (id: l['id'] as String? ?? '', label: l['label'] as String? ?? '', on: l['on'] != false),
        ],
        geometries = {for (final e in _map(m['geometries']).entries) e.key: SceneGeometry(_map(e.value))},
        entities = [for (final e in _list(m['entities'])) SceneEntity(_map(e))],
        records = {for (final e in _map(m['records']).entries) e.key: ?SceneRecord.read(e.value)},
        tickets = [
          for (final t in _list(_map(_map(m['overlays'])['incidents'])['items']).map(_map))
            if (t['uid'] is String)
              SceneTicket(entity: t['entity'] as String? ?? '', at: t['at'] as String? ?? '', uid: t['uid']! as String,
                  key: t['key'] as String?, title: t['title'] as String?),
        ],
        relations = [
          for (final r in _list(_map(_map(m['overlays'])['relations'])['items']).map(_map))
            if (uidOf(r['from'] as String? ?? '') case final from?)
              if (uidOf(r['to'] as String? ?? '') case final to?)
                SceneRelation(from: from, to: to, type: r['type'] as String? ?? '', colour: r['colour'] as String?),
        ],
        anchors = {
          for (final a in _map(_map(_map(m['overlays'])['relations'])['anchors']).entries) ?uidOf(a.key): ?_v3(a.value),
        },
        selected = _map(_map(m['styles'])['selected'])['colour'] as String? ?? '#f59e0b' {
    if (!contract.startsWith('argus.scene/1.')) {
      throw FormatException(tr('This version of the app cannot draw a scene of the kind "{contract}".', {'contract': contract}));
    }
  }

  /// The same with a record, and what it holds, moved.
  SceneDocument._moved(SceneDocument d, SceneEntity e, SceneEntity to, Matrix4 by, Set<String> held)
      : name = d.name, contract = d.contract, width = d.width, depth = d.depth, scaleFrom = d.scaleFrom,
        metresPerUnit = d.metresPerUnit, layers = d.layers, geometries = d.geometries, records = d.records,
        tickets = d.tickets, relations = d.relations, selected = d.selected,
        entities = [for (final x in d.entities) identical(x, e) ? to : x],
        anchors = {for (final a in d.anchors.entries) a.key: held.contains(a.key) ? by.transformed3(a.value) : a.value};

  /// With what [e] is standing as [to] says; [by] takes it there from where it is.
  SceneDocument moved(SceneEntity e, SceneEntity to, Matrix4 by) => SceneDocument._moved(this, e, to, by, heldBy(e.record!.uid).uids);

  /// What moves with a record: the ids of its entity and of all it holds, and their records.
  ({Set<String> ids, Set<String> uids}) heldBy(String uid) {
    final e = byRecord[uid];
    if (e == null) return (ids: const {}, uids: {uid});
    final ids = {e.id}, uids = {uid};
    for (var before = 0; before < ids.length;) {
      before = ids.length;
      for (final x in entities) {
        if (ids.contains(x.parent)) ids.add(x.id);
      }
    }
    for (final x in entities) {
      if (!ids.contains(x.id)) continue;
      if (x.record != null) uids.add(x.record!.uid);
      for (final g in x.geometry.values) {
        uids.addAll([for (final p in geometries[g]?.parts ?? const <ScenePart>[]) ?p.record]);
      }
    }
    return (ids: ids, uids: uids);
  }

  final String? name;
  final String contract;

  /// The plan's extent in metres: x across, z down the drawing.
  final double width, depth;

  /// `map` when the plan is placed on the map; otherwise its scale is not measured.
  final String? scaleFrom;

  /// How many metres one unit of the plan's drawing is.
  final double metresPerUnit;
  final List<({String id, String label, bool on})> layers;
  final Map<String, SceneGeometry> geometries;
  final List<SceneEntity> entities;

  /// Records that are parts of another entity's geometry (a monitor on a desk), by uid.
  final Map<String, SceneRecord> records;
  final List<SceneTicket> tickets;
  final List<SceneRelation> relations;

  /// Where the lines of a record's relations end, by uid.
  final Map<String, Vector3> anchors;

  /// The colour of what is selected.
  final String selected;

  /// The height of the floor the drawing lies on (an upper one: just above its slab).
  late final double floorY = () {
    final base = entities.where((e) => e.kind == 'wall').firstOrNull?.t.y ?? 0;
    return base == 0 ? 0.0 : base + 0.01;
  }();

  late final Map<String, SceneEntity> byRecord = {
    for (final e in entities)
      if (e.record != null) e.record!.uid: e,
  };

  /// The records that can be selected, each once, a desk's monitors too.
  late final List<SceneRecord> selectable = {
    for (final r in records.values) r.uid: r,
    for (final e in entities) if (e.record != null && e.selectable) e.record!.uid: e.record!,
  }.values.toList();

  List<SceneRelation> relationsOf(String uid) => [for (final r in relations) if (r.from == uid || r.to == uid) r];

  /// The layer a record is drawn in: that of what holds it.
  String layerOf(String uid) {
    final byId = {for (final e in entities) e.id: e};
    var e = byRecord[uid];
    for (var n = 0; n < 8 && e != null && byId[e.parent] != null; n++) {
      e = byId[e.parent];
    }
    return e?.layer != null && layers.any((l) => l.id == e!.layer) ? e!.layer! : 'devices';
  }

  /// The record a uid stands for: an entity's own, or a part's.
  SceneRecord? record(String uid) => byRecord[uid]?.record ?? records[uid];

  /// The rack a unit is in, by record uid.
  String? rackOf(String uid) {
    final e = byRecord[uid];
    return e != null && e.kind == 'rack_unit' ? uidOf(e.parent) : null;
  }

  /// The open tickets on a record, and on what it holds (a rack's units).
  List<SceneTicket> ticketsOf(String uid) => [for (final t in tickets) if (uidOf(t.entity) == uid || uidOf(t.at) == uid) t];
}

/// The record uid of an entity id `asset:<uid>`; null for ids that are not records (slabs, pipes).
String? uidOf(String id) => id.startsWith('asset:') ? id.substring(6) : null;
