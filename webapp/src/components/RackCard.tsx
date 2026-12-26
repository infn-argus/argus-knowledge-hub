/** On a rack's page: its elevation and the way to its editor. */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { racksApi } from "../api/client";
import { RackElevation } from "./RackElevation";
import { Tr, tr } from "../i18n";

function SectionCard({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </div>
  );
}

/** Where a unit is in its rack: "U5", "U5–U6", on a shelf, or beside the units. */
export function unitsOf(w: { shelf_uid?: string | null; kind: string; start_u?: number | null; height_u: number }): string {
  return w.shelf_uid ? tr("on a shelf") : w.kind === "zero_u" || w.start_u == null ? "0U"
    : w.height_u <= 1 ? `U${w.start_u}` : `U${w.start_u}–U${w.start_u + w.height_u - 1}`;
}

/** A rack's elevation, and the way to its editor. A unit's rack is said in "Where it is" (IndoorCard). */
export function RackCard({ uid }: { uid: string }) {
  const navigate = useNavigate();
  const rack = useQuery({ queryKey: ["rack", uid], queryFn: () => racksApi.get(uid) });
  if (!rack.data) return null;
  return (
    <SectionCard title={tr("Rack elevation")}
                 action={<Link to={`/racks/${uid}`} className="text-xs text-indigo-600 hover:underline">{tr("Edit the rack")}</Link>}>
      {rack.data.mountings.length === 0 ? (
        <p className="text-sm text-slate-500">
          <Tr text="Nothing is mounted yet. <a>Open the editor</a> to place what is in it."
              tags={{ a: (c) => <Link to={`/racks/${uid}`} className="text-indigo-600 hover:underline">{c}</Link> }} />
        </p>
      ) : (
        <RackElevation view={rack.data} problems={rack.data.problems}
                       onSelect={(m) => m.asset && navigate(`/assets/${m.asset.uid}`)} />
      )}
    </SectionCard>
  );
}
