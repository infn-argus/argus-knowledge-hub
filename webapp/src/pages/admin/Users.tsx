import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ApiError, workspacesApi } from "../../api/client";
import type { AdminUser, UserRemovalPreview } from "../../api/types";
import { askTyped, notify } from "../../lib/dialogs";
import { getActiveProfile } from "../../api/session";
import { SortHeader, useSort } from "../../components/SortableTable";
import { locale, tr } from "../../i18n";

export function AdminUsers() {
  const queryClient = useQueryClient();
  const profile = getActiveProfile();
  const selfUserId = profile?.authType === "oidc" ? profile.id : null;

  const users = useQuery({
    queryKey: ["admin-users"],
    queryFn: workspacesApi.listUsers,
    retry: false, // a 403 here is permanent, not transient — retrying just delays the message
  });

  const [query, setQuery] = useState("");
  const [adminsOnly, setAdminsOnly] = useState(false);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (users.data ?? []).filter((u) => {
      if (adminsOnly && !u.is_admin) return false;
      const text = `${u.email} ${u.name ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [users.data, query, adminsOnly]);
  // Last login newest first; people who never signed in go last whichever the direction.
  const { sorted, sort, toggle } = useSort(
    shown,
    {
      email: (u) => u.email,
      name: (u) => u.name,
      last_login: (u) => (u.last_login_at ? new Date(u.last_login_at) : null),
      admin: (u) => u.is_admin,
    },
    { key: "email", dir: "asc" },
    "admin-users",
  );

  const [removing, setRemoving] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Removing a person (docs/dangerous-actions.md): first what it changes, then their address typed to confirm.
  const removeUser = async (u: AdminUser) => {
    setProblem(null);
    setRemoving(u.id);
    try {
      const p = await workspacesApi.userRemoval(u.id);
      if (p.blocked) { setProblem(p.blocked); return; }
      if (!await askTyped(removalText(p), u.email, tr("their e-mail address"),
                          (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase())) return;
      await workspacesApi.removeUser(u.id, u.email);
      notify(tr("{email} was removed from ARGUS.", { email: u.email }), "info");
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
    } catch (e) {
      setProblem(e instanceof ApiError ? (typeof e.detail === "string" ? e.detail : tr("Could not remove them.")) : tr("Could not remove them."));
    } finally {
      setRemoving(null);
    }
  };

  const setAdminMutation = useMutation({
    mutationFn: ({ userId, isAdmin }: { userId: string; isAdmin: boolean }) =>
      workspacesApi.setUserAdmin(userId, isAdmin),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin-users"] }),
  });

  if (users.isError) {
    const forbidden = users.error instanceof ApiError && users.error.status === 403;
    return (
      <p className="text-sm text-red-600">
        {forbidden ? tr("Admins only.") : tr("Failed to load users.")}
      </p>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold text-slate-900">{tr("Users")}</h1>
      <p className="mt-1 text-sm text-slate-500">
        {tr("Everyone who has signed in at least once. Admins have full rights on every workspace.")}
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tr("Find by name or email…")}
          className="w-80 max-w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <label className="flex items-center gap-1.5 text-sm text-slate-600">
          <input type="checkbox" checked={adminsOnly} onChange={(e) => setAdminsOnly(e.target.checked)} />
          {tr("Admins only")}
        </label>
        {users.data && (
          <span className="text-xs text-slate-500">
            {shown.length === users.data.length ? tr("{n} users", { n: users.data.length }) : tr("{n} of {n2}", { n: shown.length, n2: users.data.length })}
          </span>
        )}
      </div>

      {users.isLoading && <p className="mt-4 text-sm text-slate-500">{tr("Loading…")}</p>}
      {problem && <p role="alert" className="mt-3 text-sm text-red-600">{problem}</p>}

      {users.data && (
        <div className="mt-4 overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <SortHeader label={tr("Email")} column="email" sort={sort} onSort={toggle} />
                <SortHeader label={tr("Name")} column="name" sort={sort} onSort={toggle} />
                <SortHeader label={tr("Last login")} column="last_login" sort={sort} onSort={toggle} time />
                <SortHeader label={tr("Admin")} column="admin" sort={sort} onSort={(k) => toggle(k, "desc")}
                            className="px-4 py-2 text-center" />
                <th className="px-4 py-2"><span className="sr-only">{tr("Remove")}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sorted.map((u) => (
                <tr key={u.id} className={u.removed_at ? "bg-slate-50 text-slate-400" : undefined}>
                  <td className="px-4 py-2 font-medium text-slate-900">
                    <span className={u.removed_at ? "text-slate-400 line-through" : undefined}>{u.email}</span>
                    {u.removed_at && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs font-normal text-slate-600">
                      {tr("removed {value}", { value: new Date(u.removed_at).toLocaleDateString(locale()) })}</span>}
                    {!u.removed_at && u.email_verified === false && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-normal text-amber-800"
                            title={tr("The identity provider did not say this address is verified: groups by e-mail domain do not count it")}>
                        {tr("address not verified")}</span>)}
                  </td>
                  <td className="px-4 py-2 text-slate-500">{u.name ?? "—"}</td>
                  <td className="px-4 py-2 text-slate-500">
                    {u.last_login_at ? new Date(u.last_login_at).toLocaleString(locale()) : "—"}
                  </td>
                  <td className="px-4 py-2 text-center">
                    <input
                      type="checkbox"
                      checked={u.is_admin}
                      disabled={u.id === selfUserId}
                      title={u.id === selfUserId ? tr("You can't remove your own admin rights here") : undefined}
                      onChange={(e) =>
                        setAdminMutation.mutate({ userId: u.id, isAdmin: e.target.checked })
                      }
                    />
                  </td>
                  <td className="px-4 py-2 text-right">
                    {!u.removed_at && u.id !== selfUserId && (
                      <button type="button" disabled={removing === u.id} onClick={() => void removeUser(u)}
                              className="text-xs text-red-600 hover:text-red-800 disabled:opacity-50">
                        {removing === u.id ? "…" : tr("Remove from ARGUS")}</button>
                    )}
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    {users.data.length === 0 ? tr("No users yet.") : tr("Nobody matches.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** What removing this person does, in words, for the first of the two confirmations. */
export function removalText(p: UserRemovalPreview): string {
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const lines = [tr("Remove {email} from ARGUS?", { email: p.user.email }), "", tr("They can no longer sign in, from any identity provider.")];
  if (p.personal_tokens) lines.push(tr("Their {personal_tokens} stop working (MCP included).", { personal_tokens: n(p.personal_tokens, tr("personal token")) }));
  if (p.roles.length) lines.push(tr("Their own roles go, in: {roles}.", { roles: p.roles.join(", ") }));
  if (p.memberships.length) lines.push(tr("Their workspace memberships go, in: {memberships}.", { memberships: p.memberships.join(", ") }));
  if (p.site_administrator_of.length) lines.push(tr("No longer administrator of the sites: {site_administrator_of}.", { site_administrator_of: p.site_administrator_of.join(", ") }));
  if (p.group_administrator_of.length) lines.push(tr("No longer administrator of the groups: {group_administrator_of}.", { group_administrator_of: p.group_administrator_of.join(", ") }));
  if (p.groups_left.length) lines.push(tr("Taken out of the groups: {groups_left}.", { groups_left: p.groups_left.join(", ") }));
  if (p.user.is_admin) lines.push(tr("No longer an administrator of the installation."));
  if (p.open_tickets_count) lines.push(tr("{open_tickets_count} assigned to them left unassigned.", { open_tickets_count: n(p.open_tickets_count, tr("open ticket")) }));
  if (p.activities_count) lines.push(tr("{activities_count} they own or were given left without them.", { activities_count: n(p.activities_count, tr("planned activity"), tr("planned activities")) }));
  lines.push("", tr("What stays: their name on what they did (records, tickets, comments, revisions, approvals)") +
    (p.stays.documents_owned ? tr(", {documents_owned} they own", { documents_owned: n(p.stays.documents_owned, "document") }) : "") +
    (p.stays.robot_tokens_made ? tr(", {robot_tokens_made} they made", { robot_tokens_made: n(p.stays.robot_tokens_made, tr("program token")) }) : "") +
    (p.directory_groups.length ? tr(", their place in the directory groups {directory_groups}", { directory_groups: p.directory_groups.join(", ") }) : "") + ".");
  return lines.join("\n");
}
