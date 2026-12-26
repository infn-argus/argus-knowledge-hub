import { ask } from "../../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, directoryApi, rolesApi, workspacesApi } from "../../api/client";
import type { DirectoryGroup, GroupDomainsResult } from "../../api/types";
import { Tr, tr, trn } from "../../i18n";

/** The groups people are put in, to give them roles together: those made here, and the directory's (read only). */
export function WorkspaceGroups() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const qc = useQueryClient();
  const groups = useQuery({ queryKey: ["groups", workspaceId ? "all" : "mine"],
    queryFn: workspaceId ? directoryApi.allGroups : directoryApi.myGroups });
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me });
  const access = useQuery({ queryKey: ["my-permissions", workspaceId],
    queryFn: () => rolesApi.myPermissions(workspaceId!), enabled: !!workspaceId });
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [ofSite, setOfSite] = useState(false);
  const [filter, setFilter] = useState("");
  // The site this workspace belongs to (itself, when it is one): a group can be owned by it (issue #26).
  const mine = useQuery({ queryKey: ["my-workspaces"], queryFn: workspacesApi.listMine });
  const here = mine.data?.find((w) => w.id === workspaceId);
  const siteId = here?.role === "site" ? here.id : here?.site_id ?? null;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["groups"] });
    void qc.invalidateQueries({ queryKey: ["bindings", workspaceId] });
  };
  const create = useMutation({
    mutationFn: () => directoryApi.createGroup({ name, ...(description.trim() ? { description } : {}),
                                                 ...(ofSite && siteId ? { home_site_id: siteId } : {}) }),
    onSuccess: (g) => { setName(""); setDescription(""); setOpen(g.uid); refresh(); },
  });
  const n = filter.trim().toLowerCase();
  const shown = (groups.data ?? []).filter((g) => !n || g.name.toLowerCase().includes(n));
  const local = shown.filter((g) => g.source === "local");
  const directory = shown.filter((g) => g.source !== "local");
  return (
    <div className="max-w-4xl">
      <h1 className="text-2xl font-semibold text-slate-900">{tr("Groups")}</h1>
      <p className="mt-1 text-sm text-slate-500">
        {workspaceId ? <Tr text="Put people in a group and give the group a role on <a>Access</a>: whoever joins it later has the role too. A group can hold roles in several workspaces. Its named administrators manage members; directory groups are changed in the directory." tags={{ a: (c) => <Link to={`/workspaces/${workspaceId}/access`} className="text-indigo-600 hover:underline">{c}</Link> }} /> : tr("Groups assigned to you as an administrator. A group can hold roles in several workspaces. Its named administrators manage members; directory groups are changed in the directory.")}
      </p>

      {workspaceId && (me.data?.is_admin || access.data?.workspace.includes("manage_members")) &&
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}
            className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("New group name")} required
               aria-label={tr("New group name")} className="w-56 rounded border border-slate-300 px-2 py-1.5" />
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={tr("What it is for (optional)")}
               aria-label={tr("Description")} className="min-w-48 flex-1 rounded border border-slate-300 px-2 py-1.5" />
        {siteId && (
          <label className="flex items-center gap-1" title={tr("Owned by the site: its administrators govern it, and it can have roles only at the site and its facilities")}>
            <input type="checkbox" checked={ofSite} onChange={(e) => setOfSite(e.target.checked)} />
            {tr("the site {siteId}'s", { siteId })}
          </label>
        )}
        <button type="submit" disabled={create.isPending}
                className="rounded bg-slate-900 px-4 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50">
          {tr("Create group")}
        </button>
        {create.isError && <span className="text-red-600">{(create.error as ApiError)?.detail ?? tr("Could not create it.")}</span>}
      </form>}

      <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={tr("Find a group")}
             aria-label={tr("Find a group")} className="mt-4 w-64 rounded border border-slate-300 px-2 py-1.5 text-sm" />

      <h2 className="mt-5 text-sm font-semibold text-slate-900">{workspaceId ? tr("Made here ({n})", { n: local.length }) : tr("Assigned to me ({n})", { n: local.length })}</h2>
      <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {local.map((g) => (
          <GroupRow key={g.uid} group={g} open={open === g.uid} onToggle={() => setOpen(open === g.uid ? null : g.uid)}
                    onChanged={refresh} editable canAppoint={!!workspaceId && (!!me.data?.is_admin || !!access.data?.workspace.includes("manage_members"))}
                    currentUserId={me.data?.user_id} instanceAdmin={!!me.data?.is_admin} />
        ))}
        {local.length === 0 && <li className="px-4 py-3 text-sm text-slate-400">{tr("None yet.")}</li>}
      </ul>

      {workspaceId && <><h2 className="mt-5 text-sm font-semibold text-slate-900">{tr("From the directory ({n})", { n: directory.length })}</h2>
      <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {directory.map((g) => (
          <GroupRow key={g.uid} group={g} open={open === g.uid} onToggle={() => setOpen(open === g.uid ? null : g.uid)}
                    onChanged={refresh} editable={false} canAppoint={false} currentUserId={me.data?.user_id} />
        ))}
        {directory.length === 0 && <li className="px-4 py-3 text-sm text-slate-400">{tr("None.")}</li>}
      </ul></>}
    </div>
  );
}

