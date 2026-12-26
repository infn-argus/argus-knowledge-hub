import { ask } from "../../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, directoryApi, membersApi, rolesApi, sitesApi, workspacesApi } from "../../api/client";
import { Role } from "../../api/types";
import { WhoHasAccess } from "./WhoHasAccess";
import { builtIn, locale, msg, roleName, Tr, tr, trn, word } from "../../i18n";

const RESOURCE_LABELS: [string, string][] = [
  ["objects", msg("Assets & types")],
  ["tickets", msg("Tickets")],
  ["documents", msg("Documents")],
  ["workspace", msg("Workspace")],
];

function PermissionSummary({ role }: { role: Role }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
      {RESOURCE_LABELS.map(([key, label]) => {
        const actions = role.permissions[key];
        if (!actions?.length) return null;
        return (
          <span key={key}>
            <span className="text-slate-400">{tr(label)}:</span> {actions.map(word).join(", ")}
          </span>
        );
      })}
    </div>
  );
}

export function WorkspaceAccess() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const queryClient = useQueryClient();
  const [subjectType, setSubjectType] = useState<"user" | "group">("group");
  const [subjectId, setSubjectId] = useState("");
  const [roleId, setRoleId] = useState("viewer");
  const [showRoles, setShowRoles] = useState(false);

  const bindings = useQuery({
    queryKey: ["bindings", workspaceId],
    queryFn: () => rolesApi.listBindings(workspaceId!),
    enabled: !!workspaceId,
    retry: false, // a 403 here is permanent, not transient
  });
  const roles = useQuery({ queryKey: ["roles"], queryFn: rolesApi.list });
  const groups = useQuery({ queryKey: ["groups"], queryFn: () => directoryApi.groups() });
  const directory = useQuery({ queryKey: ["directory-status"], queryFn: directoryApi.status });
  const mine = useQuery({ queryKey: ["my-workspaces"], queryFn: workspacesApi.listMine });
  const isSite = mine.data?.find((w) => w.id === workspaceId)?.role === "site";
  const people = useQuery({
    queryKey: ["member-directory", workspaceId],
    queryFn: membersApi.directory,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      rolesApi.createBinding(workspaceId!, { subject_type: subjectType, subject_id: subjectId, role_id: roleId }),
    onSuccess: () => {
      setSubjectId("");
      queryClient.invalidateQueries({ queryKey: ["bindings", workspaceId] });
      queryClient.invalidateQueries({ queryKey: ["who-has-access", workspaceId] });
      queryClient.invalidateQueries({ queryKey: ["member-directory", workspaceId] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (bindingId: number) => rolesApi.deleteBinding(workspaceId!, bindingId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bindings", workspaceId] });
      queryClient.invalidateQueries({ queryKey: ["who-has-access", workspaceId] });
      queryClient.invalidateQueries({ queryKey: ["member-directory", workspaceId] });
    },
  });

  const syncMutation = useMutation({
    mutationFn: directoryApi.sync,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      queryClient.invalidateQueries({ queryKey: ["directory-status"] });
    },
  });

  if (bindings.isError) {
    const forbidden = bindings.error instanceof ApiError && bindings.error.status === 403;
    return (
      <p className="text-sm text-red-600">
        {forbidden
          ? tr("You don't have permission to manage access to this workspace.")
          : tr("Failed to load access.")}
      </p>
    );
  }

  const subjectOptions =
    subjectType === "group"
      ? (groups.data ?? []).filter((g) => g.active).map((g) => ({
          id: g.uid,
          label: `${g.name} · ${g.member_count ? trn(g.member_count, "{n} member", "{n} members") : tr("empty")}`,
        }))
      : (people.data ?? []).map((p) => ({ id: p.user_id, label: p.name || p.email }));

  return (
    <div>
      <h1 className="text-2xl font-semibold text-slate-900">{tr("Access")}</h1>
      <p className="mt-1 text-sm text-slate-500">
        <Tr text={"Grant a role to a person or to a whole group. Granting a group is how a service gets access in one go: anyone who joins it later inherits the same rights. <a>Area permissions</a> given to one person add to these roles: a person can do whatever either allows. Every grant is re-certified in a signed <r>access check</r>."}
            tags={{ a: (c) => <Link to={`/workspaces/${workspaceId}/members`} className="text-indigo-600 hover:underline">{c}</Link>,
                    r: (c) => <Link to={`/workspaces/${workspaceId}/access-reviews`} className="text-indigo-600 hover:underline">{c}</Link> }} />
      </p>

      {directory.data?.is_test_data && (directory.data.example_groups > 0 || directory.data.example_people > 0) && (
        <div className="mt-4 rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <Tr text="<b>Example directory.</b> No LDAP is configured, so ARGUS carries a built-in directory of fictional people and groups ({groups} groups, {people} people) for trying things out: granting them access is safe but meaningless, as they can't sign in. Groups made here and the people invited or signed in are real, and so is their access."
              values={{ groups: directory.data.example_groups, people: directory.data.example_people }} tags={{ b: (c) => <strong>{c}</strong> }} />
        </div>
      )}

      <WhoHasAccess workspaceId={workspaceId!} />

      <div className="mt-6 rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">{tr("Granted roles")}</h2>
          <button
            onClick={() => setShowRoles((v) => !v)}
            className="text-xs text-indigo-600 hover:text-indigo-800"
          >
            {showRoles ? tr("Hide") : tr("What do the roles mean?")}
          </button>
        </div>

        {showRoles && (
          <div className="space-y-2 border-b border-slate-100 bg-slate-50 px-4 py-3">
            {roles.data?.map((role) => (
              <div key={role.id}>
                <p className="text-sm font-medium text-slate-900">
                  {roleName(role.name)}
                  <span className="ml-2 font-normal text-slate-500">{builtIn(role.description ?? "")}</span>
                </p>
                <PermissionSummary role={role} />
              </div>
            ))}
          </div>
        )}

        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-2">{tr("Who")}</th>
              <th className="px-4 py-2">{tr("Type")}</th>
              <th className="px-4 py-2">{tr("Role")}</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {bindings.data?.map((b) => (
              <tr key={b.id} className="hover:bg-slate-50">
                <td className="px-4 py-2 font-medium text-slate-900">
                  {b.subject_label}
                  {!b.subject_active && (
                    <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500">
                      {tr("inactive")}
                    </span>
                  )}
                  {b.subject_pending && (
                    <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-700"
                          title={tr("Added by e-mail: the access waits for their first sign-in with that address")}>
                      {tr("not signed in yet")}
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 text-slate-500">{b.subject_type === "group" ? tr("Group") : tr("Person")}</td>
                <td className="px-4 py-2 text-slate-700">{roleName(b.role_name)}</td>
                <td className="px-4 py-2 text-right">
                  <button
                    onClick={async () => {
                      if (await ask(tr("Remove {role_name} from {subject_label}?", { role_name: roleName(b.role_name), subject_label: b.subject_label }), { danger: true })) {
                        deleteMutation.mutate(b.id);
                      }
                    }}
                    className="text-xs text-red-500 hover:text-red-700"
                  >
                    {tr("Remove")}
                  </button>
                </td>
              </tr>
            ))}
            {bindings.data?.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                  {tr("No roles granted yet.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {deleteMutation.isError && (
          <p className="border-t border-slate-100 px-4 py-2 text-sm text-red-600">
            {(deleteMutation.error as ApiError)?.detail ?? tr("Could not remove that role.")}
          </p>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (subjectId) createMutation.mutate();
          }}
          className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-3"
        >
          <select
            value={subjectType}
            onChange={(e) => {
              setSubjectType(e.target.value as "user" | "group");
              setSubjectId("");
            }}
            className="rounded border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="group">{tr("Group")}</option>
            <option value="user">{tr("Person")}</option>
          </select>
          <select
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
            required
            className="min-w-64 flex-1 rounded border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">
              {subjectType === "group" ? tr("Choose a group…") : tr("Choose a person…")}
            </option>
            {subjectOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            value={roleId}
            onChange={(e) => setRoleId(e.target.value)}
            className="rounded border border-slate-300 px-2 py-1.5 text-sm"
          >
            {roles.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {roleName(r.name)}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={createMutation.isPending || !subjectId}
            className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {tr("Grant")}
          </button>
        </form>
        {createMutation.isError && (
          <p className="px-4 pb-3 text-sm text-red-600">
            {(createMutation.error as ApiError)?.detail ?? tr("Could not grant that role.")}
          </p>
        )}
        {subjectType === "group" && subjectOptions.length === 0 && (
          <p className="px-4 pb-3 text-sm text-slate-500">
            {tr("No groups yet — invite people into a new group below, or run a directory sync.")}
          </p>
        )}
      </div>

      <Invite workspaceId={workspaceId!} roles={roles.data ?? []} onDone={() => {
        queryClient.invalidateQueries({ queryKey: ["bindings", workspaceId] });
        queryClient.invalidateQueries({ queryKey: ["who-has-access", workspaceId] });
        queryClient.invalidateQueries({ queryKey: ["member-directory", workspaceId] });
        queryClient.invalidateQueries({ queryKey: ["groups"] });   // an invitation can make a new group
        queryClient.invalidateQueries({ queryKey: ["directory-status"] });
      }} />

      {isSite && (
        <div className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <Tr text="This workspace is a site. Who administers it, and the roles its groups have at every facility here, are under <b>Site</b> in the sidebar: <a>administrators</a>, <g>site-wide group access</g>."
              tags={{ b: (c) => <span className="font-semibold">{c}</span>,
                      a: (c) => <Link to={`/sites/${workspaceId}/administrators`} className="font-medium underline">{c}</Link>,
                      g: (c) => <Link to={`/sites/${workspaceId}/group-access`} className="font-medium underline">{c}</Link> }} />
        </div>
      )}
      {!isSite && <InheritedGrants workspaceId={workspaceId!} />}
      <AccessChanges workspaceId={workspaceId!} />

      <div className="mt-6 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{tr("Directory")}</h2>
            <p className="mt-1 text-sm text-slate-500">
              {tr("Source")}: <span className="font-medium text-slate-700">{directory.data?.provider ?? "…"}</span>
              {" · "}
              {trn(directory.data?.active_groups ?? 0, "{n} group", "{n} groups")}, {trn(directory.data?.users ?? 0, "{n} person", "{n} people")}
              {directory.data?.last_synced_at && (
                <> {tr("· last synced {value}", { value: new Date(directory.data.last_synced_at).toLocaleString(locale()) })}</>
              )}
            </p>
          </div>
          <button
            onClick={() => syncMutation.mutate()}
            disabled={syncMutation.isPending}
            className="shrink-0 rounded border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {syncMutation.isPending ? tr("Syncing…") : tr("Sync now")}
          </button>
        </div>
        {syncMutation.isError && (
          <p className="mt-2 text-sm text-red-600">
            {(syncMutation.error as ApiError)?.status === 403
              ? tr("Only an instance admin can run a directory sync.")
              : ((syncMutation.error as ApiError)?.detail ?? tr("Sync failed."))}
          </p>
        )}
        {syncMutation.isSuccess && (
          <p className="mt-2 text-sm text-green-700">
            {tr("Synced: {groups} groups added, {people} people added, {gone} deactivated.", {
              groups: String(syncMutation.data.groups_created ?? 0), people: String(syncMutation.data.users_created ?? 0),
              gone: String(syncMutation.data.users_deactivated ?? 0) })}
          </p>
        )}

        {(groups.data?.length ?? 0) > 0 && (
          <table className="mt-4 w-full text-sm">
            <thead className="text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">{tr("Group")}</th>
                <th className="py-1">{tr("Source")}</th>
                <th className="py-1 text-right">{tr("Members")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {groups.data?.map((g) => (
                <tr key={g.uid}>
                  <td className="py-1.5">
                    <span className="text-slate-900">{g.name}</span>
                    {g.description && (
                      <span className="ml-2 text-xs text-slate-400">{g.description}</span>
                    )}
                  </td>
                  <td className="py-1.5 text-slate-500">{g.source}</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-500">
                    {g.member_count}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}


export function SiteAdministrators({ siteId, heading = true }: { siteId: string; heading?: boolean }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const admins = useQuery({ queryKey: ["site-administrators", siteId], queryFn: () => sitesApi.administrators(siteId) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["site-administrators", siteId] });
                        void qc.invalidateQueries({ queryKey: ["my-workspaces"] }); };
  const add = useMutation({ mutationFn: () => sitesApi.addAdministrator(siteId, email),
    onSuccess: () => { setEmail(""); refresh(); } });
  const remove = useMutation({ mutationFn: (userId: string) => sitesApi.removeAdministrator(siteId, userId),
    onSuccess: refresh });
  return <section className="mt-6 rounded-lg border border-slate-200 bg-white p-4">
    {heading && <><h2 className="text-sm font-semibold text-slate-900">{tr("Site administrators")}</h2>
    <p className="mt-1 text-sm text-slate-500">{tr("These people can manage access to this site and every workspace currently at it. They can grant roles to people and groups.")}</p></>}
    <ul className="mt-3 divide-y divide-slate-100 text-sm">
      {(admins.data ?? []).map((a) => <li key={a.user_id} className="flex justify-between gap-3 py-2">
        <span>{a.name || a.email} {a.name && <span className="text-slate-500">{a.email}</span>}</span>
        <button type="button" onClick={() => remove.mutate(a.user_id)} className="text-xs text-red-600">{tr("Remove")}</button>
      </li>)}
      {admins.data?.length === 0 && <li className="py-2 text-slate-500">{tr("No site administrator assigned.")}</li>}
    </ul>
    <form onSubmit={(e) => { e.preventDefault(); if (email.trim()) add.mutate(); }} className="mt-3 flex flex-wrap gap-2">
      <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
             aria-label={tr("Site administrator email")} placeholder={tr("Administrator email")}
             className="min-w-48 flex-1 rounded border border-slate-300 px-2 py-1.5 text-sm" />
      <button type="submit" disabled={add.isPending} className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white">{tr("Add administrator")}</button>
    </form>
    {(add.error || remove.error) && <p className="mt-2 text-sm text-red-600">
      {((add.error || remove.error) as ApiError)?.detail ?? tr("Could not update site administrators.")}</p>}
  </section>;
}


/** People given a role here by their e-mail address, before they have ever signed in. */
function Invite({ workspaceId, roles, onDone }: { workspaceId: string; roles: { id: string; name: string }[]; onDone: () => void }) {
  const [emails, setEmails] = useState("");
  const [roleId, setRoleId] = useState("viewer");
  const [sendEmail, setSendEmail] = useState(true);
  const [message, setMessage] = useState("");
  // "" each person gets the role; a group's uid, or NEW for a new group: they join it, and the group gets the role.
  const [into, setInto] = useState("");
  const [newGroup, setNewGroup] = useState("");
  const groups = useQuery({ queryKey: ["groups"], queryFn: () => directoryApi.groups() });
  const local = (groups.data ?? []).filter((g) => g.source === "local" && g.active);
  const invite = useMutation({
    mutationFn: () => rolesApi.invite(workspaceId, {
      emails, role_id: roleId, send_email: sendEmail, ...(message.trim() ? { message } : {}),
      ...(into === "NEW" ? { new_group: newGroup } : into ? { group_uid: into } : {}),
    }),
    onSuccess: () => {
      setEmails("");
      onDone();
    },
  });
  const out = invite.data;
  return (
    <div className="mt-6 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{tr("Invite by e-mail")}</h2>
      <p className="mt-1 text-sm text-slate-500">
        {tr("Give people a role here before they have ever signed in. Their first sign-in with the same address claims it. A different address does not, so use the one they sign in with (for INFN AAI, the address AAI gives them).")}
      </p>
      <form onSubmit={(e) => { e.preventDefault(); if (emails.trim()) invite.mutate(); }} className="mt-3 space-y-2">
        <textarea value={emails} onChange={(e) => setEmails(e.target.value)} rows={3} required
                  aria-label={tr("E-mail addresses")}
                  placeholder={tr("name.surname@infn.it, another@lnf.infn.it — one or more, separated by commas or new lines")}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm" />
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label>{tr("Role")}{" "}
            <select value={roleId} onChange={(e) => setRoleId(e.target.value)} className="rounded border border-slate-300 px-2 py-1">
              {roles.map((r) => <option key={r.id} value={r.id}>{roleName(r.name)}</option>)}
            </select>
          </label>
          <label title={tr("Into a group: they join it, and the group (not each person) gets the role here, so whoever joins it later has it too")}>
            {tr("Given to")}{" "}
            <select value={into} onChange={(e) => setInto(e.target.value)} className="rounded border border-slate-300 px-2 py-1">
              <option value="">{tr("each person")}</option>
              {local.map((g) => <option key={g.uid} value={g.uid}>{tr("the group {name}", { name: g.name })}</option>)}
              <option value="NEW">{tr("a new group…")}</option>
            </select>
          </label>
          {into === "NEW" && (
            <input value={newGroup} onChange={(e) => setNewGroup(e.target.value)} required placeholder={tr("Group name")}
                   aria-label={tr("New group name")} className="w-44 rounded border border-slate-300 px-2 py-1" />
          )}
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
            {tr("send an invitation e-mail")}
          </label>
          <button type="submit" disabled={invite.isPending || !emails.trim()}
                  className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">
            {invite.isPending ? tr("Inviting…") : tr("Invite")}
          </button>
        </div>
        {sendEmail && (
          <input value={message} onChange={(e) => setMessage(e.target.value)} aria-label={tr("A line for the e-mail")}
                 placeholder={tr("A line for the e-mail (optional)")}
                 className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm" />
        )}
      </form>
      {invite.isError && (
        <p className="mt-2 text-sm text-red-600">{(invite.error as ApiError)?.detail ?? tr("Could not invite them.")}</p>
      )}
      {out && (
        <ul className="mt-3 space-y-1 text-sm">
          {out.group_name && (
            <li className="text-slate-700">
              {!out.role_name ? <Tr text="Group <b>{group}</b>" values={{ group: out.group_name }} tags={{ b: (c) => <span className="font-medium">{c}</span> }} />
                : out.group_granted
                  ? <Tr text="Group <b>{group}</b> now has {role} here" values={{ group: out.group_name, role: roleName(out.role_name) }} tags={{ b: (c) => <span className="font-medium">{c}</span> }} />
                  : <Tr text="Group <b>{group}</b> already had {role} here" values={{ group: out.group_name, role: roleName(out.role_name) }} tags={{ b: (c) => <span className="font-medium">{c}</span> }} />}
            </li>
          )}
          {out.people.map((p) => (
            <li key={p.email}>
              <span className="font-medium">{p.email}</span>{" "}
              <span className="text-slate-600">
                {p.added ? tr("added") : tr("already known")}
                {out.group_name
                  ? (p.joined ? " · " + tr("joined {group_name}", { group_name: out.group_name }) : " · " + tr("already in {group_name}", { group_name: out.group_name }))
                  : (p.granted ? " · " + tr("{role_name} granted", { role_name: roleName(out.role_name ?? "") }) : " · " + tr("already {role_name}", { role_name: roleName(out.role_name ?? "") }))}
                {p.emailed ? " · " + tr("e-mailed") : ""}
                {!p.signed_in ? " · " + tr("waiting for their first sign-in") : ""}
              </span>
              {p.error && <span className="text-amber-700"> {tr("· e-mail not sent: {error}", { error: p.error })}</span>}
            </li>
          ))}
          {out.not_addresses.length > 0 && (
            <li className="text-red-600">{tr("Not e-mail addresses, left out: {not_addresses}", { not_addresses: out.not_addresses.join(", ") })}</li>
          )}
        </ul>
      )}
    </div>
  );
}


/** Roles groups have once for this site, in it and in every facility at it now or later (issue #26). */
export function SiteWideGroupAccess({ siteId, heading = true }: { siteId: string; heading?: boolean }) {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ["site-group-grants", siteId], queryFn: () => sitesApi.groupGrants(siteId), retry: false });
  const groups = useQuery({ queryKey: ["groups"], queryFn: () => directoryApi.groups() });
  const roles = useQuery({ queryKey: ["roles"], queryFn: rolesApi.list });
  const [groupUid, setGroupUid] = useState("");
  const [roleId, setRoleId] = useState("viewer");
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["site-group-grants", siteId] }); preview.reset(); };
  const preview = useMutation({ mutationFn: () => sitesApi.previewGroupGrant(siteId, { group_uid: groupUid, role_id: roleId }) });
  const give = useMutation({ mutationFn: () => sitesApi.grantGroup(siteId, { group_uid: groupUid, role_id: roleId }),
                             onSuccess: () => { setGroupUid(""); refresh(); } });
  const revoke = useMutation({ mutationFn: (id: number) => sitesApi.revokeGroupGrant(siteId, id), onSuccess: refresh });
  if (data.isError) return null;                 // only for an administrator of this site or of the installation
  const allowed = new Set(data.data?.roles ?? []);
  const eligible = (groups.data ?? []).filter((g) => g.active && (!g.home_site_id || g.home_site_id === siteId));
  const shown = preview.data && preview.data.group_uid === groupUid && preview.data.role_id === roleId ? preview.data : null;
  const error = [preview, give, revoke].find((m) => m.isError)?.error as ApiError | undefined;
  return (
    <div className="mt-6 rounded-lg border border-slate-200 bg-white p-4 text-sm">
      {heading && <h2 className="font-semibold text-slate-900">{tr("Site-wide group access")}</h2>}
      <p className="mt-1 text-slate-500">
        {tr("A role given here reaches this site and every workspace currently at it ({names}), facilities added later included. It is not copied into them: a facility that leaves the site loses it at once. Only general access levels can be given site-wide.",
            { names: (data.data?.workspaces ?? []).join(", ") || "…" })}
      </p>
      <ul className="mt-3 divide-y divide-slate-100">
        {(data.data?.grants ?? []).map((g) => (
          <li key={g.id} className="flex items-center justify-between gap-2 py-1.5">
            <span><span className="font-medium">{g.group_name}</span> · {roleName(g.role_name)}
              {!g.group_active && <span className="ml-2 text-xs text-slate-400">{tr("group deactivated: gives nothing")}</span>}</span>
            <button type="button" className="text-xs text-red-500 hover:text-red-700"
                    onClick={async () => { if (await ask(tr("Take {role_name} away from {group_name} in every workspace of this site?", { role_name: roleName(g.role_name), group_name: g.group_name }), { danger: true })) revoke.mutate(g.id); }}>
              {tr("Revoke")}
            </button>
          </li>
        ))}
        {data.data?.grants.length === 0 && <li className="py-1.5 text-slate-400">{tr("No site-wide grant yet.")}</li>}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select value={groupUid} onChange={(e) => setGroupUid(e.target.value)} aria-label={tr("Group for the site")}
                className="min-w-56 rounded border border-slate-300 px-2 py-1">
          <option value="">{tr("Choose a group…")}</option>
          {eligible.map((g) => <option key={g.uid} value={g.uid}>{g.name}{g.home_site_id ? tr(" (this site's)") : ""}</option>)}
        </select>
        <select value={roleId} onChange={(e) => setRoleId(e.target.value)} aria-label={tr("Site-wide role")}
                className="rounded border border-slate-300 px-2 py-1">
          {(roles.data ?? []).filter((r) => allowed.has(r.id)).map((r) => <option key={r.id} value={r.id}>{roleName(r.name)}</option>)}
        </select>
        <button type="button" disabled={!groupUid || preview.isPending} onClick={() => preview.mutate()}
                className="rounded border border-slate-300 px-3 py-1 hover:bg-slate-50 disabled:opacity-50">{tr("Preview")}</button>
      </div>
      {shown && (
        <div className="mt-2 rounded bg-slate-50 p-2">
          <p>{trn(shown.people.length, "{n} person in {group} would have {role} in {names}.", "{n} people in {group} would have {role} in {names}.",
                  { group: shown.group_name, role: roleName(shown.role_name), names: shown.workspaces.join(", ") })}</p>
          {shown.people.length > 0 && <p className="mt-1 text-xs text-slate-500">{shown.people.map((p) => p.email).join(", ")}</p>}
          <button type="button" disabled={give.isPending} onClick={() => give.mutate()}
                  className="mt-2 rounded bg-slate-900 px-3 py-1 font-medium text-white disabled:opacity-50">
            {tr("Give {role_name} site-wide", { role_name: roleName(shown.role_name) })}
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-red-600">{error.detail ?? tr("Could not do that.")}</p>}
    </div>
  );
}

/** What this workspace has from its site: listed here, removable only on the site's Access page. */
function InheritedGrants({ workspaceId }: { workspaceId: string }) {
  const inherited = useQuery({ queryKey: ["inherited-grants", workspaceId], queryFn: () => rolesApi.inherited(workspaceId),
                               retry: false });
  if (!inherited.data?.length) return null;
  return (
    <div className="mt-6 rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <h2 className="font-semibold text-slate-900">{tr("Inherited from the site {site_id}", { site_id: inherited.data[0].site_id })}</h2>
      <p className="mt-1 text-slate-500">{tr("These groups have a role here because they have it site-wide. They are changed on the site's Access page, by its administrators.")}</p>
      <ul className="mt-2 divide-y divide-slate-100">
        {inherited.data.map((g) => (
          <li key={g.id} className="py-1.5"><span className="font-medium">{g.group_name}</span> · {roleName(g.role_name)}
            <span className="ml-2 text-xs text-slate-500">{tr("from {site_id}", { site_id: g.site_id })}</span>
            {!g.group_active && <span className="ml-2 text-xs text-slate-400">{tr("group deactivated: gives nothing")}</span>}</li>
        ))}
      </ul>
    </div>
  );
}


const CHANGE: Record<string, string> = {
  "role.granted": msg("given"), "role.revoked": msg("taken away"), "site_role.granted": msg("given site-wide"),
  "site_role.revoked": msg("taken away site-wide"), "group.member_added": msg("joined"), "group.member_removed": msg("left"),
  "group.administrator_added": msg("named group administrator"), "group.administrator_removed": msg("no longer group administrator"),
  "site.administrator_added": msg("named site administrator"), "site.administrator_removed": msg("no longer site administrator"),
  "group.created": msg("group created"), "group.moved": msg("group moved"), "group.renamed": msg("group renamed"),
  "group.activated": msg("group reactivated"), "group.deactivated": msg("group deactivated"), "person.invited": msg("invited"),
  "site.facility_moved": msg("facility moved"), "site.role_set": msg("made a site"), "site.role_removed": msg("no longer a site"),
  "asset.shared": msg("shared"), "asset.unshared": msg("no longer shared"),
};

/** The recorded changes to access here, and at this workspace's site (issue #26). */
export function AccessChanges({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const events = useQuery({ queryKey: ["access-events", workspaceId], queryFn: () => rolesApi.accessEvents(workspaceId),
                            enabled: open, retry: false });
  return (
    <div className="mt-6 rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <button type="button" onClick={() => setOpen((v) => !v)} className="font-semibold text-slate-900">
        {open ? "▾" : "▸"} {tr("Changes to access")}
      </button>
      {open && (
        <ul className="mt-2 divide-y divide-slate-100">
          {(events.data ?? []).map((e) => (
            <li key={e.id} className="py-1.5">
              <span className="text-xs text-slate-400">{new Date(e.at).toLocaleString(locale())}</span>{" "}
              <span className="font-medium">{e.subject ?? e.detail?.name as string ?? ""}</span>{" "}
              {CHANGE[e.kind] ? tr(CHANGE[e.kind]) : e.kind}{e.role_id ? ` · ${e.role_id}` : ""}
              {e.site_id && e.kind.startsWith("site") ? ` · ${e.site_id}` : ""}
              {e.detail?.from_site !== undefined ? ` · ${e.detail.from_site ?? tr("no site")} → ${e.detail.to_site ?? tr("no site")}` : ""}
              {e.kind.startsWith("asset.") ? `${e.detail?.everything_inside ? ` · ${tr("with what is inside it")}` : ""} · ${String(e.detail?.to ?? "")}` : ""}
              {e.actor && <span className="text-slate-500">{tr("· by {actor}", { actor: e.actor })}</span>}
            </li>
          ))}
          {events.data?.length === 0 && <li className="py-1.5 text-slate-400">{tr("Nothing recorded yet.")}</li>}
        </ul>
      )}
    </div>
  );
}
