import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ApiError, quotasApi, workspacesApi } from "../../api/client";
import { Card } from "../admin/Statistics";
import { QuotaBar, shown } from "../admin/Quotas";
import { Tr, tr } from "../../i18n";

/** A workspace's quotas and what it uses, for its administrators. Set by the instance's (Administration → Quotas). */
export function WorkspaceQuotas() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me });
  const q = useQuery({ queryKey: ["workspace-quotas", workspaceId], queryFn: () => quotasApi.workspace(workspaceId!),
                       enabled: !!workspaceId, retry: false });
  if (q.isError) {
    const forbidden = q.error instanceof ApiError && q.error.status === 403;
    return <p className="text-sm text-red-600">{forbidden ? tr("The workspace's administrators only.") : tr("Could not load its quotas.")}</p>;
  }
  if (!q.data) return <p className="text-sm text-slate-500">{tr("Loading…")}</p>;
  return (
    <div className="max-w-4xl space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">{tr("Quotas")}</h1>
        <p className="text-sm text-slate-600">{me.data?.is_admin ? <Tr text="What this workspace may hold and use. Past a quota ARGUS refuses what would add to it and says when it frees up; reading, editing and deleting always work, so deleting makes room. <a>Change them in Administration → Quotas.</a>" tags={{ a: (c) => <Link to="/admin/quotas" className="underline">{c}</Link> }} /> : tr("What this workspace may hold and use. Past a quota ARGUS refuses what would add to it and says when it frees up; reading, editing and deleting always work, so deleting makes room. The instance's administrators set them.")}</p>
      </div>
      <Card title={tr("Its quotas")}>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500"><tr><th className="py-1">{tr("Quota")}</th><th>{tr("What it counts")}</th><th className="w-56">{tr("Used")}</th><th>{tr("From")}</th></tr></thead>
          <tbody>
            {q.data.quotas.map((r) => (
              <tr key={r.key} className="border-t border-slate-100">
                <td className="py-1.5 font-medium">{r.label}</td>
                <td className="text-xs text-slate-600">{r.what}</td>
                <td>{r.key === "file_bytes" ? <span className="text-xs">{tr("{unit} at most", { unit: shown(r.unit, r.limit) })}</span> : <QuotaBar q={r} />}</td>
                <td className="text-xs text-slate-500">{r.source === "workspace" ? tr("its own") : tr("the default")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

/** At 80% of a quota, and at 100%: said to the workspace's administrators wherever they administer it. */
export function QuotaBanner({ workspaceId }: { workspaceId: string }) {
  const q = useQuery({ queryKey: ["workspace-quotas", workspaceId], queryFn: () => quotasApi.workspace(workspaceId),
                       retry: false, staleTime: 60_000 });
  const near = (q.data?.quotas ?? []).filter((r) => r.level === "warn" || r.level === "over");
  if (near.length === 0) return null;
  const over = near.some((r) => r.level === "over");
  return (
    <div role="status" className={`rounded border px-3 py-2 text-sm ${over ? "border-rose-200 bg-rose-50 text-rose-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}>
      {over ? <Tr text={"A quota of this workspace is reached: {value}. <a>See its quotas</a>"} values={{ value: near.map((r) => `${r.label} ${shown(r.unit, r.used)} of ${shown(r.unit, r.limit)}`).join(" · ") }} tags={{ a: (c) => <Link to={`/workspaces/${workspaceId}/quotas`} className="underline">{c}</Link> }} /> : <Tr text={"A quota of this workspace is near: {value}. <a>See its quotas</a>"} values={{ value: near.map((r) => `${r.label} ${shown(r.unit, r.used)} of ${shown(r.unit, r.limit)}`).join(" · ") }} tags={{ a: (c) => <Link to={`/workspaces/${workspaceId}/quotas`} className="underline">{c}</Link> }} />}
    </div>
  );
}