function GroupRow({ group: g, open, onToggle, onChanged, editable, canAppoint, currentUserId, instanceAdmin = false }: {
  group: DirectoryGroup; open: boolean; onToggle: () => void; onChanged: () => void; editable: boolean;
  canAppoint: boolean; currentUserId?: string | null; instanceAdmin?: boolean;
}) {
  return (
    <li className="px-4 py-2">
      <button type="button" onClick={onToggle} className="flex w-full items-baseline justify-between gap-3 text-left">
        <span>
          <span className={`font-medium ${g.active ? "text-slate-900" : "text-slate-400 line-through"}`}>{g.name}</span>
          {g.description && <span className="ml-2 text-sm text-slate-500">{g.description}</span>}
          {g.email_domains?.length ? <span className="ml-2 rounded bg-indigo-50 px-1.5 py-0.5 text-xs text-indigo-800">
            {tr("by address: {email_domains}", { email_domains: g.email_domains.join(", ") })}</span> : null}
        </span>
        <span className="shrink-0 text-xs text-slate-500">
          {g.home_site_id ? trn(g.member_count, "{n} member · the site {home_site_id}'s", "{n} members · the site {home_site_id}'s", { home_site_id: g.home_site_id }) : g.source === "local" ? trn(g.member_count, "{n} member · the installation's", "{n} members · the installation's") : trn(g.member_count, "{n} member", "{n} members")}
          {g.workspaces?.length ? " · " + tr("roles in {workspaces}", { workspaces: g.workspaces.join(", ") }) : ""}
          {g.site_grants?.length ? " · " + tr("site-wide: {value}", { value: g.site_grants.map((s) => `${s.role_name} at ${s.site_id}`).join(", ") }) : ""}
          {!g.workspaces?.length && !g.site_grants?.length ? " · " + tr("no role yet") : ""}
          {!g.active && " · " + tr("inactive")}
        </span>
      </button>
      {open && <GroupDetail group={g} onChanged={onChanged} editable={editable}
                            canAppoint={canAppoint} currentUserId={currentUserId} instanceAdmin={instanceAdmin} />}
    </li>
  );
}

