import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route, Routes } from "react-router-dom";
import { assetsApi, directoryApi, schemasApi, sharingApi, workspacesApi, type AssetSharesView } from "../api/client";
import type { AppSchema, Asset } from "../api/types";
import { AssetSharing, ShareSelected } from "../components/AssetSharing";
import { AssetDetail } from "../pages/assets/Detail";
import { renderWith } from "../test/render";

afterEach(() => vi.restoreAllMocks());

const view = (over: Partial<AssetSharesView> = {}): AssetSharesView => ({
  uid: "p", own: true, place: false, restricted: false, everyone: false, site_place: false, site: { id: "lnf", name: "LNF" },
  workspaces: [{ id: "lnf", name: "LNF" }, { id: "btf", name: "BTF" }], shares: [], people: [], ...over });
const said = { id: 7, everything_inside: false, here: true, record: { uid: "p", key: "P1", name: "Pump" },
               to: { id: "btf", name: "BTF" }, in_force: true, records: 1, created_at: "2026-12-22T10:00:00Z" };

describe("sharing an asset inside the site", () => {
  it("shares it with chosen workspaces only", async () => {
    vi.spyOn(sharingApi, "of").mockResolvedValue(view());
    const share = vi.spyOn(sharingApi, "share").mockResolvedValue({ shared: 1, already: 0, ids: [7] });
    renderWith(<AssetSharing uid="p" canModify />);
    expect(await screen.findByText("Only this workspace sees it.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Share…" }));
    fireEvent.click(screen.getByLabelText("Only these workspaces"));
    expect(screen.getByRole("button", { name: "Share" })).toBeDisabled();              // nobody chosen yet
    fireEvent.click(screen.getByLabelText("BTF"));
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ record_uids: ["p"], to: ["btf"], everything_inside: false }));
  });

  it("shares it with people by address, and stops", async () => {
    const of = vi.spyOn(sharingApi, "of").mockResolvedValue(view());
    const people = vi.spyOn(sharingApi, "shareWithPeople").mockResolvedValue({ shared: 2, already: 0, ids: [1, 2] });
    const site = vi.spyOn(sharingApi, "share");
    const g = { description: null, email: null, source: "local", active: true, member_count: 3, workspaces: [] };
    vi.spyOn(directoryApi, "groups").mockResolvedValue([{ ...g, uid: "g1", name: "Vacuum service", home_site_id: "lnf" },
      { ...g, uid: "g2", name: "Elsewhere", home_site_id: "eli" }] as unknown as Awaited<ReturnType<typeof directoryApi.groups>>);
    const { unmount } = renderWith(<AssetSharing uid="p" canModify />);
    fireEvent.click(await screen.findByRole("button", { name: "Share…" }));
    fireEvent.click(screen.getByLabelText("Only these people or groups"));
    expect(screen.getByRole("button", { name: "Share" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("E-mail addresses"), { target: { value: "a@example.org, b@example.org" } });
    fireEvent.click(await screen.findByLabelText(/Vacuum service/));
    expect(screen.queryByLabelText(/Elsewhere/)).toBeNull();                          // another site's group
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(people).toHaveBeenCalledWith({ record_uids: ["p"], emails: ["a@example.org", "b@example.org"], group_uids: ["g1"], everything_inside: false }));
    expect(site).not.toHaveBeenCalled();
    unmount();
    of.mockResolvedValue(view({ people: [{ ...said, email: "a@example.org", group: null, reaches: 0 },
      { ...said, id: 8, email: null, group: { uid: "g1", name: "Vacuum service" }, reaches: 3 }] }));
    const stop = vi.spyOn(sharingApi, "stopPerson").mockResolvedValue({ id: 7, stopped: true });
    renderWith(<AssetSharing uid="p" canModify />);
    expect(await screen.findByText(/nobody has signed in with this address/)).toBeInTheDocument();
    expect(screen.getByText("Group Vacuum service")).toBeInTheDocument();
    expect(screen.queryByText("Only this workspace sees it.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing with a@example.org" }));
    await waitFor(() => expect(stop).toHaveBeenCalledWith(7));
  });

  it("lists the others' related records before it stops", async () => {
    vi.spyOn(sharingApi, "of").mockResolvedValue(view({ shares: [said] }));
    const stop = vi.spyOn(sharingApi, "stop")
      .mockResolvedValueOnce({ id: 7, preview: true, related: [{ uid: "b", key: "B1", name: "BTF magnet", workspace_id: "btf" }] })
      .mockResolvedValueOnce({ id: 7, stopped: true });
    renderWith(<AssetSharing uid="p" canModify />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop sharing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("btf: B1 · BTF magnet");
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing anyway" }));
    await waitFor(() => expect(stop).toHaveBeenLastCalledWith(7, true));
  });

  it("on another workspace's room shares only what is ours in it, and shows nothing where there is no site", async () => {
    const of = vi.spyOn(sharingApi, "of").mockResolvedValue(view({ own: false, place: true }));
    const share = vi.spyOn(sharingApi, "share").mockResolvedValue({ shared: 1, already: 0, ids: [8] });
    const { unmount } = renderWith(<AssetSharing uid="room" canModify />);
    fireEvent.click(await screen.findByRole("button", { name: "Share our assets in here…" }));
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ record_uids: ["room"], to: null, everything_inside: true }));
    unmount();
    of.mockResolvedValue(null);
    renderWith(<AssetSharing uid="x" canModify />);
    await waitFor(() => expect(of).toHaveBeenCalledWith("x"));
    expect(screen.queryByText("Sharing")).toBeNull();
  });

  it("says why it is seen, and offers no change to who may not make it", async () => {
    vi.spyOn(sharingApi, "of").mockResolvedValue(view({ shares: [{ ...said, here: false, everything_inside: true,
      record: { uid: "r", key: "R", name: "Hall 3" }, to: null }] }));
    renderWith(<AssetSharing uid="p" canModify={false} />);
    expect(await screen.findByRole("link", { name: "Hall 3" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shares a selection", async () => {
    vi.spyOn(sharingApi, "of").mockResolvedValue(view());
    const share = vi.spyOn(sharingApi, "share").mockResolvedValue({ shared: 2, already: 0, ids: [1, 2] });
    const done = vi.fn();
    renderWith(<ShareSelected selected={new Set(["a", "b"])} onDone={done} />);
    fireEvent.click(await screen.findByRole("button", { name: "Share…" }));
    fireEvent.click(screen.getByRole("button", { name: "Share 2 assets" }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ record_uids: ["a", "b"], to: null, everything_inside: false }));
    await waitFor(() => expect(done).toHaveBeenCalled());
  });
});

