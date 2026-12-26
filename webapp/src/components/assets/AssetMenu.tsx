import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { assetsApi } from "../../api/client";
import type { Asset } from "../../api/types";
import { tr, trn } from "../../i18n";
import { assetDisplayName } from "../../lib/assetPresentation";
import { ask, notify } from "../../lib/dialogs";
import { ExportMenu } from "../ExportMenu";
import { FullPage } from "../FullPage";
import { LabelCode, printLabel } from "../LabelCode";
import { MENU_ITEM, MoreMenu } from "../MoreMenu";
import { RelationGraph } from "../RelationGraph";
import { TransferItemAction } from "../TransferItemAction";

/** The "⋯" of a record: the same on its page and beside it in the list. */
export function AssetMenu({ asset, mine }: { asset: Asset; /** Whether this workspace owns it, and the person may change it. */ mine: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [graph, setGraph] = useState(false);
  const [qr, setQr] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `${window.location.origin}/assets/${encodeURIComponent(asset.uid)}`;
  const name = assetDisplayName(asset);
  const remove = useMutation({
    mutationFn: () => assetsApi.delete(asset.uid),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      navigate("/assets/search");
    },
    onError: () => notify(tr("Delete failed."), "error"),
  });
  const askAndRemove = async () => {
    // Say what hangs on it first: a ticket loses its subject, a procedure the thing it describes.
    let hangs = "";
    try {
      const d = await assetsApi.dependents(asset.uid);
      const parts = [
        d.tickets ? trn(d.tickets, "{n} ticket ({open} open) will lose their asset", "{n} tickets ({open} open) will lose their asset", { open: d.open_tickets }) : "",
        d.documents ? trn(d.documents, "{n} document link will be removed", "{n} document links will be removed") : "",
        d.relations ? trn(d.relations, "{n} connection will go with it", "{n} connections will go with it") : "",
      ].filter(Boolean);
      if (parts.length) hangs = `\n\n${parts.join("; ")}.`;
    } catch { /* the question is still asked, without the counts */ }
    if (await ask(tr("Delete asset \"{name}\"? This cannot be undone.", { name: asset.name }) + hangs, { danger: true })) remove.mutate();
  };
  return (
    <>
      <MoreMenu>
        {(close) => (
          <>
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); setGraph(true); }}>{tr("See its connections drawn")}</button>
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { close(); setQr(true); }}>{tr("QR code")}</button>
            <ExportMenu kind="asset" uid={asset.uid} inMenu />
            {(mine || asset.is_global) && <TransferItemAction kind="asset" uid={asset.uid} buttonClassName={MENU_ITEM} />}
            {mine && (
              <button type="button" role="menuitem" disabled={remove.isPending} onClick={() => { close(); void askAndRemove(); }}
                      className={`${MENU_ITEM} !text-red-600 hover:!bg-red-50`}>{tr("Delete")}</button>
            )}
          </>
        )}
      </MoreMenu>
      {graph && <RelationGraph assetUid={asset.uid} onClose={() => setGraph(false)} />}
      {qr && (
        <FullPage open title={tr("ARGUS QR · {asset}", { asset: name })} onClose={() => setQr(false)}>
          <div className="space-y-4 p-6">
            <LabelCode type="qrcode" value={url} size={220} />
            <p className="break-all text-sm">{url}</p>
            <p className="text-xs text-slate-500">{tr("Opens this asset in ARGUS. A localhost URL is only suitable for a local test.")}</p>
            <button type="button" className="rounded bg-slate-900 px-3 py-2 text-sm text-white"
                    onClick={() => { setError(null); void printLabel({ type: "qrcode", value: url }, { name, key: asset.key }).catch(() => setError(tr("Could not prepare the print view."))); }}>
              {tr("Print QR label")}</button>
            {error && <p role="alert" className="text-red-700">{error}</p>}
          </div>
        </FullPage>
      )}
    </>
  );
}
