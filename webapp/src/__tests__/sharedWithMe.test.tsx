import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes } from "react-router-dom";
import { ApiError, sharedWithMeApi, workspacesApi, type SharedRecord } from "../api/client";
import { SharedRecordPage, SharedWithMePage } from "../pages/shared/SharedWithMe";
import { renderWith } from "../test/render";

const pump: SharedRecord = { uid: "p", key: "P1", name: "Pump", type: "Vacuum Pump", status: "Active",
  workspace: { id: "lnf", name: "LNF" }, shared_by: "Ada", shared_at: "2026-12-22T10:00:00Z" };

beforeEach(() => { vi.spyOn(workspacesApi, "listMine").mockResolvedValue([]); });
afterEach(() => vi.restoreAllMocks());

describe("what is shared with a person", () => {
  it("lists it, with no way into a workspace they do not have", async () => {
    vi.spyOn(sharedWithMeApi, "list").mockResolvedValue({ email: "g@example.org", verified: true, records: [pump] });
    renderWith(<SharedWithMePage />);
    expect(await screen.findByRole("link", { name: "Pump" })).toHaveAttribute("href", "/shared/p");
    expect(screen.getByText(/shared by Ada/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Knowledge Hub/ })).toBeNull();
  });

  it("says why nothing shows when the address is not confirmed", async () => {
    vi.spyOn(sharedWithMeApi, "list").mockResolvedValue({ email: "g@example.org", verified: false, records: [] });
    renderWith(<SharedWithMePage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("does not confirm that g@example.org is yours");
  });

  const open = () => renderWith(<Routes><Route path="/shared/:uid" element={<SharedRecordPage />} /></Routes>, { path: "/shared/p" });

  it("shows one: fields by name, links to what is shared too, files, nothing that changes it", async () => {
    vi.spyOn(sharedWithMeApi, "get").mockResolvedValue({ ...pump,
      fields: [{ key: "flow", name: "Flow", type: "float", unit: "l/s", value: 3.5, records: [] },
               { key: "near", name: "Near", type: "reference", unit: null, value: null, records: [{ uid: "q", name: "Gauge" }] }],
      files: [{ uid: "f", filename: "manual.pdf", mime_type: "application/pdf", size_bytes: 3 }] });
    open();
    expect(await screen.findByText("3.5 l/s")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Gauge" })).toHaveAttribute("href", "/shared/q");
    expect(screen.getByRole("button", { name: "manual.pdf" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /edit|delete/i })).toBeNull();
  });

  it("says when it is no longer shared", async () => {
    vi.spyOn(sharedWithMeApi, "get").mockRejectedValue(new ApiError(404, null));
    open();
    expect(await screen.findByText("This is not shared with you, or no longer.")).toBeInTheDocument();
  });
});
