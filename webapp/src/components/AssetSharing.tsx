import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, sharingApi, type AssetShareView, type RelatedRecord } from "../api/client";
import { notify } from "../lib/dialogs";

const problem = (e: unknown) => {
  const d = e instanceof ApiError ? (e.body as { detail?: { error?: string } | string } | undefined)?.detail : null;
  return (typeof d === "string" ? d : d?.error) ?? "That did not work.";
};

type Named = { id: string; name: string };

/** Who to share with: the whole site, or some of its workspaces. */
function Audience({ workspaces, site, everyone, chosen, onChange }: {
  workspaces: Named[]; site: Named; everyone: boolean; chosen: string[];
  onChange: (everyone: boolean, chosen: string[]) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-xs font-semibold uppercase text-slate-500">Who can see it</legend>
      <label className="flex items-center gap-2">
        <input type="radio" name="share-with" checked={everyone} onChange={() => onChange(true, chosen)} />
        Every workspace at {site.name}, also those that join later
      </label>
      <label className="flex items-center gap-2">
        <input type="radio" name="share-with" checked={!everyone} onChange={() => onChange(false, chosen)} />
        Only these workspaces
      </label>
      {!everyone && (
        <div className="ml-6 flex flex-wrap gap-x-4 gap-y-1">
          {workspaces.map((w) => (
            <label key={w.id} className="flex items-center gap-1.5">
              <input type="checkbox" checked={chosen.includes(w.id)}
                     onChange={(e) => onChange(false, e.target.checked ? [...chosen, w.id] : chosen.filter((x) => x !== w.id))} />
              {w.name}
            </label>
          ))}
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
  const [everyone, setEveryone] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [inside, setInside] = useState(false);
  const [stopping, setStopping] = useState<{ id: number; related: RelatedRecord[] } | null>(null);
  const changed = () => {
    setAdding(false); setStopping(null);
    queryClient.invalidateQueries({ queryKey: ["asset-shares"] });
  };
  const s = q.data;
  const insideOnly = !!s && !s.own;                       // another workspace's place: only what is ours inside it
  const add = useMutation({
    mutationFn: () => sharingApi.share({ record_uids: [uid], to: everyone ? null : chosen, everything_inside: insideOnly || inside }),
    onSuccess: changed,
  });
  const stop = useMutation({
    mutationFn: (v: { id: number; confirm: boolean }) => sharingApi.stop(v.id, v.confirm),
    onSuccess: (r, v) => (r.preview ? setStopping({ id: v.id, related: r.related ?? [] }) : changed()),
  });
  if (!s || s.workspaces.length === 0) return null;
  const what = (x: AssetShareView) =>
    !x.here ? <>as part of what is inside <Link to={`/assets/${x.record.uid}`} className="text-indigo-700 hover:underline">{x.record.name}</Link></>
      : x.everything_inside ? <>with everything {insideOnly ? "of ours " : ""}inside it ({x.records} asset{x.records === 1 ? "" : "s"} now)</> : null;
  return (
    <section aria-label="Sharing" className="space-y-2 rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <h2 className="font-semibold text-slate-900">Sharing</h2>
      {s.everyone && <p className="text-slate-600">Global: every workspace sees it.</p>}
      {s.site_place && s.own && <p className="text-slate-600">A place of {s.site.name}: its facilities see it. What is inside it is not shared by that.</p>}
      {s.restricted && <p className="text-amber-800">This record is restricted: it is never shared, whatever is said here.</p>}
      {s.shares.length === 0 ? (
        !s.everyone && !(s.site_place && s.own) &&
          <p className="text-slate-600">{insideOnly ? "Our assets in here are seen by our workspace only." : "Only this workspace sees it."}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {s.shares.map((x) => (
            <li key={x.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
              <span className="font-medium">{x.to ? x.to.name : `Every workspace at ${s.site.name}`}</span>
              <span className="text-slate-600">can look at it {what(x)}</span>
              {!x.in_force && <span className="text-amber-800">not in force: no longer at this site</span>}
              {canModify && x.here && (
                <button type="button" disabled={stop.isPending} onClick={() => stop.mutate({ id: x.id, confirm: false })}
                        className="ml-auto text-red-700 underline">Stop sharing</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {stopping && (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-950">
          <p>These records of other workspaces are related to what they would no longer see:</p>
          <ul className="ml-4 list-disc">
            {stopping.related.slice(0, 8).map((r) => <li key={r.uid}><b>{r.workspace_id}</b>: {r.key} · {r.name}</li>)}
          </ul>
          {stopping.related.length > 8 && <p>and {stopping.related.length - 8} more.</p>}
          <button type="button" onClick={() => stop.mutate({ id: stopping.id, confirm: true })}
                  className="mt-1 rounded bg-slate-900 px-2 py-0.5 font-medium text-white">Stop sharing anyway</button>
          <button type="button" onClick={() => setStopping(null)} className="ml-2 text-slate-600">Keep sharing</button>
        </div>
      )}
      {canModify && !adding && !s.restricted && (
        <button type="button" onClick={() => setAdding(true)} className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50">
          {insideOnly ? "Share our assets in here…" : "Share…"}
        </button>
      )}
      {adding && (
        <div className="space-y-2 rounded border border-slate-200 p-3">
          <Audience workspaces={s.workspaces} site={s.site} everyone={everyone} chosen={chosen}
                    onChange={(e, c) => { setEveryone(e); setChosen(c); }} />
          {insideOnly ? <p className="text-slate-600">Shares every asset of ours in here, also those put here later.</p> : (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={inside} onChange={(e) => setInside(e.target.checked)} />
              And every asset of ours inside it, also those put there later
            </label>
          )}
          <p className="text-xs text-slate-500">They can look at it, with its pictures and files. Only this workspace can change it.</p>
          <button type="button" disabled={add.isPending || (!everyone && chosen.length === 0)} onClick={() => add.mutate()}
                  className="rounded bg-slate-900 px-3 py-1 text-white disabled:opacity-50">Share</button>
          <button type="button" onClick={() => setAdding(false)} className="ml-2 text-slate-600">Cancel</button>
        </div>
      )}
      {(add.isError || stop.isError) && <p className="text-red-600">{problem(add.error ?? stop.error)}</p>}
    </section>
  );
}

/** Share the selected assets, in the bar of the asset list. Shown when the workspace is at a site: asked on the first
 *  selected record. */
export function ShareSelected({ selected, onDone }: { selected: Set<string>; onDone: () => void }) {
  const first = [...selected][0];
  const [open, setOpen] = useState(false);
  const [everyone, setEveryone] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const q = useQuery({ queryKey: ["asset-shares", first], queryFn: () => sharingApi.of(first), enabled: !!first, retry: false });
  const queryClient = useQueryClient();
  const add = useMutation({
    mutationFn: () => sharingApi.share({ record_uids: [...selected], to: everyone ? null : chosen, everything_inside: false }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["asset-shares"] });
      setOpen(false);
      notify(`Shared.${r.already ? ` ${r.already} already ${r.already === 1 ? "was" : "were"}.` : ""}`);
      onDone();
    },
    onError: (e) => notify(problem(e)),
  });
  if (!q.data || q.data.workspaces.length === 0) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
              className="rounded border border-slate-300 bg-white px-3 py-1 hover:bg-slate-50">Share…</button>
      {open && (
        <div className="order-last w-full space-y-2 rounded border border-slate-200 bg-white p-3">
          <Audience workspaces={q.data.workspaces} site={q.data.site} everyone={everyone} chosen={chosen}
                    onChange={(e, c) => { setEveryone(e); setChosen(c); }} />
          <button type="button" disabled={add.isPending || (!everyone && chosen.length === 0)} onClick={() => add.mutate()}
                  className="rounded bg-slate-900 px-3 py-1 text-white disabled:opacity-50">
            Share {selected.size} asset{selected.size === 1 ? "" : "s"}
          </button>
        </div>
      )}
    </>
  );
}
