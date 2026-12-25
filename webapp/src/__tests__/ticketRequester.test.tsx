/** A ticket sent from the help centre says who sent it by name, also when they are not a member of this workspace. */
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "../api/types";
import { IssueDetail } from "../pages/issues/Detail";
import { renderWith } from "../test/render";

vi.mock("react-router-dom", async (actual) => ({
  ...(await actual<typeof import("react-router-dom")>()),
  useParams: () => ({ uid: "t1" }),
}));

const ticket = {
  uid: "t1", key: "IT-7", workspace_id: "it", asset_uid: null, schema_uid: null, attributes: {}, title: "No network", description: null,
  state: "new", priority: null, assignee: null, labels: [], due_date: null, closed_at: null, created_by: "u-9", version: 1,
  created_at: "2026-12-01T09:00:00Z", updated_at: "2026-12-01T09:00:00Z", deleted_at: null, service_uid: "s-net", assigned_group_uid: null,
} as unknown as Issue;
const request = {
  service: { uid: "s-net", name: "Network" }, team: null, request_type_name: "Wi-Fi or network problem",
  requester: { id: "u-9", name: "Sara Conti", email: "sara@example.org" }, origin_name: "SPARC", route_reason: null, submitted: [],
  requester_status: { key: "received", label: "Received" }, services: [],
};
const open = (asked: unknown, members: unknown[] = []) => renderWith(<IssueDetail />, { cache: {
  '["issues","t1"]': ticket, '["issue-service-request","t1"]': asked, '["members"]': members,
  '["issue-history","t1"]': [{ uid: "h1", issue_uid: "t1", type: "created", author: "u-9", timestamp: "2026-12-01T09:00:00Z" }],
} });
const createdBy = () => screen.getByText("Created by").parentElement!.textContent;

describe("who a ticket was created by", () => {
  beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } }))); });

  it("is the requester's name when they are not a member here, in the history too", () => {
    open(request);
    expect(createdBy()).toContain("Sara Conti");
    expect(document.body.textContent).not.toContain("u-9");
  });

  it("is their e-mail address when no name is known", () => {
    open({ ...request, requester: { ...request.requester, name: null } });
    expect(createdBy()).toContain("sara@example.org");
  });

  it("is what was recorded for anybody else", () => {
    open({ ...request, requester: { ...request.requester, id: "u-1" } });
    expect(createdBy()).toContain("u-9");
  });
});
