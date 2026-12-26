import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { assetsApi, schemasApi, workspacesApi } from "../../api/client";
import { useShowKeys } from "../../api/displayPrefs";
import { has, useCapabilities } from "../../api/useCapabilities";
import { useCurrentWorkspaceId } from "../../api/useCurrentWorkspaceId";
import { isLive } from "../../lib/liveRecords";
import { AttributeFilterInput } from "../../components/AttributeFilterInput";
import { activeFilterCount, defaultFilterFor, FilterState, matchesFilters } from "../../components/AttributeFilters";
import {
  BrowsePage, Clip, ColumnSettings, MenuButton, Pager, SearchBox, SelectAll, ToolbarSelect, ViewSwitch,
  useBrowseParams, useColumns, usePage, useSelection,
} from "../../components/browse/Browse";
import { countBy, TypeExplorer, typeFamily } from "../../components/browse/TypeExplorer";
import { ShareSelected } from "../../components/AssetSharing";
import { BulkActionsBar } from "../../components/BulkActionsBar";
import { OwnerBadge } from "../../components/OwnerBadge";
import { ListDate, SortHeader, useSort } from "../../components/SortableTable";
import { effectiveAttributes } from "../../lib/schemaAttributes";
import { useRights } from "../../lib/permissions";

import { AssetSplitView } from "../../components/assets/AssetSplitView";
import { assetDisplayName, assetMatches } from "../../lib/assetPresentation";
import { builtIn, msg, tr } from "../../i18n";

const COLUMNS = [
  { id: "name", label: msg("Name"), required: true },
  { id: "key", label: msg("Key") },
  { id: "type", label: msg("Type"), initial: true },
  { id: "updated", label: msg("Updated"), initial: true },
  { id: "created", label: msg("Created") },
];

/** Assets: the type explorer, the search and filters, the list (or the map), and what can be done with a
 * selection. The filters are in the address, so the map view and a reload keep them. */
