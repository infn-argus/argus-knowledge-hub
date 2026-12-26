import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { areas, SideNav } from "../layout/AppShell";
import { renderWith } from "../test/render";

type Features = Parameters<typeof areas>[0];
const ALL = { equipment: true, map: true, beam_model: true } as unknown as Features;

describe("the main navigation", () => {
  it("lists the areas in a stable order: every day, exploring, now and then", () => {
    const by = (part: string) => areas(ALL, 0).filter((a) => a.part === part).map((a) => a.label);
    expect(by("day")).toEqual(["Ask ARGUS", "Home", "Assets", "Tickets", "Activities", "Documents"]);
    expect(by("explore")).toEqual(["Map and plans", "Connections", "Beam model"]);
    expect(by("rest")).toEqual(["To check", "Help centre", "Settings"]);
  });

  it("shows To check only while something is in it, also what is not urgent, or on its own page", () => {
    const shown = (path: string, ...a: [number, boolean?]) => {
      const { unmount } = renderWith(<SideNav items={areas(ALL, ...a)} />, { path });
      const there = !!screen.queryByRole("link", { name: /To check/ });
      unmount();
      return there;
    };
    expect(shown("/", 0)).toBe(false);
    expect(shown("/", 2)).toBe(true);
    expect(shown("/", 0, true)).toBe(true);
    expect(shown("/review", 0)).toBe(true);
  });

  it("keeps Map and plans current on the floor plans and in 3D", () => {
    renderWith(<SideNav items={areas(ALL, 0)} />, { path: "/plans/p1/3d" });
    expect(screen.getByRole("link", { name: /Map and plans/ })).toHaveAttribute("aria-current", "page");
  });

  it("leaves out what the workspace's packages do not provide", () => {
    const labels = areas({ equipment: false } as unknown as Features, 0).map((a) => a.label);
    expect(labels).toContain("Records");
    expect(labels).not.toContain("Map and plans");
    expect(labels).not.toContain("Beam model");
  });

  it("is a labelled navigation that marks the current area, also on its sub-pages", () => {
    renderWith(<SideNav items={areas(ALL, 3)} />, { path: "/tickets/board?type=x" });
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: /Tickets/ })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /Home/ })).not.toHaveAttribute("aria-current");
    expect(within(nav).getByLabelText("3 waiting")).toBeInTheDocument();
  });

  it("keeps Assets current on its tools and on object types", () => {
    renderWith(<SideNav items={areas(ALL, 0)} />, { path: "/labels" });
    expect(screen.getByRole("link", { name: /Assets/ })).toHaveAttribute("aria-current", "page");
  });
});
