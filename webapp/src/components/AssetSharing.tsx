import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, directoryApi, sharingApi, type AssetShareView, type RelatedRecord } from "../api/client";
import { notify } from "../lib/dialogs";
import { Tr, tr, trn } from "../i18n";

const problem = (e: unknown) => {
  const d = e instanceof ApiError ? (e.body as { detail?: { error?: string } | string } | undefined)?.detail : null;
  return (typeof d === "string" ? d : d?.error) ?? tr("That did not work.");
};

type Named = { id: string; name: string };

/** Who to share with: the whole site, some of its workspaces, or people: by e-mail address, or a group. */
type Chosen = { who: "site" | "some" | "people"; workspaces: string[]; emails: string; groups: string[] };
const NOBODY: Chosen = { who: "site", workspaces: [], emails: "", groups: [] };
const emailsOf = (c: Chosen) => c.emails.split(/[\s,;]+/).filter(Boolean);
const chosenNone = (c: Chosen) => (c.who === "some" && c.workspaces.length === 0) || (c.who === "people" && emailsOf(c).length + c.groups.length === 0);
const shareWith = (c: Chosen, record_uids: string[], everything_inside: boolean) =>
  c.who === "people" ? sharingApi.shareWithPeople({ record_uids, emails: emailsOf(c), group_uids: c.groups, everything_inside })
    : sharingApi.share({ record_uids, to: c.who === "site" ? null : c.workspaces, everything_inside });

/** The groups one may share with here: the installation's and this site's. */
function GroupChoice({ site, chosen, onChange }: { site: Named; chosen: string[]; onChange: (uids: string[]) => void }) {
  const q = useQuery({ queryKey: ["share-groups"], queryFn: () => directoryApi.groups(), retry: false });
  const [filter, setFilter] = useState("");
  const usable = (q.data ?? []).filter((g) => g.active && (!g.home_site_id || g.home_site_id === site.id));
  const listed = usable.filter((g) => chosen.includes(g.uid) || g.name.toLowerCase().includes(filter.trim().toLowerCase()));
  if (q.isError) return <p className="text-xs text-red-600">{tr("The groups could not be read.")}</p>;
  if (usable.length === 0) return null;
  return (
    <fieldset className="space-y-1">
      <legend className="text-xs text-slate-500">{tr("Groups: whoever is in them, also those who join later")}</legend>
      {usable.length > 8 && (
        <input type="search" aria-label={tr("Find a group")} value={filter} placeholder={tr("Find a group…")} onChange={(e) => setFilter(e.target.value)}
               className="w-full rounded border border-slate-300 px-2 py-1" />
      )}
      <div className="max-h-40 overflow-y-auto rounded border border-slate-200 p-2">
        {listed.map((g) => (
          <label key={g.uid} className="flex items-center gap-1.5">
            <input type="checkbox" checked={chosen.includes(g.uid)}
                   onChange={(e) => onChange(e.target.checked ? [...chosen, g.uid] : chosen.filter((x) => x !== g.uid))} />
            <span>{g.name}</span> <span className="text-xs text-slate-500">({g.member_count})</span>
          </label>
        ))}
        {listed.length === 0 && <p className="text-xs text-slate-500">{tr("No group by that name.")}</p>}
      </div>
    </fieldset>
  );
}

function Audience({ workspaces, site, value, onChange }: {
  workspaces: Named[]; site: Named; value: Chosen; onChange: (v: Chosen) => void;
}) {
  const radio = (who: Chosen["who"], label: string) => (
    <label className="flex items-center gap-2">
      <input type="radio" name="share-with" checked={value.who === who} onChange={() => onChange({ ...value, who })} />
      {label}
    </label>
  );
  return (
    <fieldset className="space-y-1">
      <legend className="text-xs font-semibold uppercase text-slate-500">{tr("Who can see it")}</legend>
      {radio("site", tr("Every workspace at {name}, also those that join later", { name: site.name }))}
      {radio("some", tr("Only these workspaces"))}
      {value.who === "some" && (
        <div className="ml-6 flex flex-wrap gap-x-4 gap-y-1">
          {workspaces.map((w) => (
            <label key={w.id} className="flex items-center gap-1.5">
              <input type="checkbox" checked={value.workspaces.includes(w.id)}
                     onChange={(e) => onChange({ ...value, workspaces: e.target.checked ? [...value.workspaces, w.id] : value.workspaces.filter((x) => x !== w.id) })} />
              {w.name}
            </label>
          ))}
        </div>
      )}
      {radio("people", tr("Only these people or groups"))}
      {value.who === "people" && (
        <div className="ml-6 space-y-1">
          <input type="text" aria-label={tr("E-mail addresses")} value={value.emails} placeholder={tr("name@example.org, …")}
                 onChange={(e) => onChange({ ...value, emails: e.target.value })}
                 className="w-full rounded border border-slate-300 px-2 py-1" />
          <GroupChoice site={site} chosen={value.groups} onChange={(groups) => onChange({ ...value, groups })} />
          <p className="text-xs text-slate-500">
            <Tr text="A person's address is the one they sign in with. They need no workspace: they find it at <b>{address}</b>. Nothing is sent, so tell them."
                values={{ address: `${window.location.origin}/shared` }} tags={{ b: (c) => <b>{c}</b> }} />
          </p>
        </div>
      )}
    </fieldset>
  );
}

