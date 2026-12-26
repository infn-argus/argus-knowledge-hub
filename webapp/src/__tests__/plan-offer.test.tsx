import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indoorApi, placesApi, type IndoorView } from "../api/client";
import { IndoorCard } from "../components/IndoorCard";
import { DialogHost } from "../lib/dialogs";
import { renderWith } from "../test/render";

vi.mock("../components/PlanView", () => ({
  PlanView: () => <div data-testid="plan" />,
  usePlanImage: () => ({ data: null }),
  NorthArrow: () => null,
}));

afterEach(() => vi.restoreAllMocks());

const offer = {
  place: { uid: "room", key: "R-1", name: "Network Room (MDF)", type: "Room" },
  plans: [{ uid: "pl", name: "Hub Building — ground floor", level: "Ground floor", place: { uid: "hub", name: "Hub Building" } }],
};
const view: IndoorView = { uid: "sw", placement: null, in: [], contents: [], history: [], spot: null, plan_offer: offer };

function mocks() {
  vi.spyOn(placesApi, "location").mockResolvedValue({ uid: "sw", hidden: false } as never);
  vi.spyOn(indoorApi, "indoors").mockResolvedValue(view);
  vi.spyOn(indoorApi, "levels").mockResolvedValue({ levels: [], plans: [{ uid: "pl", name: "Hub Building — ground floor",
    width_px: 600, height_px: 360, level: null, place: { uid: "hub", name: "Hub Building" } } as never] });
}

describe("a record said to be in a place that has a floor plan", () => {
  it("is offered that plan, and putting it there starts in that place on that plan", async () => {
    mocks();
    renderWith(<IndoorCard uid="sw" editable />);
    const banner = await screen.findByText(/which has a floor plan/);
    expect(banner).toHaveTextContent("Network Room (MDF)");
    fireEvent.click(screen.getByRole("button", { name: "Put it on the plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Say where it is" });
    expect(dialog).toHaveTextContent("Network Room (MDF)");
    await waitFor(() => expect(screen.getAllByRole("combobox").map((c) => (c as HTMLSelectElement).value)).toContain("pl"));
  });

  it("is asked about it right after it is created", async () => {
    mocks();
    renderWith(<><DialogHost /><IndoorCard uid="sw" editable /></>, { path: "/assets/sw?onplan=ask" });
    expect(await screen.findByText(/Network Room \(MDF\) has a floor plan\. Put it on the floor plan Hub Building — ground floor now\?/))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(await screen.findByRole("dialog", { name: "Say where it is" })).toBeInTheDocument();
  });

  it("takes a point typed in pixels, and the way it faces, as what is saved", async () => {
    mocks();
    const save = vi.spyOn(indoorApi, "setIndoors").mockResolvedValue({} as never);
    renderWith(<IndoorCard uid="sw" editable />);
    fireEvent.click(await screen.findByRole("button", { name: "Put it on the plan" }));
    fireEvent.change(await screen.findByLabelText("Point x, pixels"), { target: { value: "120.5" } });
    fireEvent.change(screen.getByLabelText("Point y, pixels"), { target: { value: "80" } });
    fireEvent.change(await screen.findByLabelText("Facing, degrees"), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][1]).toMatchObject({ plan_uid: "pl", x: 120.5, y: 80, rotation: 90 });
  });

  it("once saved, has the page read its relations and connections again", async () => {
    mocks();
    vi.spyOn(indoorApi, "setIndoors").mockResolvedValue({} as never);
    const shown = ['["relations"]', '["hub-asset","sw"]', '["assets","sw"]'];
    const { client } = renderWith(<IndoorCard uid="sw" editable />, { cache: Object.fromEntries(shown.map((k) => [k, []])) });
    fireEvent.click(await screen.findByRole("button", { name: "Put it on the plan" }));
    fireEvent.change(await screen.findByLabelText("Point x, pixels"), { target: { value: "120" } });
    fireEvent.change(screen.getByLabelText("Point y, pixels"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(shown.filter((k) => !client.getQueryState(JSON.parse(k))?.isInvalidated)).toEqual([]));
  });

  it("is not offered it on a page that only reads", async () => {
    mocks();
    renderWith(<IndoorCard uid="sw" editable={false} />);
    await waitFor(() => expect(indoorApi.levels).toHaveBeenCalled());
    expect(screen.queryByText(/which has a floor plan/)).toBeNull();
  });
});
