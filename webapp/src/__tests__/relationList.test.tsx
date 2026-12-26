import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RelationList, RELATIONS_SHOWN } from "../pages/assets/Detail";
import { renderWith } from "../test/render";

const rel = (i: number, kind: string) => ({ id: i, relation_type: kind, from_asset_uid: `r${i}`, to_asset_uid: "area", derivation: null });

describe("a record's relations when there are many (an area with its racks, a switch with its ports)", () => {
  it("shows each kind with its count and its first few, the rest on request", () => {
    const rows = [...Array.from({ length: 12 }, (_, i) => rel(i, "located in")), rel(99, "part of")];
    renderWith(<RelationList relations={rows} other={(r) => r.from_asset_uid} name={(u) => `Rack ${u}`}
                             outbound={false} onRemove={vi.fn()} />);
    expect(screen.getByText("located in (12)")).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(RELATIONS_SHOWN + 1);   // five racks, and the one "part of"
    fireEvent.click(screen.getByRole("button", { name: "show all 12 “located in”" }));
    expect(screen.getAllByRole("link")).toHaveLength(13);
    fireEvent.click(screen.getByRole("button", { name: "show fewer" }));
    expect(screen.getAllByRole("link")).toHaveLength(RELATIONS_SHOWN + 1);
  });

  it("says each as a sentence about the record in hand, from either end", () => {
    const list = (kind: string, outbound: boolean) =>
      <RelationList relations={[rel(1, kind)]} other={() => "x"} name={() => "Pump IP-1"} outbound={outbound} />;
    const { container } = renderWith(<>{list("feeds", true)}{list("feeds", false)}{list("aligned with", true)}{list("aligned with", false)}</>);
    expect([...container.querySelectorAll("[data-relation-kind]")].map((x) => x.textContent)).toEqual([
      "This feeds Pump IP-1", "Pump IP-1 feeds this",
      "aligned with → Pump IP-1", "Pump IP-1 → aligned with",   // a kind a workspace made: its name, and an arrow
    ]);
  });

  it("does not hide a single one behind a button", () => {
    const rows = Array.from({ length: RELATIONS_SHOWN + 1 }, (_, i) => rel(i, "powers"));
    renderWith(<RelationList relations={rows} other={(r) => r.to_asset_uid} name={() => "Pump"}
                             outbound onRemove={vi.fn()} />);
    expect(screen.getAllByRole("link")).toHaveLength(RELATIONS_SHOWN + 1);
    expect(screen.queryByRole("button", { name: /show all/ })).toBeNull();
  });
});
