import { useState } from "react";
import type { Asset } from "../../api/types";
import { assetDisplayName } from "../../lib/assetPresentation";
import { FullPage } from "../FullPage";
import { WhereCard } from "../WhereCard";
import { tr } from "../../i18n";

/** Where the record chosen in the list is, without leaving the list: the box of its own page. */
export function AssetPreviewWhere({ asset, canModify }: { asset: Asset; canModify: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} className="rounded border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50">{tr("Where it is")}</button>
    {open && <FullPage open title={tr("Placement · {asset}", { asset: assetDisplayName(asset) })} onClose={() => setOpen(false)}>
      <div className="p-4"><WhereCard uid={asset.uid} type={asset.type} editable={canModify} /></div>
    </FullPage>}
  </>;
}