export function AssetSearch() {
  const showKeys = useShowKeys();
  const queryClient = useQueryClient();
  const features = useCapabilities();
  const rights = useRights();
  const ws = useCurrentWorkspaceId();
  const { get, set } = useBrowseParams();
  const q = get("q");
  const schemaUid = get("type") || null;
  const showRetired = get("retired") === "1";
  // A workspace at a site (docs/sites.md) sees its site's places with its own records by default.
  const mine = useQuery({ queryKey: ["my-workspaces"], queryFn: workspacesApi.listMine, staleTime: 60_000 });
  const here = (mine.data ?? []).find((w) => w.id === ws);
  const siteId = here?.site_id ?? null;
  const siteName = (mine.data ?? []).find((w) => w.id === siteId)?.name ?? siteId;
  const owner = (get("owner", siteId ? "site" : "own") as "all" | "own" | "shared" | "site");
  const [filters, setFilters] = useState<FilterState>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const selection = useSelection("assets");
  const columns = useColumns("assets", COLUMNS.map((c) => (c.id === "key" ? { ...c, initial: showKeys } : c)));

  const schemas = useQuery({ queryKey: ["schemas"], queryFn: schemasApi.list, staleTime: 60_000 });
  const assets = useQuery({ queryKey: ["assets"], queryFn: () => assetsApi.list() });
  const equipment = has(features, "equipment");
  const noun = equipment ? tr("assets") : tr("records");

  const objectSchemas = useMemo(() => (schemas.data ?? []).filter((s) => s.applies_to === "objects"), [schemas.data]);
  const family = useMemo(() => typeFamily(objectSchemas, schemaUid), [objectSchemas, schemaUid]);
  const schema = objectSchemas.find((s) => s.uid === schemaUid);
  // Table or Details: what the address says, else this person's last choice for this type, else what suits the type.
  const layoutKey = `argus.layout.assets.${schemaUid ?? "all"}`;
  const [remembered, setRemembered] = useState<Record<string, string | null>>({});
  const stored = layoutKey in remembered ? remembered[layoutKey] : readLayout(layoutKey);
  const asked = get("layout");
  const detailsView = asked ? asked !== "table" : stored ? stored === "details" : picturesMatter(schema, objectSchemas);
  const chooseLayout = (id: "details" | "table") => {
    try { localStorage.setItem(layoutKey, id); } catch { /* this visit only */ }
    setRemembered({ ...remembered, [layoutKey]: id });
    set({ layout: id, page: get("page") || null });
  };
  const attrDefs = effectiveAttributes(schema, schemas.data);

  // Beyond the key and the name: labels (QR codes, barcodes, former keys, aliases), serial, inventory number.
  const needle = q.trim();
  const byIdentifier = useQuery({
    queryKey: ["asset-match", needle, showRetired],
    queryFn: () => assetsApi.matching(needle, showRetired),
    enabled: needle.length >= 2,
    staleTime: 30_000,
  });
  const inScope = useMemo(() => (assets.data ?? []).filter((a) => (showRetired ? !a.deleted_at : isLive(a))).filter((a) =>
    ws === null || owner === "all" || (owner === "own" ? a.workspace_id === ws
      : owner === "site" ? a.workspace_id === ws || (!!siteId && a.workspace_id === siteId)
      : a.workspace_id !== ws)), [assets.data, owner, ws, siteId, showRetired]);
  const counts = useMemo(() => countBy(inScope, (a) => a.schema_uid), [inScope]);
  const matched = useMemo(() => {
    const n = needle.toLowerCase();
    return inScope.filter((a) => {
      if (n && !assetMatches(a, n) && !byIdentifier.data?.has(a.uid)) return false;
      if (family && !family.has(a.schema_uid)) return false;
      if (schema && Object.keys(filters).length > 0 && !matchesFilters(a.attributes, filters)) return false;
      return true;
    });
  }, [inScope, needle, family, schema, filters, byIdentifier.data]);
  const { sorted, sort, toggle: sortBy } = useSort(
    matched,
    { name: (a) => assetDisplayName(a), key: (a) => a.key, type: (a) => a.type, created: (a) => a.created_at, updated: (a) => a.updated_at },
    { key: "name", dir: "asc" },
    "assets",
  );
  const paging = usePage(sorted);

  const tools = [
    { to: "/search/advanced?entity=assets", label: tr("Advanced query"), hint: tr("Combine conditions on any field") },
    { to: "/assets/import", label: tr("Import a spreadsheet") },
    ...(equipment && rights.can_create ? [{ to: "/racks/census", label: tr("Survey a rack from photos"),
                                            hint: tr("The units seen on a photo of its front, the rack too") }] : []),
    ...(equipment ? [{ to: "/labels", label: tr("Labels & QR codes") }] : []),
    { to: "/bulk-changes", label: tr("Change many at once"), hint: tr("Change a field on many records") },
    ...(equipment ? [{ to: "/migration/catalogue", label: tr("Map imported records") }] : []),
    ...(has(features, "control_system") ? [{ to: "/control-bindings", label: tr("Channels ↔ hardware") }] : []),
  ];

  return (
    <BrowsePage
      title={equipment ? tr("Assets") : tr("Records")}
      count={assets.data ? matched.length !== inScope.length ? tr("{n} of {total}", { n: matched.length, total: inScope.length }) : `${matched.length}` : undefined}
      storageKey="assets"
      primary={rights.can_create && (
        <Link to={schemaUid ? `/assets/new?schema_uid=${encodeURIComponent(schemaUid)}` : "/assets/new"}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800">
          {equipment ? tr("New asset") : tr("New record")}
        </Link>
      )}
      actions={<MenuButton label={tr("Tools")} items={tools} />}
      explorerLabel={tr("Type")}
      explorerSummary={schema && builtIn(schema.name)}
      explorer={
        <TypeExplorer appliesTo="objects" counts={counts} total={inScope.length} selected={schemaUid}
                      onSelect={(uid) => { set({ type: uid }); setFilters({}); }} allLabel={equipment ? tr("All assets") : tr("All records")} />
      }
      toolbar={
        <>
          <SearchBox value={q} onChange={(v) => set({ q: v })} label={equipment ? tr("Search assets") : tr("Search records")}
                     placeholder={tr("Name, key, label, serial or inventory number…")} />
          {ws !== null && (
            <ToolbarSelect label={tr("Whose records")} value={owner}
                           onChange={(v) => set({ owner: v === (siteId ? "site" : "own") ? null : v })}>
              {siteId && <option value="site">{tr("This workspace + {siteName}'s places", { siteName })}</option>}
              <option value="own">{tr("This workspace")}</option>
              <option value="all">{tr("This workspace + shared")}</option>
              <option value="shared">{tr("Shared with it")}</option>
            </ToolbarSelect>
          )}
          <label className="flex items-center gap-1.5 whitespace-nowrap text-sm text-slate-600">
            <input type="checkbox" checked={showRetired} onChange={(e) => set({ retired: e.target.checked ? "1" : null })} />
            {tr("Show retired")}
          </label>
          <div role="group" aria-label={tr("Asset presentation")} className="flex rounded-md border border-slate-200 bg-white p-0.5">
            {[{ id: "details", label: tr("Details") }, { id: "table", label: tr("Table") }].map((item) => (
              <button key={item.id} type="button" aria-pressed={detailsView === (item.id === "details")}
                onClick={() => chooseLayout(item.id as "details" | "table")}
                className={`rounded px-3 py-1.5 text-sm ${detailsView === (item.id === "details") ? "bg-slate-900 text-white" : "text-slate-600"}`}>
                {item.label}
              </button>
            ))}
          </div>
          {!detailsView && <ColumnSettings columns={columns} />}
          {has(features, "map") && (
            <ViewSwitch views={[
              { label: tr("List"), to: "/assets/search", current: true },
              { label: tr("Map"), to: `/map${schemaUid ? `?types=${encodeURIComponent(schemaUid)}` : ""}`, current: false },
            ]} />
          )}
        </>
      }
    >
      {schema && attrDefs.length > 0 && (
        <div>
          <button type="button" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)}
                  className="text-sm text-slate-600 hover:text-slate-900">
            <span aria-hidden>{advancedOpen ? "▾" : "▸"}</span> {tr("Filter by {name} fields", { name: builtIn(schema.name) })}
            {activeFilterCount(filters) > 0 && (
              <span className="ml-1 rounded-full bg-slate-900 px-1.5 py-0.5 text-xs text-white">{activeFilterCount(filters)}</span>
            )}
          </button>
          {advancedOpen && (
            <div className="mt-2 grid gap-2 rounded-md border border-slate-200 bg-white p-3 md:grid-cols-2">
              {attrDefs.map((attr) => {
                const key = attr.key ?? attr.name;
                return (
                  <div key={key} className="flex min-w-0 items-center gap-2">
                    <span className="w-32 shrink-0 truncate text-xs font-medium text-slate-600" title={builtIn(attr.name)}>{builtIn(attr.name)}</span>
                    <AttributeFilterInput attribute={attr} value={filters[key] ?? defaultFilterFor(attr)}
                                          onChange={(v) => setFilters((prev) => ({ ...prev, [key]: v }))} />
                  </div>
                );
              })}
              {activeFilterCount(filters) > 0 && (
                <button type="button" onClick={() => setFilters({})} className="text-left text-xs text-slate-500 hover:text-slate-800">
                  {tr("Clear field filters")}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <BulkActionsBar
        selected={selection.selected}
        kind="asset_uids"
        label={noun}
        canTransfer={rights.can_create}
        bulkDelete={rights.can_delete ? assetsApi.bulkDelete : undefined}
        onStarted={() => { queryClient.invalidateQueries({ queryKey: ["assets"] }); selection.clear(); }}
        onClear={selection.clear}
        extra={rights.can_modify ? <ShareSelected selected={selection.selected} onDone={selection.clear} /> : undefined}
      />

      {assets.isLoading && <p className="text-sm text-slate-500">{tr("Loading…")}</p>}
      {assets.isError && <p className="text-sm text-rose-700">{equipment ? tr("The assets could not be loaded.") : tr("The records could not be loaded.")}</p>}
      {assets.data && detailsView && <AssetSplitView rows={paging.rows} allAssets={assets.data}
        scope={JSON.stringify([schemaUid, q, owner, showRetired, filters, paging.rows.map((a) => a.uid)])}
        canModify={rights.can_modify} canComment={rights.can_create} workspaceId={ws} />}
      {assets.data && !detailsView && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full table-fixed text-sm">
            <caption className="sr-only">{tr("{noun}, sorted by {key}", { noun, key: tr(COLUMNS.find((c) => c.id === sort.key)?.label ?? sort.key) })}</caption>
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="w-10 px-3 py-2"><SelectAll rows={paging.rows.map((a) => a.uid)} selection={selection} noun={noun} /></th>
                <SortHeader label={tr("Name")} column="name" sort={sort} onSort={sortBy} className="px-3 py-2" />
                {columns.show("key") && <SortHeader label={tr("Key")} column="key" sort={sort} onSort={sortBy} className="hidden w-44 px-3 py-2 lg:table-cell" />}
                {columns.show("type") && <SortHeader label={tr("Type")} column="type" sort={sort} onSort={sortBy} className="hidden w-48 px-3 py-2 sm:table-cell" />}
                {columns.show("updated") && <SortHeader label={tr("Updated")} column="updated" sort={sort} onSort={sortBy} time className="hidden w-32 px-3 py-2 md:table-cell" />}
                {columns.show("created") && <SortHeader label={tr("Created")} column="created" sort={sort} onSort={sortBy} time className="hidden w-32 px-3 py-2 md:table-cell" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paging.rows.map((a) => (
                <tr key={a.uid} className={selection.selected.has(a.uid) ? "bg-sky-50" : "hover:bg-slate-50"}>
                  <td className="px-3 py-2">
                    <input type="checkbox" checked={selection.selected.has(a.uid)} onChange={() => selection.toggle(a.uid)}
                           aria-label={tr("Select {name}", { name: a.name })} />
                  </td>
                  <td className="min-w-0 px-3 py-2">
                    <Link to={`/assets/${a.uid}`} className="block truncate font-medium text-slate-900 hover:underline" title={a.name}>
                      {assetDisplayName(a)}
                      {!isLive(a) && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs font-medium text-slate-700">{a.record_status}</span>}
                    </Link>
                    {assetDisplayName(a) !== a.name && <Clip className="text-xs text-slate-500">{tr("Source: {name}", { name: a.name })}</Clip>}
                    {/* What the hidden columns would say, on a narrow screen. */}
                    <Clip className="text-xs text-slate-500 sm:hidden" title={`${builtIn(a.type)} · ${a.key}`}>{builtIn(a.type)} · {a.key}</Clip>
                    {showKeys && !columns.show("key") && <Clip className="hidden font-mono text-xs text-slate-400 sm:block">{a.key}</Clip>}
                  </td>
                  {columns.show("key") && <td className="hidden px-3 py-2 font-mono text-xs text-slate-500 lg:table-cell"><Clip>{a.key}</Clip></td>}
                  {columns.show("type") && (
                    <td className="hidden px-3 py-2 text-slate-600 sm:table-cell">
                      <span className="flex min-w-0 items-center gap-1"><Clip>{builtIn(a.type)}</Clip><OwnerBadge workspaceId={a.workspace_id} /></span>
                    </td>
                  )}
                  {columns.show("updated") && <td className="hidden whitespace-nowrap px-3 py-2 text-slate-500 md:table-cell"><ListDate value={a.updated_at} /></td>}
                  {columns.show("created") && <td className="hidden whitespace-nowrap px-3 py-2 text-slate-500 md:table-cell"><ListDate value={a.created_at} /></td>}
                </tr>
              ))}
              {paging.rows.length === 0 && (
                <tr><td colSpan={1 + columns.count} className="px-4 py-8 text-center text-slate-400">{equipment ? tr("No asset matches.") : tr("No record matches.")}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {assets.data && <Pager paging={paging} noun={noun} />}
    </BrowsePage>
  );
}

/** Types whose records are best seen with their picture: cameras, and places (buildings, rooms, racks…). */
const PICTURE_TYPES = new Set(["Camera", "Location", "Rack"]);

/** Whether a type, or a type it descends from, is one of PICTURE_TYPES: then the list starts in Details. */
export function picturesMatter(schema: { name: string; parent_schema_uid?: string | null } | undefined,
                               schemas: { uid: string; name: string; parent_schema_uid?: string | null }[]): boolean {
  const byUid = new Map(schemas.map((s) => [s.uid, s]));
  const seen = new Set<string>();
  for (let s = schema; s; s = s.parent_schema_uid ? byUid.get(s.parent_schema_uid) : undefined) {
    if (PICTURE_TYPES.has(s.name)) return true;
    if (!s.parent_schema_uid || seen.has(s.parent_schema_uid)) break;
    seen.add(s.parent_schema_uid);
  }
  return false;
}

function readLayout(key: string): string | null {
  try {
    const v = localStorage.getItem(key);
    return v === "table" || v === "details" ? v : null;
  } catch {
    return null;
  }
}
