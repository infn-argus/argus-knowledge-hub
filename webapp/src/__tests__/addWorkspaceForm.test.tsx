import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AddWorkspaceForm } from "../components/AddWorkspaceForm";

vi.mock("../api/session", () => ({
  addProfile: vi.fn(), removeProfile: vi.fn(), defaultApiBaseUrl: () => "https://api.example.org/",
}));
vi.mock("../api/client", () => ({ checkHealth: vi.fn(async () => false), checkToken: vi.fn() }));

describe("AddWorkspaceForm", () => {
  it("signs in to the installation's server without showing or asking its address", async () => {
    const { checkHealth } = await import("../api/client");
    render(<AddWorkspaceForm onAdded={() => {}} />);
    expect(screen.queryByText(/server url/i)).toBeNull();
    expect(screen.queryByDisplayValue(/api\.example\.org/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Paste your Bearer token"), { target: { value: "t" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Could not reach the ARGUS server.")).toBeTruthy();
    expect(checkHealth).toHaveBeenCalledWith("https://api.example.org");
  });
});
