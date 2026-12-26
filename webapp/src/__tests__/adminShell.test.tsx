import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { directoryApi, workspacesApi } from "../api/client";
import type { Me } from "../api/types";
import { AdminShell } from "../layout/AdminShell";
import { SettingsPage } from "../pages/settings/Settings";
import { renderWith } from "../test/render";

let current: string | null = "btf";
vi.mock("../api/useCurrentWorkspaceId", () => ({ useCurrentWorkspaceId: () => current }));
afterEach(() => vi.restoreAllMocks());

const person = (over: Partial<Me>): Me => ({ auth_type: "oidc", workspace_id: null, user_id: "u", email: "a@infn.it",
  name: "A", is_admin: false, administered_sites: [], ...over });

function shell(me: Me, path = "/workspaces/btf/access") {
  vi.spyOn(workspacesApi, "me").mockResolvedValue(me);
  vi.spyOn(workspacesApi, "listMine").mockResolvedValue([
    { id: "lnf", name: "LNF", role: "site", site_id: null }, { id: "btf", name: "BTF", role: null, site_id: "lnf" },
    { id: "sparc", name: "SPARC", role: null, site_id: null }] as never);
  vi.spyOn(directoryApi, "myGroups").mockResolvedValue([]);
  renderWith(<AdminShell />, { path });
}

describe("the settings", () => {
  it("are in groups by what one wants to do, each page once, beside every one of them", async () => {
    shell(person({ is_admin: true, administered_sites: [{ id: "lnf", name: "LNF" }, { id: "lnl", name: "LNL" }] }));
    const has = async (group: string, ...pages: string[]) => {
      const box = await screen.findByRole("group", { name: group });
      expect(within(box).getAllByRole("link").map((a) => a.textContent)).toEqual(pages);
    };
    await has("People", "Access", "Groups", "Access check", "Permissions by area (advanced)", "Help centre destinations");
    await has("What we record", "Types", "Ready-made sets of types", "Product models and makers", "Shared lists", "Steps of a ticket",
              "Numbering", "Equipment classes", "Icons");
    await has("Bring in and send out", "Imports", "Move to another workspace", "Access for programs");
    await has("Artificial intelligence", "AI service");
    await has("Health and space", "Data check", "Space used", "Limits");
    const installation = await screen.findByRole("group", { name: "Whole installation" });
    expect(within(installation).getAllByRole("link")).toHaveLength(13);
    // An administrator sees the site of the workspace in hand, not every site.
    expect(screen.getByRole("group", { name: "Site LNF" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Site LNL" })).not.toBeInTheDocument();
  });

  it("are found on one page by what they do, and by the names they had", async () => {
    vi.spyOn(workspacesApi, "me").mockResolvedValue(person({ is_admin: true }));
    vi.spyOn(workspacesApi, "listMine").mockResolvedValue([{ id: "btf", name: "BTF", role: null, site_id: null }] as never);
    vi.spyOn(directoryApi, "myGroups").mockResolvedValue([]);
    renderWith(<SettingsPage />, { path: "/settings" });
    await screen.findByRole("region", { name: "Whole installation" });
    const find = (text: string) => {
      fireEvent.change(screen.getByRole("searchbox", { name: "Find a setting" }), { target: { value: text } });
      return screen.queryAllByRole("link").map((a) => a.getAttribute("href"));
    };
    expect(find("numbered")).toEqual(["/workspaces/btf/keys"]);
    expect(find("Global values")).toEqual(["/global-values"]);
    expect(find("robot token")).toEqual(["/workspaces/btf/robot-tokens"]);
    expect(find("nothing like this")).toEqual([]);
    expect(screen.getByText("No setting matches.")).toBeInTheDocument();
    expect(find("").length).toBeGreaterThan(30);
  });

  it("gives a site administrator their site whatever workspace is current, and nothing of the installation", async () => {
    current = "sparc";
    shell(person({ administered_sites: [{ id: "lnf", name: "LNF" }] }), "/workspaces/sparc/access");
    const site = await screen.findByRole("group", { name: "Site LNF" });
    expect(within(site).getByRole("link", { name: "Site-wide group access" })).toHaveAttribute("href", "/sites/lnf/group-access");
    expect(within(site).getByRole("link", { name: "Facilities" })).toHaveAttribute("href", "/sites/lnf/facilities");
    expect(screen.queryByRole("group", { name: "Whole installation" })).not.toBeInTheDocument();
    current = "btf";
  });

  it("shows no site to someone who administers none", async () => {
    shell(person({ catalogue_maintainer: true }));
    // Once /me has answered (the catalogue link comes from it), still no site.
    await screen.findByRole("link", { name: "Catalogue" });
    expect(screen.queryByRole("group", { name: /^Site / })).not.toBeInTheDocument();
  });

  it("says a site page applies to every facility at the site", async () => {
    shell(person({ administered_sites: [{ id: "lnf", name: "LNF" }] }), "/sites/lnf/administrators");
    expect(await screen.findByText(/applies to every facility at this site/)).toBeInTheDocument();
  });
});
