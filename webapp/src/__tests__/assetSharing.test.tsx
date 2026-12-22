import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sharingApi, type AssetSharesView } from "../api/client";
import { AssetSharing, ShareSelected } from "../components/AssetSharing";
import { renderWith } from "../test/render";

afterEach(() => vi.restoreAllMocks());

const view = (over: Partial<AssetSharesView> = {}): AssetSharesView => ({
  uid: "p", own: true, place: false, restricted: false, everyone: false, site_place: false, site: { id: "lnf", name: "LNF" },
  workspaces: [{ id: "lnf", name: "LNF" }, { id: "btf", name: "BTF" }], shares: [], ...over });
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
