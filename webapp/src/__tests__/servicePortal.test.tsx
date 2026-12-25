import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, portalApi } from "../api/client";
import type { MyRequestDetail, PortalCatalogue, PortalForm } from "../api/portalTypes";
import { RequestDetail } from "../pages/portal/MyRequests";
import { RequestForm } from "../pages/portal/RequestForm";
import { SitePortal } from "../pages/portal/SitePortal";
import { renderWith } from "../test/render";

const params = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock("react-router-dom", async (actual) => ({
  ...(await actual<typeof import("react-router-dom")>()),
  useParams: () => params.value,
}));
afterEach(() => vi.restoreAllMocks());

const catalogue: PortalCatalogue = {
  site: { id: "lnf", name: "LNF" }, open: true, headline: "How can we help?", welcome: null,
  emergency: "Call 112", assistance: false, open_requests: 1,
  helpdesk: { uid: "rt-desk", slug: "desk", name: "Ask the service desk", description: null, allow_attachments: true },
  categories: [{ name: "IT", services: [{ uid: "s-net", slug: "net", name: "Network & connectivity",
    description: "Wi-Fi, VPN", hours: null, contact: null, request_types: [
      { uid: "rt-net", slug: "wifi", name: "Wi-Fi or network problem", description: "No connection", allow_attachments: true }] }] }],
  origins: [{ id: "sparc", name: "SPARC" }],
};
const form: PortalForm = {
  uid: "rt-net", slug: "wifi", name: "Wi-Fi or network problem", description: null, allow_attachments: true,
  guidance: "Check the cable first.",
  fields: [{ key: "building", label: "Building", help: null, required: true, type: "text", options: [] }],
  service: { uid: "s-net", name: "Network & connectivity", description: null, hours: null, contact: null, category: "IT" },
};

