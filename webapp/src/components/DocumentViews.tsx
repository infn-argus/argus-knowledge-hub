import { MenuButton, ViewSwitch } from "./browse/Browse";
import type { Rights } from "../lib/permissions";
import { DOCUMENT_TREE_PARAMS } from "../lib/viewLinks";
import { tr } from "../i18n";

export type DocumentView = "list" | "tree" | "board";

/** List | Tree | Board, as Tickets have List | Board and Assets List | Map: shared filters follow; Tree selection stays in Tree. */
export function DocumentViewSwitch({ current }: { current: DocumentView }) {
  return <ViewSwitch views={[
    { label: tr("List"), to: "/documents", current: current === "list", clearParams: DOCUMENT_TREE_PARAMS },
    { label: tr("Tree"), to: "/documents/tree", current: current === "tree" },
    { label: tr("Board"), to: "/documents/board", current: current === "board", clearParams: DOCUMENT_TREE_PARAMS },
  ]} />;
}

/** The documents' Tools menu, the same in every view. */
export function DocumentTools({ rights }: { rights: Rights }) {
  return <MenuButton label={tr("Tools")} items={[
    { to: "/documents/templates", label: tr("Templates"), hint: tr("The skeleton each document type starts from") },
    ...(rights.can_create_documents
      ? [{ to: "/documents/reshape", label: tr("Rework from raw text"), hint: tr("Notes, an e-mail or a transcript, rewritten as a draft") }]
      : []),
    { to: "/search/advanced?entity=documents", label: tr("Advanced query"), hint: tr("Combine conditions on any field") },
    { to: "/documents/suggestions", label: tr("Type suggestions"), hint: tr("Documents whose type looks wrong") },
  ]} />;
}
