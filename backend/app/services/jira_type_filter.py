"""Resolve an explicit object-type allowlist before importing source data."""
def selected_object_type_ids(object_types: list[dict], requested: list[str] | None) -> set[str] | None:
    if requested is None or requested == []:
        return None  # Legacy configurations retain the full-schema behavior.
    if not isinstance(requested, list) or not all(isinstance(s, str) and s.strip() for s in requested):
        raise ValueError("Object types must be a non-empty list of names or #IDs")
    if len(requested) > 100:
        raise ValueError("Select at most 100 object types")
    selected: set[str] = set()
    for value in requested:
        token = value.strip()
        if token.startswith("#"):
            matches = [t for t in object_types if str(t.get("id")) == token[1:]]
        else:
            matches = [t for t in object_types if str(t.get("name", "")).strip().casefold() == token.casefold()]
        if len(matches) != 1:
            reason = "not found" if not matches else "ambiguous; use its #ID"
            raise ValueError(f"Object type {token!r}: {reason}. No objects imported.")
        item = matches[0]
        if item.get("abstractObjectType"):
            raise ValueError(f"Object type {token!r} is abstract. Select a concrete type; descendants are not implicit.")
        selected.add(str(item["id"]))
    return selected


def types_to_define(object_types: list[dict], selected: set[str] | None) -> list[dict]:
    """The object types a run creates as ARGUS types: all of them for a full import; for a selection, the
    selected types and the types above them (so each keeps its place in the tree) — never the rest of the
    Jira schema, which would fill the workspace with empty types."""
    if selected is None:
        return list(object_types)
    by_id = {str(t.get("id")): t for t in object_types}
    keep: set[str] = set()
    for sid in selected:
        cur = by_id.get(sid)
        while cur is not None and str(cur.get("id")) not in keep:
            keep.add(str(cur.get("id")))
            parent = cur.get("parentObjectTypeId")
            cur = by_id.get(str(parent)) if parent is not None else None
    return [t for t in object_types if str(t.get("id")) in keep]
