import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issuesApi, workflowApi } from "../api/client";
import { TicketSteps } from "../components/hub/WorkflowPanels";
import { worstLosses } from "../pages/graph/Explorer";
import { lookedFor } from "../pages/ai/Ask";
import { sure } from "../components/GuidedEntry";
import { renderWith } from "../test/render";

afterEach(() => vi.restoreAllMocks());
const states = [["new", "New", "open"], ["in_progress", "In progress", "active"], ["pending", "Pending", "waiting"], ["resolved", "Resolved", "done"], ["closed", "Closed", "done"]]
  .map(([key, name, category]) => ({ key, name, category }));
const moves = (state: string, requires: string[] = []) => ({ workflow: { uid: null, name: "Built-in" }, state, state_name: states.find((s) => s.key === state)!.name, states,
  transitions: states.filter((s) => s.key !== state).map((s) => ({ to: s.key, name: "Move", to_name: s.name, category: s.category, requires: s.category === "active" ? requires : [] })) });
const show = (state: string, assignee: string | null, requires: string[] = []) => renderWith(<TicketSteps ticketUid="t" assignee={assignee} />, { cache: {
  '["ticket-transitions","t"]': moves(state, requires), '["me"]': { auth_type: "oidc", user_id: "u1", is_admin: false },
  '["members","assignable"]': [{ user_id: "u1", name: "Sara Conti", email: "sara@example.org" }] } });

describe("a ticket's next step", () => {
  it("is to take it on while nobody has it: it becomes theirs and work starts, in one move", async () => {
    const move = vi.spyOn(workflowApi, "transition").mockResolvedValue({} as never);
    show("new", null, ["assignee"]);
    fireEvent.click(screen.getByRole("button", { name: "Take it on" }));
    await waitFor(() => expect(move).toHaveBeenCalledWith("t", { to: "in_progress", assignee: "u1" }));
  });
  it("only gives it a name where work cannot start without more", async () => {
    const move = vi.spyOn(workflowApi, "transition"), update = vi.spyOn(issuesApi, "update").mockResolvedValue({} as never);
    show("new", null, ["comment"]);
    fireEvent.click(screen.getByRole("button", { name: "Take it on" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("t", { assignee: "u1" }));
    expect(move).not.toHaveBeenCalled();
  });
  it("is not offered once somebody has it, nor on a finished one", () => {
    const one = show("in_progress", "u2");
    expect(screen.queryByRole("button", { name: "Take it on" })).toBeNull();
    one.unmount(); show("closed", null);
    expect(screen.queryByRole("button", { name: "Take it on" })).toBeNull();
  });
  it("puts the usual next state first and the rest in reach", () => {
    show("in_progress", "u1");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["→ Resolved", "→ New", "→ Pending", "⋯"]);
    fireEvent.click(screen.getByRole("button", { name: "Other states" }));
    expect(screen.getByRole("menuitem", { name: "→ Closed" })).toBeInTheDocument();
  });
});

it("a failure's affected objects are counted once each, by the worst they suffer", () => {
  const affected: { losses: Record<string, number> }[] = [{ losses: { function: 1, degradation: 2 } }, { losses: { degradation: 1 } }, { losses: { function: 1 } }];
  expect(worstLosses(affected)).toEqual([["function", 2], ["degradation", 1]]);
});
it("a lookup says what was looked for, not how", () => {
  expect(lookedFor({ query: "vacuum pump", scope: "workspace", limit: 5 })).toBe("vacuum pump");
  expect(lookedFor({ symptoms: ["BPM-1", "BPM-2"], healthy: ["PSU-1"] })).toBe("BPM-1, BPM-2");
});
it("only what was read surely is filled in without asking", () => {
  const s = { value: "x", label: null, evidence: null, confidence: 0.9, grounded: true, method: "model" };
  expect(sure(s)).toBe(true);
  expect(sure({ ...s, confidence: 0.3 })).toBe(false);
  expect(sure({ ...s, grounded: false })).toBe(false);
  expect(sure({ ...s, grounded: false, confidence: null, method: "draft" })).toBe(true);
});