describe("a record another workspace shares", () => {
  const record = (workspace_id: string) => ({
    uid: "p", workspace_id, schema_uid: "btf:pump", key: "P1", name: "Pump one", type: "Vacuum Pump", avatar_icon_uid: null,
    attributes: { serial: "SN-42" }, inbound_relations: [], outbound_relations: [], is_global: false, record_status: "Active",
    deleted_at: null, created_at: "2026-12-10T00:00:00Z", updated_at: "2026-12-10T00:00:00Z" }) as Asset;
  const type = { uid: "btf:pump", name: "Vacuum Pump", parent_schema_uid: null, applies_to: "objects",
                 attributes: [{ key: "serial", name: "Serial number", type: "string" }] } as unknown as AppSchema;
  const open = (workspace_id: string) => {
    vi.spyOn(workspacesApi, "me").mockResolvedValue({ workspace_id: "lnf" } as never);
    vi.spyOn(assetsApi, "get").mockResolvedValue(record(workspace_id));
    vi.spyOn(schemasApi, "list").mockResolvedValue([]);
    const chain = vi.spyOn(assetsApi, "typeChain").mockResolvedValue([type]);
    const own = vi.spyOn(schemasApi, "get").mockResolvedValue(type);
    renderWith(<Routes><Route path="/assets/:uid" element={<AssetDetail />} /></Routes>, { path: "/assets/p" });
    return { chain, own };
  };

  it("shows its fields, by their names, and nothing that would change it", async () => {
    const { chain } = open("btf");
    expect(await screen.findByText("Serial number")).toBeInTheDocument();
    expect(screen.getByText("SN-42")).toBeInTheDocument();
    expect(chain).toHaveBeenCalledWith("p");
    for (const name of ["Edit"]) expect(screen.queryByRole("link", { name })).toBeNull();
    for (const name of ["Delete", "Upload", "+ Upload", "Comment"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("offers them on this workspace's own", async () => {
    const { chain } = open("lnf");
    expect(await screen.findByText("Serial number")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
    expect(chain).not.toHaveBeenCalled();
  });
});
