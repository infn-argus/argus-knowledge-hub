import { useQuery } from "@tanstack/react-query";
import { indoorApi, placesApi } from "../api/client";
import { tr } from "../i18n";
import { IndoorCard } from "./IndoorCard";
import { LocationCard } from "./LocationCard";

/** What is nowhere, and is not asked where it is. */
const NOWHERE = new Set(["Vendor", "Product Model", "Procurement Record", "Person", "Company", "Organization"]);

/** Where a record is, in one box: its room and floor plan (or what its "Located in" or its rack says), then the map.
 *  They used to be separate boxes, and one could say "in the hall" while the next said "not placed". */
export function WhereCard({ uid, type, editable }: { uid: string; type: string; editable: boolean }) {
  const indoors = useQuery({ queryKey: ["asset-indoors", uid], queryFn: () => indoorApi.indoors(uid), retry: false }).data;
  const map = useQuery({ queryKey: ["asset-location", uid], queryFn: () => placesApi.location(uid), retry: false }).data;
  if (!indoors && !map?.locatable) return null;
  const known = !!(indoors?.placement || indoors?.said_in || indoors?.spot || indoors?.contents.length
    || map?.hidden || map?.location || map?.route || map?.outline || map?.derived);
  if (!known && !map?.locatable && NOWHERE.has(type)) return null;
  return (
    <section aria-label={tr("Where it is")} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{tr("Where it is")}</h2>
      {!known && <p className="text-sm text-slate-500">{tr("Nobody has said where it is yet.")}</p>}
      <IndoorCard uid={uid} editable={editable} />
      <LocationCard uid={uid} editable={editable} />
    </section>
  );
}