/** Who else at the site sees this record and why, and sharing it with them, to look at only (docs/sites.md). On
 *  another workspace's place, this workspace's own assets inside it. */
export function AssetSharing({ uid, canModify }: { uid: string; canModify: boolean }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["asset-shares", uid], queryFn: () => sharingApi.of(uid), retry: false });
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<Chosen>(NOBODY);
  const [inside, setInside] = useState(false);
  const [stopping, setStopping] = useState<{ id: number; related: RelatedRecord[] } | null>(null);
  const changed = () => {
    setAdding(false); setStopping(null); setChosen(NOBODY);
    queryClient.invalidateQueries({ queryKey: ["asset-shares"] });
  };
  const s = q.data;
  const insideOnly = !!s && !s.own;                       // another workspace's place: only what is ours inside it
  const add = useMutation({
    mutationFn: () => shareWith(chosen, [uid], insideOnly || inside),
    onSuccess: changed,
  });
  const stop = useMutation({
    mutationFn: (v: { id: number; confirm: boolean }) => sharingApi.stop(v.id, v.confirm),
    onSuccess: (r, v) => (r.preview ? setStopping({ id: v.id, related: r.related ?? [] }) : changed()),
  });
  const stopPerson = useMutation({ mutationFn: (id: number) => sharingApi.stopPerson(id), onSuccess: changed });
  if (!s || s.workspaces.length === 0) return null;
  const people = s.people ?? [];                          // an API older than this page says nothing of people
  const what = (x: Pick<AssetShareView, "here" | "record" | "everything_inside" | "records">) =>
    !x.here ? <Tr text="can look at it as part of what is inside <a>{name}</a>" values={{ name: x.record.name }}
                  tags={{ a: (c) => <Link to={`/assets/${x.record.uid}`} className="text-indigo-700 hover:underline">{c}</Link> }} />
      : !x.everything_inside ? tr("can look at it")
        : insideOnly ? trn(x.records, "can look at it with everything of ours inside it ({n} asset now)", "can look at it with everything of ours inside it ({n} assets now)")
          : trn(x.records, "can look at it with everything inside it ({n} asset now)", "can look at it with everything inside it ({n} assets now)");
  return (
    <section aria-label={tr("Sharing")} className="space-y-2 rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <h2 className="font-semibold text-slate-900">{tr("Sharing")}</h2>
      {s.everyone && <p className="text-slate-600">{tr("Global: every workspace sees it.")}</p>}
      {s.site_place && s.own && <p className="text-slate-600">{tr("A place of {name}: its facilities see it. What is inside it is not shared by that.", { name: s.site.name })}</p>}
      {s.restricted && <p className="text-amber-800">{tr("This record is restricted: it is never shared, whatever is said here.")}</p>}
      {s.shares.length + people.length === 0 ? (
        !s.everyone && !(s.site_place && s.own) &&
          <p className="text-slate-600">{insideOnly ? tr("Our assets in here are seen by our workspace only.") : tr("Only this workspace sees it.")}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {s.shares.map((x) => (
            <li key={x.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
              <span className="font-medium">{x.to ? x.to.name : tr("Every workspace at {name}", { name: s.site.name })}</span>
              <span className="text-slate-600">{what(x)}</span>
              {!x.in_force && <span className="text-amber-800">{tr("not in force: no longer at this site")}</span>}
              {canModify && x.here && (
                <button type="button" disabled={stop.isPending} onClick={() => stop.mutate({ id: x.id, confirm: false })}
                        className="ml-auto text-red-700 underline">{tr("Stop sharing")}</button>
              )}
            </li>
          ))}
          {people.map((x) => (
            <li key={`p${x.id}`} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
              <span className="font-medium">{x.group ? tr("Group {name}", { name: x.group.name }) : x.email}</span>
              <span className="text-slate-600">{what(x)}</span>
              {!x.in_force ? <span className="text-amber-800">{tr("not in force now")}</span>
                : x.reaches === 0 && <span className="text-amber-800">{x.group ? tr("nobody is in this group now") : tr("nobody has signed in with this address, confirmed, yet")}</span>}
              {canModify && x.here && (
                <button type="button" disabled={stopPerson.isPending} onClick={() => stopPerson.mutate(x.id)}
                        aria-label={tr("Stop sharing with {name}", { name: x.group?.name ?? x.email })} className="ml-auto text-red-700 underline">{tr("Stop sharing")}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {stopping && (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-950">
          <p>{tr("These records of other workspaces are related to what they would no longer see:")}</p>
          <ul className="ml-4 list-disc">
            {stopping.related.slice(0, 8).map((r) => <li key={r.uid}><b>{r.workspace_id}</b>: {r.key} · {r.name}</li>)}
          </ul>
          {stopping.related.length > 8 && <p>{tr("and {n} more.", { n: stopping.related.length - 8 })}</p>}
          <button type="button" onClick={() => stop.mutate({ id: stopping.id, confirm: true })}
                  className="mt-1 rounded bg-slate-900 px-2 py-0.5 font-medium text-white">{tr("Stop sharing anyway")}</button>
          <button type="button" onClick={() => setStopping(null)} className="ml-2 text-slate-600">{tr("Keep sharing")}</button>
        </div>
      )}
      {canModify && !adding && !s.restricted && (
        <button type="button" onClick={() => setAdding(true)} className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50">
          {insideOnly ? tr("Share our assets in here…") : tr("Share…")}
        </button>
      )}
      {adding && (
        <div className="space-y-2 rounded border border-slate-200 p-3">
          <Audience workspaces={s.workspaces} site={s.site} value={chosen} onChange={setChosen} />
          {insideOnly ? <p className="text-slate-600">{tr("Shares every asset of ours in here, also those put here later.")}</p> : (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={inside} onChange={(e) => setInside(e.target.checked)} />
              {tr("And every asset of ours inside it, also those put there later")}
            </label>
          )}
          <p className="text-xs text-slate-500">{tr("They can look at it, with its pictures and files. Only this workspace can change it.")}</p>
          <button type="button" disabled={add.isPending || chosenNone(chosen)} onClick={() => add.mutate()}
                  className="rounded bg-slate-900 px-3 py-1 text-white disabled:opacity-50">{tr("Share")}</button>
          <button type="button" onClick={() => setAdding(false)} className="ml-2 text-slate-600">{tr("Cancel")}</button>
        </div>
      )}
      {(add.isError || stop.isError || stopPerson.isError) && <p className="text-red-600">{problem(add.error ?? stop.error ?? stopPerson.error)}</p>}
    </section>
  );
}

/** Share the selected assets, in the bar of the asset list. Shown when the workspace is at a site: asked on the first
 *  selected record. */
export function ShareSelected({ selected, onDone }: { selected: Set<string>; onDone: () => void }) {
  const first = [...selected][0];
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Chosen>(NOBODY);
  const q = useQuery({ queryKey: ["asset-shares", first], queryFn: () => sharingApi.of(first), enabled: !!first, retry: false });
  const queryClient = useQueryClient();
  const add = useMutation({
    mutationFn: () => shareWith(chosen, [...selected], false),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["asset-shares"] });
      setOpen(false);
      notify(tr("Shared.") + (r.already ? ` ${trn(r.already, "{n} already was.", "{n} already were.")}` : ""));
      onDone();
    },
    onError: (e) => notify(problem(e)),
  });
  if (!q.data || q.data.workspaces.length === 0) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
              className="rounded border border-slate-300 bg-white px-3 py-1 hover:bg-slate-50">{tr("Share…")}</button>
      {open && (
        <div className="order-last w-full space-y-2 rounded border border-slate-200 bg-white p-3">
          <Audience workspaces={q.data.workspaces} site={q.data.site} value={chosen} onChange={setChosen} />
          <button type="button" disabled={add.isPending || chosenNone(chosen)} onClick={() => add.mutate()}
                  className="rounded bg-slate-900 px-3 py-1 text-white disabled:opacity-50">
            {trn(selected.size, "Share {n} asset", "Share {n} assets")}
          </button>
        </div>
      )}
    </>
  );
}