function GroupDetail({ group: g, onChanged, editable, canAppoint, currentUserId, instanceAdmin = false }: {
  group: DirectoryGroup; onChanged: () => void; editable: boolean;
  canAppoint: boolean; currentUserId?: string | null; instanceAdmin?: boolean;
}) {
  const qc = useQueryClient();
  const members = useQuery({ queryKey: ["group-members", g.uid], queryFn: () => directoryApi.groupMembers(g.uid) });
  const administrators = useQuery({ queryKey: ["group-administrators", g.uid],
    queryFn: () => directoryApi.groupAdministrators(g.uid), enabled: editable });
  const canEditMembers = editable && (canAppoint || !!administrators.data?.some((a) => a.user_id === currentUserId));
  const [administratorEmail, setAdministratorEmail] = useState("");
  const [emails, setEmails] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const [rename, setRename] = useState(g.name);
  const done = () => { void qc.invalidateQueries({ queryKey: ["group-members", g.uid] }); onChanged(); };
  const add = useMutation({
    mutationFn: () => directoryApi.addGroupMembers(g.uid, { emails, send_email: sendEmail }),
    onSuccess: () => { setEmails(""); done(); },
  });
  const remove = useMutation({ mutationFn: (userId: string) => directoryApi.removeGroupMember(g.uid, userId), onSuccess: done });
  const update = useMutation({
    mutationFn: (input: { name?: string; active?: boolean }) => directoryApi.updateGroup(g.uid, input),
    onSuccess: done,
  });
  const appoint = useMutation({ mutationFn: () => directoryApi.addGroupAdministrator(g.uid, administratorEmail),
    onSuccess: () => { setAdministratorEmail(""); void qc.invalidateQueries({ queryKey: ["group-administrators", g.uid] }); } });
  const revoke = useMutation({ mutationFn: (userId: string) => directoryApi.removeGroupAdministrator(g.uid, userId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["group-administrators", g.uid] }) });
  const error = [add, remove, update, appoint, revoke].find((m) => m.isError)?.error as ApiError | undefined;
  return (
    <div className="mt-2 space-y-3 rounded bg-slate-50 p-3 text-sm">
      {instanceAdmin && g.source === "local" && <EmailDomains group={g} onDone={done} />}
      {editable && <section className="rounded border border-slate-200 bg-white p-3">
        <h3 className="font-medium text-slate-900">{tr("Group administrators")}</h3>
        <p className="mt-1 text-xs text-slate-500">{tr("They manage this group's members. Membership changes affect every workspace listed above.")}</p>
        <ul className="mt-2 space-y-1">
          {(administrators.data ?? []).map((a) => <li key={a.user_id} className="flex justify-between gap-2">
            <span>{a.name || a.email} <span className="text-slate-500">{a.name ? a.email : ""}</span></span>
            {canAppoint && <button type="button" className="text-xs text-red-600" onClick={() => revoke.mutate(a.user_id)}>{tr("Remove")}</button>}
          </li>)}
          {administrators.data?.length === 0 && <li className="text-slate-500">{tr("No group administrator assigned.")}</li>}
        </ul>
        {canAppoint && <form onSubmit={(e) => { e.preventDefault(); if (administratorEmail.trim()) appoint.mutate(); }}
                               className="mt-2 flex gap-2">
          <input type="email" required value={administratorEmail} onChange={(e) => setAdministratorEmail(e.target.value)}
                 placeholder={tr("Administrator email")} aria-label={tr("Group administrator email")}
                 className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1" />
          <button type="submit" disabled={appoint.isPending} className="rounded border border-slate-300 px-3 py-1">{tr("Add administrator")}</button>
        </form>}
      </section>}
      <ul className="space-y-1">
        {(members.data ?? []).map((m) => (
          <li key={m.user_id} className="flex items-center justify-between gap-2">
            <span>{m.name ? `${m.name} · ` : ""}<span className="text-slate-600">{m.email}</span>
              {!m.active && <span className="ml-2 text-xs text-slate-400">{tr("inactive")}</span>}
              {m.source === "domain" && <span className="ml-2 text-xs text-indigo-700"
                                               title={tr("In this group because of their e-mail address")}>{tr("by address")}</span>}</span>
            {canEditMembers && m.source !== "domain" && (
              <button type="button" className="text-xs text-red-500 hover:text-red-700"
                      onClick={async () => { if (await ask(tr("Take {email} out of {name}?", { email: m.email, name: g.name }), { danger: true })) remove.mutate(m.user_id); }}>
                {tr("Remove")}
              </button>
            )}
          </li>
        ))}
        {members.data?.length === 0 && <li className="text-slate-400">{tr("Nobody in it yet.")}</li>}
      </ul>
      {canEditMembers && (
        <>
          <form onSubmit={(e) => { e.preventDefault(); if (emails.trim()) add.mutate(); }} className="space-y-2">
            <textarea value={emails} onChange={(e) => setEmails(e.target.value)} rows={2} aria-label={tr("Addresses to add")}
                      placeholder={tr("Add people by e-mail: one or more, separated by commas or new lines")}
                      className="w-full rounded border border-slate-300 px-2 py-1.5" />
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
                {tr("tell them by e-mail")}
              </label>
              <button type="submit" disabled={add.isPending || !emails.trim()}
                      className="rounded bg-slate-900 px-3 py-1 font-medium text-white disabled:opacity-50">{tr("Add")}</button>
            </div>
          </form>
          {add.data && (
            <ul className="text-xs text-slate-600">
              {add.data.people.map((p) => (
                <li key={p.email}>{p.joined ? p.added ? p.emailed ? tr("{email}: joined, new to ARGUS, e-mailed", { email: p.email }) : tr("{email}: joined, new to ARGUS", { email: p.email }) : p.emailed ? tr("{email}: joined, e-mailed", { email: p.email }) : tr("{email}: joined", { email: p.email }) : p.added ? p.emailed ? tr("{email}: already in it, new to ARGUS, e-mailed", { email: p.email }) : tr("{email}: already in it, new to ARGUS", { email: p.email }) : p.emailed ? tr("{email}: already in it, e-mailed", { email: p.email }) : tr("{email}: already in it", { email: p.email })}{p.error ? <span className="text-amber-700">{tr("(e-mail not sent: {error})", { error: p.error })}</span> : null}</li>
              ))}
              {add.data.not_addresses.length > 0 && <li className="text-red-600">{tr("Not addresses: {not_addresses}", { not_addresses: add.data.not_addresses.join(", ") })}</li>}
            </ul>
          )}
          {canAppoint && <MoveGroup group={g} onDone={done} />}
          {canAppoint && <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2">
            <input value={rename} onChange={(e) => setRename(e.target.value)} aria-label={tr("Group name")}
                   className="w-56 rounded border border-slate-300 px-2 py-1" />
            <button type="button" disabled={!rename.trim() || rename === g.name} onClick={() => update.mutate({ name: rename })}
                    className="rounded border border-slate-300 px-3 py-1 hover:bg-white disabled:opacity-50">{tr("Rename")}</button>
            <button type="button" onClick={() => update.mutate({ active: !g.active })}
                    className="rounded border border-slate-300 px-3 py-1 hover:bg-white">
              {g.active ? tr("Deactivate") : tr("Reactivate")}
            </button>
            <span className="text-xs text-slate-500">{tr("A deactivated group keeps its members; its roles stop applying.")}</span>
          </div>}
        </>
      )}
      {error && <p className="text-red-600">{error.detail ?? tr("Could not do that.")}</p>}
    </div>
  );
}


