import { ask, askTyped } from "../../lib/dialogs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ApiError, workspacesApi } from "../../api/client";
import { CleanupOptions } from "../../api/types";
import { Tr, builtIn, tr } from "../../i18n";

export function WorkspaceIntegrity() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const queryClient = useQueryClient();
  // The name typed to delete orphaned objects (docs/dangerous-actions.md); an administrator may not be a member.
  const workspace = useQuery({ queryKey: ["workspace", workspaceId], queryFn: () => workspacesApi.get(workspaceId!),
                               enabled: !!workspaceId });
  const nameOf = (id: string) => workspace.data?.name ?? id;

  const report = useQuery({
    queryKey: ["integrity-report", workspaceId],
    queryFn: () => workspacesApi.integrityReport(workspaceId!),
    enabled: !!workspaceId,
  });

  const relinkMutation = useMutation({
    mutationFn: () => workspacesApi.relink(workspaceId!),
    onSuccess: (data) => {
      queryClient.setQueryData(["integrity-report", workspaceId], data.report);
    },
  });

  const cleanupMutation = useMutation({
    mutationFn: (options: CleanupOptions) =>
      workspacesApi.cleanup(workspaceId!, options, options.delete_orphaned_objects ? nameOf(workspaceId!) : undefined),
    onSuccess: (data) => {
      queryClient.setQueryData(["integrity-report", workspaceId], data.report);
    },
  });

  if (report.isError) {
    const forbidden = report.error instanceof ApiError && report.error.status === 403;
    return (
      <p className="text-sm text-red-600">
        {forbidden ? tr("Owners and admins only.") : tr("Failed to load the integrity report.")}
      </p>
    );
  }

  const data = report.data;

  return (
    <div className="max-w-4xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{tr("Data integrity")}</h1>
          <p className="mt-1 text-sm text-slate-500">
            <Tr text="Workspace <s/> — <a>back to workspaces</a>" tags={{ s: () => <span className="font-mono text-xs">{workspaceId}</span>, a: (c) => <Link to="/admin/workspaces" className="text-indigo-600 hover:underline">{c}</Link> }} />
          </p>
        </div>
        <button
          onClick={() => relinkMutation.mutate()}
          disabled={relinkMutation.isPending}
          className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {relinkMutation.isPending ? tr("Relinking…") : tr("Relink references")}
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-400">
        {tr("Relink re-resolves reference/user attribute values that don't currently point at a real target — by matching key/name (references) or email/name (users) — and rebuilds every object's inbound/outbound relation cache. It never deletes anything.")}
      </p>

      {relinkMutation.data && (
        <p className="mt-3 rounded border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
          {tr("Scanned {assets_scanned} object(s), updated {assets_updated} with {values_relinked} relinked value(s).", { assets_scanned: relinkMutation.data.relink.assets_scanned, assets_updated: relinkMutation.data.relink.assets_updated, values_relinked: relinkMutation.data.relink.values_relinked })}
        </p>
      )}
      {cleanupMutation.data && (
        <p className="mt-3 rounded border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
          {tr("Cleared {cleared_references} reference(s), deleted {deleted_orphaned_objects} orphaned object(s), removed {removed_dangling_relations} dangling relation(s).", { cleared_references: cleanupMutation.data.cleanup.cleared_references, deleted_orphaned_objects: cleanupMutation.data.cleanup.deleted_orphaned_objects, removed_dangling_relations: cleanupMutation.data.cleanup.removed_dangling_relations })}
        </p>
      )}

      {report.isLoading && <p className="mt-4 text-sm text-slate-500">{tr("Loading…")}</p>}

      {data && (
        <div className="mt-6 space-y-8">
          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                {tr("Missing link references ({missing_references})", { missing_references: data.counts.missing_references })}
              </h2>
              {data.counts.missing_references > 0 && (
                <button
                  onClick={async () => {
                    if (await ask(tr("Clear {missing_references} broken reference value(s)? Each is set to empty; the object itself is not touched otherwise.", { missing_references: data.counts.missing_references }))) {
                      cleanupMutation.mutate({ clear_missing_references: true });
                    }
                  }}
                  disabled={cleanupMutation.isPending}
                  className="text-xs text-red-600 hover:text-red-800 disabled:opacity-50"
                >
                  {tr("Clear all")}
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {tr("Attribute values that don't resolve to any existing object or user — most often a Jira import label never linked to a real record.")}
            </p>
            {data.missing_references.length === 0 ? (
              <p className="mt-2 text-sm text-slate-400">{tr("None found.")}</p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2">{tr("Object")}</th>
                      <th className="px-4 py-2">{tr("Attribute")}</th>
                      <th className="px-4 py-2">{tr("Value")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.missing_references.map((m, i) => (
                      <tr key={i}>
                        <td className="px-4 py-2">
                          <Link to={`/assets/${m.asset_uid}`} className="text-slate-900 hover:underline">
                            {m.asset_name}
                          </Link>{" "}
                          <span className="text-xs text-slate-400">({m.asset_key})</span>
                        </td>
                        <td className="px-4 py-2 text-slate-600">{m.attribute_name}</td>
                        <td className="px-4 py-2 font-mono text-xs text-red-700">{m.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                {tr("Dangling objects ({dangling_objects})", { dangling_objects: data.counts.dangling_objects })}
              </h2>
              {data.counts.dangling_objects > 0 && (
                <button
                  onClick={async () => {
                    if (await ask(tr("Remove {dangling_objects} relation(s) pointing at objects that are no longer visible? The target objects themselves are untouched.", { dangling_objects: data.counts.dangling_objects }), { danger: true })) {
                      cleanupMutation.mutate({ remove_dangling_relations: true });
                    }
                  }}
                  disabled={cleanupMutation.isPending}
                  className="text-xs text-red-600 hover:text-red-800 disabled:opacity-50"
                >
                  {tr("Remove all")}
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {tr("Relations pointing at an object that still exists but is no longer visible from this workspace — usually because a global flag was turned off.")}
            </p>
            {data.dangling_objects.length === 0 ? (
              <p className="mt-2 text-sm text-slate-400">{tr("None found.")}</p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2">{tr("From")}</th>
                      <th className="px-4 py-2">{tr("Relation")}</th>
                      <th className="px-4 py-2">{tr("To (hidden)")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.dangling_objects.map((d) => (
                      <tr key={d.relation_id}>
                        <td className="px-4 py-2">
                          <Link to={`/assets/${d.from_asset_uid}`} className="text-slate-900 hover:underline">
                            {d.from_asset_uid}
                          </Link>
                        </td>
                        <td className="px-4 py-2 text-slate-600">{builtIn(d.relation_type)}</td>
                        <td className="px-4 py-2 font-mono text-xs text-amber-700">{d.to_asset_uid}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                {tr("Orphaned objects ({orphaned_objects})", { orphaned_objects: data.counts.orphaned_objects })}
              </h2>
              {data.counts.orphaned_objects > 0 && (
                <button
                  onClick={async () => {
                    if (await askTyped(tr("Permanently delete {orphaned_objects} orphaned object(s)? This cannot be undone.", { orphaned_objects: data.counts.orphaned_objects }),
                                       nameOf(workspaceId!))) {
                      cleanupMutation.mutate({ delete_orphaned_objects: true });
                    }
                  }}
                  disabled={cleanupMutation.isPending}
                  className="text-xs text-red-600 hover:text-red-800 disabled:opacity-50"
                >
                  {tr("Delete all")}
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {tr("Objects with no inbound or outbound relation at all — completely disconnected from the rest of the graph. Not necessarily wrong, just worth a look.")}
            </p>
            {data.orphaned_objects.length === 0 ? (
              <p className="mt-2 text-sm text-slate-400">{tr("None found.")}</p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2">{tr("Name")}</th>
                      <th className="px-4 py-2">{tr("Key")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.orphaned_objects.map((o) => (
                      <tr key={o.asset_uid}>
                        <td className="px-4 py-2">
                          <Link to={`/assets/${o.asset_uid}`} className="text-slate-900 hover:underline">
                            {o.name}
                          </Link>
                        </td>
                        <td className="px-4 py-2 text-slate-500">{o.key}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
