import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, sharedWithMeApi, workspacesApi, type SharedRecordView } from "../../api/client";
import { signOut } from "../../api/signOut";
import { builtIn, tr } from "../../i18n";

/** The records shared with a person by name (docs/sites.md, "Sharing with people"): a page of its own, needing no
 *  workspace, that only looks. */
function Frame({ children }: { children: ReactNode }) {
  const mine = useQuery({ queryKey: ["my-workspaces"], queryFn: workspacesApi.listMine, retry: false });
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-3 px-4 py-3">
          <Link to="/shared" className="font-semibold text-slate-900">{tr("ARGUS")}{" · "}{tr("Shared with me")}</Link>
          <nav aria-label={tr("Shared with me")} className="ml-auto flex items-center gap-3 text-sm">
            {(mine.data?.length ?? 0) > 0 && <Link to="/" className="text-indigo-700 hover:underline">{tr("← Knowledge Hub")}</Link>}
            <button type="button" onClick={() => void signOut()} className="text-slate-600 hover:underline">{tr("Sign out")}</button>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-4xl space-y-4 px-4 py-6">{children}</main>
    </div>
  );
}

export function SharedWithMePage() {
  const q = useQuery({ queryKey: ["shared-with-me"], queryFn: sharedWithMeApi.list, retry: false });
  return (
    <Frame>
      <h1 className="text-xl font-semibold text-slate-900">{tr("Shared with me")}</h1>
      {q.isPending && <p className="text-sm text-slate-500">{tr("Loading…")}</p>}
      {q.isError && <p className="text-sm text-red-600">{tr("This could not be read. Try again in a moment.")}</p>}
      {q.data && !q.data.verified && (
        <p role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          {tr("The service you signed in with does not confirm that {email} is yours, so what is shared with that address is not shown. Sign in another way, or ask whoever shared it.", { email: q.data.email })}
        </p>
      )}
      {q.data?.verified && q.data.records.length === 0 && (
        <p className="text-sm text-slate-600">{tr("Nothing is shared with {email}.", { email: q.data.email })}</p>
      )}
      {!!q.data?.records.length && (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {q.data.records.map((r) => (
            <li key={r.uid} className="px-4 py-3 text-sm">
              <Link to={`/shared/${r.uid}`} className="font-medium text-indigo-700 hover:underline">{r.name}</Link>
              <p className="text-slate-600">{builtIn(r.type ?? "")} · {r.key} · {r.workspace?.name}{r.shared_by && " · " + tr("shared by {shared_by}", { shared_by: r.shared_by })}</p>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}

type SharedFile = SharedRecordView["files"][number];

function Picture({ file }: { file: SharedFile }) {
  const q = useQuery({ queryKey: ["shared-file", file.uid], queryFn: () => sharedWithMeApi.file(file.uid), retry: false });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!q.data) return;
    const u = URL.createObjectURL(q.data);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [q.data]);
  return url ? <img src={url} alt={file.filename} className="max-h-72 rounded border border-slate-200" /> : null;
}

const shown = (v: unknown): string =>
  Array.isArray(v) ? v.map(shown).join(", ") : typeof v === "boolean" ? (v ? "Yes" : tr("No")) : String(v);

export function SharedRecordPage() {
  const { uid = "" } = useParams();
  const q = useQuery({ queryKey: ["shared-with-me", uid], queryFn: () => sharedWithMeApi.get(uid), retry: false });
  const save = useMutation({
    mutationFn: async (f: SharedFile) => {
      const u = URL.createObjectURL(await sharedWithMeApi.file(f.uid));
      const a = document.createElement("a");
      a.href = u; a.download = f.filename; a.click();
      setTimeout(() => URL.revokeObjectURL(u), 10_000);
    },
  });
  const r = q.data;
  const isPicture = (f: SharedFile) => /^image\/(png|jpeg|gif|webp)$/.test(f.mime_type ?? "");
  return (
    <Frame>
      <Link to="/shared" className="text-sm text-indigo-700 hover:underline">{tr("← Shared with me")}</Link>
      {q.isPending && <p className="text-sm text-slate-500">{tr("Loading…")}</p>}
      {q.isError && (
        <p className="text-sm text-red-600">
          {q.error instanceof ApiError && q.error.status === 404 ? tr("This is not shared with you, or no longer.") : tr("This could not be read. Try again in a moment.")}
        </p>
      )}
      {r && (
        <>
          <div>
            <h1 className="text-xl font-semibold text-slate-900">{r.name}</h1>
            <p className="text-sm text-slate-600">{builtIn(r.type ?? "")} · {r.key} · {r.workspace?.name}{r.shared_by && " · " + tr("shared by {shared_by}", { shared_by: r.shared_by })}</p>
          </div>
          <section aria-label={tr("Details")} className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
            {r.fields.length === 0 ? <p className="text-slate-500">{tr("No field to show.")}</p> : (
              <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[14rem_1fr]">
                {r.fields.map((f) => (
                  <div key={f.key} className="contents">
                    <dt className="text-slate-500">{builtIn(f.name)}</dt>
                    <dd className="whitespace-pre-line text-slate-900">
                      {f.records.length > 0
                        ? f.records.map((x, i) => <span key={x.uid}>{i > 0 && ", "}<Link to={`/shared/${x.uid}`} className="text-indigo-700 hover:underline">{x.name}</Link></span>)
                        : `${shown(f.value)}${f.unit ? ` ${f.unit}` : ""}`}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
          {r.files.length > 0 && (
            <section aria-label={tr("Files")} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
              <h2 className="font-semibold text-slate-900">{tr("Pictures and files")}</h2>
              <div className="flex flex-wrap gap-3">{r.files.filter(isPicture).map((f) => <Picture key={f.uid} file={f} />)}</div>
              <ul className="space-y-1">
                {r.files.map((f) => (
                  <li key={f.uid}><button type="button" onClick={() => save.mutate(f)} className="text-indigo-700 hover:underline">{f.filename}</button></li>
                ))}
              </ul>
              {save.isError && <p className="text-red-600">{tr("That file could not be read.")}</p>}
            </section>
          )}
        </>
      )}
    </Frame>
  );
}
