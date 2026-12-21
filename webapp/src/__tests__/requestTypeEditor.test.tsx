import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AdminRequestType } from "../api/portalTypes";
import { RequestTypeEditor } from "../pages/site/ServiceDesk";

// "Copia chiavi" after its type split "Edificio e stanza" into "Edificio" and "Stanza".
const types = [{ uid: "keys", name: "Copia chiavi", fields: [
  { key: "Edificio", label: "Edificio", type: "reference" }, { key: "Stanza", label: "Stanza", type: "string" }] }];
const initial = { uid: "rt", slug: "copia-chiavi", name: "Copia chiavi", description: null, guidance: "Allegare il modulo.",
  schema_uid: "keys", fields: [{ key: "Edificio e stanza", label: "Edificio e stanza", required: true }],
  allow_attachments: true, active: true, position: 0, problems: [] } as AdminRequestType;

describe("Help centre › request type editor", () => {
  it("names a field its ticket type no longer has and leaves it out on save", () => {
    const onSave = vi.fn();
    render(<RequestTypeEditor ticketTypes={types} initial={initial} onSave={onSave} onCancel={() => {}} />);

    expect(screen.getByRole("note")).toHaveTextContent("No longer in the ticket type, removed when you save: Edificio e stanza.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Edificio" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      guidance: "Allegare il modulo.", fields: [{ key: "Edificio", label: "Edificio", required: false }] }));
  });

  it("says nothing when every chosen field is still in the type", () => {
    const onSave = vi.fn();
    render(<RequestTypeEditor ticketTypes={types} onSave={onSave} onCancel={() => {}}
                              initial={{ ...initial, fields: [{ key: "Stanza", label: "Stanza", required: true }] }} />);

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ fields: [{ key: "Stanza", label: "Stanza", required: true }] }));
  });
});