describe("the help centre", () => {
  it("shows categories, request types, the helpdesk, the emergency text and the way to my requests", async () => {
    params.value = { siteId: "lnf" };
    vi.spyOn(portalApi, "catalogue").mockResolvedValue(catalogue);
    renderWith(<SitePortal />);
    expect(await screen.findByRole("heading", { name: "How can we help?" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Wi-Fi or network problem/ })).toHaveAttribute("href", "/support/lnf/new/rt-net");
    expect(screen.getByRole("link", { name: /I'm not sure/ })).toHaveAttribute("href", "/support/lnf/new/helpdesk");
    expect(screen.getByText("Call 112")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /My requests|open request/ }).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Search for help"), { target: { value: "vpn" } });
    expect(screen.getByText(/1 matching request type/)).toBeInTheDocument();
    // A hyphenated word is found written either way: its parts alone are too short to be looked for.
    for (const q of ["wi-fi", "wifi"]) {
      fireEvent.change(screen.getByLabelText("Search for help"), { target: { value: q } });
      expect(screen.getByRole("link", { name: /Wi-Fi or network problem/ })).toBeInTheDocument();
    }
  });

  it("asked a question it has no article for, says where it looked, lets one choose where from, and offers Ask ARGUS", async () => {
    params.value = { siteId: "lnf" };
    vi.spyOn(portalApi, "catalogue").mockResolvedValue({ ...catalogue, assistance: true,
      origins: [{ id: "sparc", name: "SPARC" }, { id: "btf", name: "BTF" }] });
    const assist = vi.spyOn(portalApi, "assist").mockResolvedValue({ articles: [], ai: null, ai_available: false,
      ai_unavailable_reason: null, searched: [{ id: "sparc", name: "SPARC" }, { id: "lnf", name: "LNF" }] });
    renderWith(<SitePortal />);
    fireEvent.change(await screen.findByLabelText("Search for help"), { target: { value: "REDD cos'è?" } });
    expect(await screen.findByText("No article found in SPARC, LNF.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ask ARGUS/ })).toHaveAttribute("href", `/ask?draft=${encodeURIComponent("REDD cos'è?")}`);
    fireEvent.change(screen.getByLabelText("Asking from"), { target: { value: "btf" } });
    await waitFor(() => expect(assist).toHaveBeenLastCalledWith("lnf", "REDD cos'è?", "btf", false));
  });

  it("reviews the destination before sending, and a retry sends the same submission", async () => {
    params.value = { siteId: "lnf", requestTypeUid: "rt-net" };
    vi.spyOn(portalApi, "catalogue").mockResolvedValue(catalogue);
    vi.spyOn(portalApi, "form").mockResolvedValue(form);
    vi.spyOn(portalApi, "preview").mockResolvedValue({ request_type_uid: "rt-net", request_type_name: "Wi-Fi or network problem",
      service_name: "Network & connectivity", team_name: "Network team", provider_name: "LNF IT", helpdesk: false,
      reason: "You chose Network & connectivity.", version: "v1" });
    const submit = vi.spyOn(portalApi, "submit")
      .mockRejectedValueOnce(new ApiError(503, { detail: "unavailable" }))
      .mockResolvedValueOnce({ uid: "req-1", key: "IT-TCK-1", created: true, site_id: "lnf" });
    renderWith(<RequestForm />);
    expect(await screen.findByText("Check the cable first.")).toBeInTheDocument();
    const review = screen.getByRole("button", { name: "Review" });
    expect(review).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Summary/), { target: { value: "No network in room 12" } });
    fireEvent.change(screen.getByLabelText(/Building/), { target: { value: "B1" } });
    fireEvent.click(review);
    expect(await screen.findByText("Network team")).toBeInTheDocument();
    expect(screen.getByText("No network in room 12")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Send request" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    const [first, second] = submit.mock.calls.map((c) => c[1]);
    expect(second.submission_uid).toBe(first.submission_uid);
    expect(first).toMatchObject({ request_type_uid: "rt-net", origin_workspace_id: "sparc", fields: { building: "B1" },
      route_version: "v1" });
  });

  it("makes the web addresses in its texts links that open in a new tab, and leaves the rest as text", async () => {
    params.value = { siteId: "lnf", requestTypeUid: "rt-net" };
    vi.spyOn(portalApi, "catalogue").mockResolvedValue(catalogue);
    vi.spyOn(portalApi, "form").mockResolvedValue({ ...form,
      guidance: "New curtains: https://forms.example.org/view.php?id=1.\n(Rules: https://example.org/a_(b)) <b>no</b> javascript:alert(1)",
      service: { ...form.service, description: "Rooms: https://example.org/rooms, always." } });
    renderWith(<RequestForm />);
    const link = await screen.findByRole("link", { name: "https://forms.example.org/view.php?id=1" });
    expect(link).toHaveAttribute("href", "https://forms.example.org/view.php?id=1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByRole("link", { name: "https://example.org/a_(b)" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "https://example.org/rooms" })).toBeInTheDocument();
    expect(link.parentElement).toHaveTextContent("<b>no</b> javascript:alert(1)");
    expect(link.parentElement!.querySelectorAll("a")).toHaveLength(2);
  });

  it("links the addresses of a service's card without touching its request types", async () => {
    params.value = { siteId: "lnf" };
    const [cat] = catalogue.categories;
    vi.spyOn(portalApi, "catalogue").mockResolvedValue({ ...catalogue, categories: [{ ...cat,
      services: [{ ...cat.services[0], description: "Shipping: https://example.org/ship" }] }] });
    renderWith(<SitePortal />);
    expect(await screen.findByRole("link", { name: "https://example.org/ship" })).toHaveAttribute("href", "https://example.org/ship");
    expect(screen.getByRole("link", { name: /Wi-Fi or network problem/ })).toHaveAttribute("href", "/support/lnf/new/rt-net");
  });

  it("asks for a place of the site from a list that typing narrows, and sends its id", async () => {
    params.value = { siteId: "lnf", requestTypeUid: "rt-net" };
    const options = Array.from({ length: 12 }, (_, i) => ({ value: `b${i + 1}`, label: `Building ${i + 1} › Room A` }));
    vi.spyOn(portalApi, "catalogue").mockResolvedValue(catalogue);
    vi.spyOn(portalApi, "form").mockResolvedValue({ ...form, fields: [{ ...form.fields[0], type: "place", options }] });
    vi.spyOn(portalApi, "preview").mockResolvedValue({ request_type_uid: "rt-net", request_type_name: "Wi-Fi or network problem",
      service_name: "Network & connectivity", team_name: "Network team", provider_name: "LNF IT", helpdesk: false,
      reason: "You chose Network & connectivity.", version: "v1" });
    const submit = vi.spyOn(portalApi, "submit").mockResolvedValue({ uid: "req-1", key: "IT-TCK-1", created: true, site_id: "lnf" });
    renderWith(<RequestForm />);
    const select = await screen.findByRole("combobox", { name: /Building/ });
    expect(select.querySelectorAll("option")).toHaveLength(13);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find: Building" }), { target: { value: "room 12" } });
    expect(select.querySelectorAll("option")).toHaveLength(2);
    fireEvent.change(select, { target: { value: "b12" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Find: Building" }), { target: { value: "building 3" } });
    expect(select).toHaveValue("b12");
    fireEvent.change(screen.getByLabelText(/Summary/), { target: { value: "Leak" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    const sendButton = await screen.findByRole("button", { name: "Send request" });
    expect(screen.getByText("Building 12 › Room A")).toBeInTheDocument();
    fireEvent.click(sendButton);
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(submit.mock.calls[0][1]).toMatchObject({ fields: { building: "b12" } });
  });

  it("shows a request's public conversation and status, and sends a reply", async () => {
    params.value = { siteId: "lnf", uid: "req-1" };
    const detail: MyRequestDetail = {
      uid: "req-1", key: "IT-TCK-1", title: "No network", service_name: "Network & connectivity",
      request_type_name: "Wi-Fi or network problem", status: { category: "active", label: "In progress" },
      created_at: "2026-11-21T10:00:00Z", updated_at: "2026-11-21T11:00:00Z", site_id: "lnf", origin_name: "SPARC",
      unread: false, restricted: false, resolution: null, resolved_at: null, can_reply: true, can_reopen: false,
      description: "Port dark", submitted: [{ key: "building", label: "Building", value: "B1" }],
      conversation: [{ uid: "c1", body: "We are on our way.", created_at: "2026-11-21T11:00:00Z", mine: false, author_name: "Agent" }],
      attachments: [],
    };
    vi.spyOn(portalApi, "catalogue").mockResolvedValue(catalogue);
    vi.spyOn(portalApi, "get").mockResolvedValue(detail);
    const reply = vi.spyOn(portalApi, "reply").mockResolvedValue(detail);
    renderWith(<RequestDetail />);
    expect(await screen.findByText("We are on our way.")).toBeInTheDocument();
    expect(screen.getAllByText("In progress").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Add a reply"), { target: { value: "Thanks" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(reply).toHaveBeenCalledWith("lnf", "req-1", "Thanks"));
  });
});
