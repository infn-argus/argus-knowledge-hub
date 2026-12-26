import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assetsApi } from "../api/client";
import type { Asset } from "../api/types";
import { AssetMenu } from "../components/assets/AssetMenu";
import { DialogHost } from "../lib/dialogs";
import { renderWith } from "../test/render";
vi.mock("../components/RelationGraph", () => ({ RelationGraph: ({ assetUid }: { assetUid: string }) => <p>Graph: {assetUid}</p> }));
vi.mock("../components/LabelCode", () => ({ LabelCode: ({ value }: { value: string }) => <div data-testid="qr-value">{value}</div>, printLabel: vi.fn() }));
const asset = { uid: "camera-uid", key: "LNFELINP-128744", name: "ccelicam06", type: "Camera", attributes: {} } as unknown as Asset;
const more = () => fireEvent.click(screen.getByRole("button", { name: "More actions" }));
afterEach(() => vi.restoreAllMocks());

describe("a record's “⋯” menu", () => {
  it("opens the graph and the QR code of the record", () => {
    renderWith(<AssetMenu asset={asset} mine />);
    more(); fireEvent.click(screen.getByRole("menuitem", { name: "See its connections drawn" }));
    expect(screen.getByText("Graph: camera-uid")).toBeInTheDocument();
    more(); fireEvent.click(screen.getByRole("menuitem", { name: "QR code" }));
    expect(screen.getByTestId("qr-value")).toHaveTextContent(`${window.location.origin}/assets/camera-uid`);
  });
  it("keeps Delete inside it, and asks first, saying what hangs on the record", async () => {
    vi.spyOn(assetsApi, "dependents").mockResolvedValue({ tickets: 2, open_tickets: 1, documents: 0, relations: 0 } as never);
    const remove = vi.spyOn(assetsApi, "delete").mockResolvedValue(undefined as never);
    renderWith(<><DialogHost /><AssetMenu asset={asset} mine /></>);
    expect(screen.queryByText("Delete")).toBeNull();
    more(); fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText(/2 tickets \(1 open\) will lose their asset/)).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, go ahead" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("camera-uid"));
  });
  it("offers another workspace's record neither Delete nor a copy, and closes on Escape", () => {
    renderWith(<AssetMenu asset={asset} mine={false} />);
    more();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(screen.queryByText("Copy/Move…")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
