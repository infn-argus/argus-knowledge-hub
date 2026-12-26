import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { directoryApi, workspacesApi } from "../api/client";
import { has, useCapabilities } from "../api/useCapabilities";
import { useCurrentWorkspaceId } from "../api/useCurrentWorkspaceId";
import { tr } from "../i18n";

/** One page of the settings. `hint`: what it is for, in a line; `was`: the names it had (and has in the guide of an
 *  older version, or in people's heads), found by the search though not shown. */
export interface Setting { to: string; label: string; hint?: string; was?: string }
/** Who a group of settings applies to: this workspace, a site and its facilities, everyone, or the groups one runs. */
export type Scope = "workspace" | "site" | "installation" | "groups";
export interface SettingsGroup { key: string; title: string; scope: Scope; note?: string; items: Setting[] }

/** Every page of the settings the person has, in one list: the Settings page shows it, and the column beside each of
 *  its pages. They used to be in two menus, "Workspace settings" and "Administration", and one had to know which. */
export function useSettings(): { groups: SettingsGroup[]; workspace: { id: string; name: string } | null; ready: boolean } {
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me });
  const current = useCurrentWorkspaceId();
  const features = useCapabilities();
  const mine = useQuery({ queryKey: ["my-workspaces"], queryFn: workspacesApi.listMine });
  const managed = useQuery({ queryKey: ["groups", "mine"], queryFn: directoryApi.myGroups, enabled: me.data?.auth_type === "oidc" });
  const location = useLocation();
  const groups: SettingsGroup[] = [];

  if (current) {
    const w = (path: string) => `/workspaces/${current}/${path}`;
    groups.push(
      { key: "people", title: tr("People"), scope: "workspace", items: [
        { to: w("access"), label: tr("Access"), hint: tr("Who may read, change and approve") },
        { to: w("groups"), label: tr("Groups"), hint: tr("People who get the same access together") },
        { to: w("access-reviews"), label: tr("Access check"), hint: tr("Confirm now and then who still needs access"), was: "access reviews revisione degli accessi" },
        // Rights given one person at a time, before roles and groups: kept for what still uses them.
        { to: w("members"), label: tr("Permissions by area (advanced)"), hint: tr("Rights given to one person, one area at a time"), was: "area permissions members membri" },
        { to: "/admin/service-authorizations", label: tr("Help centre destinations"), hint: tr("Which requests may arrive in the workspaces you manage"), was: "service authorizations" },
      ] },
      { key: "records", title: tr("What we record"), scope: "workspace", items: [
        { to: "/catalogue/types", label: tr("Types"), hint: tr("Kinds of asset, ticket and document, and their fields"), was: "type catalogue object types catalogo dei tipi oggetti" },
        { to: w("packages"), label: tr("Ready-made sets of types"), hint: tr("Add the types for vacuum, IT, contracts… in one go"), was: "packages pacchetti" },
        { to: "/catalogue/models", label: tr("Product models and makers"), hint: tr("Shared by every workspace"), was: "product catalogue vendors catalogo dei prodotti fornitori" },
        { to: "/global-values", label: tr("Shared lists"), hint: tr("The choices of a field: states, priorities…"), was: "global values valori globali" },
        { to: "/tickets/workflows", label: tr("Steps of a ticket"), hint: tr("From new to closed, for each kind of ticket"), was: "ticket workflows flussi" },
        { to: w("keys"), label: tr("Numbering"), hint: tr("How records are numbered"), was: "keys chiavi" },
        ...(has(features, "equipment") ? [{ to: "/catalogue/equipment-classes", label: tr("Equipment classes"), hint: tr("For equipment that has no type of its own") }] : []),
        { to: w("icons"), label: tr("Icons"), hint: tr("Pictures for the types"), was: "icon library raccolta di icone" },
      ] },
      { key: "exchange", title: tr("Bring in and send out"), scope: "workspace", items: [
        { to: w("imports"), label: tr("Imports"), hint: tr("From Jira, GLPI, a repository, files"), was: "integrations migration integrazioni migrazione" },
        { to: w("transfer"), label: tr("Move to another workspace"), hint: tr("Copy or move types and their records"), was: "transfer trasferimento" },
        { to: w("robot-tokens"), label: tr("Access for programs"), hint: tr("Tokens for machines and scripts"), was: "robot tokens api token per robot programmi" },
      ] },
      { key: "ai", title: tr("Artificial intelligence"), scope: "workspace", items: [
        { to: w("ai"), label: tr("AI service"), hint: tr("The model that answers, and what it may read"), was: "ai endpoint llm model" },
      ] },
      { key: "health", title: tr("Health and space"), scope: "workspace", items: [
        { to: w("integrity"), label: tr("Data check"), hint: tr("Find and mend broken links"), was: "data integrity integrità dei dati" },
        { to: w("storage"), label: tr("Space used"), hint: tr("Files, and what takes most room"), was: "storage spazio di archiviazione" },
        { to: w("quotas"), label: tr("Limits"), hint: tr("How much this workspace may hold and use"), was: "quotas quote" },
      ] },
    );
  }

  // The site of the current workspace (itself, if it is one) for an administrator of the installation, every site they
  // were named for to a site administrator, and the one whose page is open.
  const here = mine.data?.find((x) => x.id === current);
  const currentSite = here?.role === "site" ? here.id : here?.site_id ?? null;
  const openSite = location.pathname.match(/^\/sites\/([^/]+)/)?.[1] ?? null;
  for (const s of me.data?.administered_sites ?? []) {
    if (me.data?.is_admin && s.id !== currentSite && s.id !== openSite) continue;
    groups.push({ key: `site-${s.id}`, title: tr("Site {name}", { name: s.name }), scope: "site", note: tr("Every facility at this site"), items: [
      { to: `/sites/${s.id}/administrators`, label: tr("Administrators") },
      { to: `/sites/${s.id}/group-access`, label: tr("Site-wide group access") },
      { to: `/sites/${s.id}/facilities`, label: tr("Facilities") },
      { to: `/sites/${s.id}/service-desk`, label: tr("Help centre") },
    ] });
  }

  const catalogue = { to: "/admin/catalogue", label: tr("Catalogue") };
  const installation: Setting[] = me.data?.is_admin ? [
    { to: "/admin/workspaces", label: tr("Workspaces") },
    { to: "/admin/users", label: tr("Users") },
    { to: "/admin/packages", label: tr("Packages (all workspaces)") },
    catalogue,
    { to: "/admin/ai", label: tr("AI settings") },
    { to: "/admin/tokens", label: tr("All tokens") },
    { to: "/admin/portability", label: tr("Portability") },
    { to: "/admin/type-migrations", label: tr("Type migrations") },
    { to: "/admin/statistics", label: tr("Statistics") },
    { to: "/admin/storage", label: tr("Space used"), was: "storage" },
    { to: "/admin/quotas", label: tr("Limits"), was: "quotas quote" },
    { to: "/admin/ask-evaluation", label: tr("Ask evaluation") },
    { to: "/admin/settings", label: tr("General settings") },
  ] : me.data?.catalogue_maintainer ? [catalogue] : [];
  if (installation.length) {
    groups.push({ key: "installation", title: tr("Whole installation"), scope: "installation", note: tr("Applies to every workspace"), items: installation });
  }
  if (managed.data?.length) {
    groups.push({ key: "groups", title: tr("Groups you administer"), scope: "groups", items: [{ to: "/admin/my-groups", label: tr("My groups") }] });
  }
  return { groups, workspace: current ? { id: current, name: here?.name ?? current } : null, ready: !me.isLoading };
}

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** The settings a search finds: every word written is in the name, what it is for, or a name it had. */
export function findSettings(groups: SettingsGroup[], text: string): SettingsGroup[] {
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (!words.length) return groups;
  return groups.map((g) => ({ ...g, items: g.items.filter((i) => {
    const said = plain(`${i.label} ${i.hint ?? ""} ${i.was ?? ""} ${g.title}`);
    return words.every((x) => said.includes(x));
  }) })).filter((g) => g.items.length);
}
