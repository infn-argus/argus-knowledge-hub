import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { indoorApi } from "../api/client";
import { PlansPage } from "../pages/map/PlansPage";
import { renderWith } from "../test/render";

afterEach(() => vi.restoreAllMocks());

const plan = (uid: string, place: string, floor: string | null, name: string) => ({ uid, name, on_map: true,
  place: { uid: place, key: place, name: place }, level: floor ? { uid: floor, place_uid: place, name: floor, ordinal: 0, elevation_m: null, height_m: null } : null });

it("lists every floor plan by its building, each opened as a plan or in 3D, and finds one by building or floor", async () => {
  vi.spyOn(indoorApi, "plans").mockResolvedValue([plan("a", "Building 2", "Ground floor", "Ground floor"), plan("b", "Building 2", "First floor", "Survey"),
    plan("c", "Hall", null, "Drawing")] as never);
  renderWith(<PlansPage />, { path: "/plans" });
  const building = (await screen.findByRole("link", { name: "Building 2" })).closest("li") as HTMLElement;
  expect(within(building).getByRole("link", { name: "Ground floor" })).toHaveAttribute("href", "/plans/a");
  expect(within(building).getByRole("link", { name: "First floor · Survey" })).toHaveAttribute("href", "/plans/b");
  expect(within(building).getByRole("link", { name: "Survey in 3D" })).toHaveAttribute("href", "/plans/b/3d");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "2 first" } });
  expect(screen.queryByRole("link", { name: "Ground floor" })).toBeNull();
  expect(screen.getByRole("link", { name: "First floor · Survey" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Hall" })).toBeNull();
});