/** Give a local group to its workspace's site, or back to the installation, after seeing what blocks it (issue #26). */
function MoveGroup({ group: g, onDone }: { group: DirectoryGroup; onDone: () => void }) {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const mine = useQuery({ queryKey: ["my-workspaces"], queryFn: workspacesApi.listMine });
  const here = mine.data?.find((w) => w.id === workspaceId);
  const siteId = here?.role === "site" ? here.id : here?.site_id ?? null;
  const target = g.home_site_id ? null : siteId;
  const move = useMutation({ mutationFn: (confirm: boolean) => directoryApi.moveGroup(g.uid, target, confirm),
                             onSuccess: (r) => { if (!r.preview) onDone(); } });
  if (!g.home_site_id && !siteId) return null;
  const p = move.data?.preview ? move.data : null;
  return (
    <div className="border-t border-slate-200 pt-2">
      <button type="button" onClick={() => move.mutate(false)} className="rounded border border-slate-300 px-3 py-1 hover:bg-white">
        {g.home_site_id ? tr("Give it back to the installation") : tr("Give it to the site {siteId}", { siteId })}
      </button>
      {p && (
        <div className="mt-2 rounded bg-white p-2 text-xs">
          <p>{tr("From then on it is governed by {governed_by}.", { governed_by: p.governed_by })}</p>
          {p.blocked.length > 0 ? (
            <p className="text-red-700">{tr("Settle first: it has roles outside {to_site} ({value}).", { to_site: p.to_site, value: p.blocked.map((b) =>
              b.kind === "direct" ? `${b.role_id} in ${b.workspace_id}` : tr("{role_id} site-wide at {site_id}", { role_id: b.role_id, site_id: b.site_id })).join(", ") })}</p>
          ) : (
            <button type="button" onClick={() => move.mutate(true)} className="mt-1 rounded bg-slate-900 px-2 py-0.5 font-medium text-white">
              {tr("Move it")}
            </button>
          )}
        </div>
      )}
      {move.isError && <p className="mt-1 text-red-600">{(move.error as ApiError)?.detail ?? tr("Could not move it.")}</p>}
    </div>
  );
}

/** A group by e-mail domain (services/domain_groups.py): everyone signed in with a verified address in these domains
 *  is in it. Set by the installation's administrators, after a preview of who would be in it. */
function EmailDomains({ group: g, onDone }: { group: DirectoryGroup; onDone: () => void }) {
  const [text, setText] = useState((g.email_domains ?? []).join(", "));
  const [preview, setPreview] = useState<GroupDomainsResult | null>(null);
  const domains = text.split(/[\s,;]+/).map((d) => d.trim()).filter(Boolean);
  const check = useMutation({ mutationFn: () => directoryApi.setGroupDomains(g.uid, domains, false), onSuccess: setPreview });
  const apply = useMutation({
    mutationFn: () => directoryApi.setGroupDomains(g.uid, domains, true),
    onSuccess: () => { setPreview(null); onDone(); },
  });
  const error = (check.error ?? apply.error) as ApiError | null;
  return (
    <section className="rounded border border-indigo-200 bg-white p-3" aria-label={tr("E-mail domains")}>
      <h3 className="font-medium text-slate-900">{tr("E-mail domains")}</h3>
      <p className="mt-1 text-xs text-slate-500">
        <Tr text="Everyone who signs in with a <b>verified</b> address in these domains is in this group, and has what the group has. <c>infn.it</c> is that domain, <c>*.infn.it</c> its subdomains (lnf.infn.it, pi.infn.it…). An address the identity provider did not verify is not counted. Empty: an ordinary group." tags={{ b: (c) => <b>{c}</b>, c: (c) => <code>{c}</code> }} />
      </p>
      <form className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(e) => { e.preventDefault(); check.mutate(); }}>
        <input value={text} onChange={(e) => { setText(e.target.value); setPreview(null); }} aria-label={tr("E-mail domains")}
               placeholder={tr("infn.it, *.infn.it")} className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1" />
        <button type="submit" disabled={check.isPending} className="rounded border border-slate-300 px-3 py-1 hover:bg-slate-50">
          {tr("Preview")}</button>
      </form>
      {preview && (
        <div className="mt-2 rounded bg-indigo-50 p-2 text-xs text-indigo-950" role="status">
          {preview.domains.length === 0
            ? <p>{tr("Without domains it is an ordinary group again: those in it by address leave it.")}</p>
            : <p><b>{preview.would_be_in_it}</b>{" "}{trn(preview.would_be_in_it, "person would be in it", "people would be in it")}
                {preview.examples.length ? ` (${preview.examples.join(", ")}${preview.would_be_in_it > preview.examples.length ? ", …" : ""})` : ""}{tr(", and everyone from these domains who signs in later.")}</p>}
          {preview.unverified > 0 && <p className="mt-1 text-amber-800">{tr("{unverified} signed in with an address there that was not verified: they are not counted.", { unverified: preview.unverified })}</p>}
          <p className="mt-1">{preview.workspaces.length ? tr("It has roles in: {workspaces}.", { workspaces: preview.workspaces.join(", ") }) : tr("It has no role yet: give it one on Access.")}</p>
          <button type="button" disabled={apply.isPending} onClick={() => apply.mutate()}
                  className="mt-2 rounded bg-indigo-700 px-3 py-1 font-medium text-white hover:bg-indigo-800">
            {preview.domains.length ? tr("Apply these domains") : tr("Make it an ordinary group")}</button>
        </div>
      )}
      {error && <p className="mt-1 text-red-600">{error.detail ?? tr("Could not do that.")}</p>}
    </section>
  );
}
