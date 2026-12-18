import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectOverviewSnapshot } from "@shared/protocol";
import * as api from "../../vscodeApi";
import { dashboardQueue, graphQueue, SpecActions } from "./specActions";

const snapshot: ProjectOverviewSnapshot = {
  projectHash: "p", name: "Test", path: "/test", status: "active", daemonLabel: "ok", updatedAt: 1,
  specs: [{ id: "z", name: "Zulu", status: "failed" }, { id: "a", name: "Alpha", status: "pending" },
    { id: "c", name: "Done", status: "completed" }],
  members: ["First", "Last"].map(name => ({ id: name, name, status: "pending" })),
  queues: [{ id: "11111111-1111-4111-8111-111111111111", name: "" }],
  counts: { total: 3, done: 1, failed: 1, active: 0, queued: 0, skipped: 0 },
  graphs: [{ id: "g", name: "Build", status: "idle", blocked: false, queueId: "11111111-1111-4111-8111-111111111111" }], activity: [], signals: [], specsByScope: [],
};

describe("Dashboard row Add", () => {
  const queueId = snapshot.queues[0].id;
  const graph = snapshot.graphs[0];
  const overview = {
    ...snapshot,
    graphs: [
      { ...graph, id: "unbound", queueId: undefined, name: "A", status: "running" },
      graph,
      { ...graph, id: "busy", name: "Z", status: "running" },
    ],
  };
  const update = { queueId, projectHash: "p", pending: true, requestId: "request" };
  const result = { type: "specActionResult", action: "queue", projectHash: "p", specId: "z",
    graphId: "busy", queueId, ok: true, message: "Queued" } as const;

  afterEach(() => vi.restoreAllMocks());

  it("keeps non-Dashboard submissions on their bound graph and posts once, routes failures, retries and waits for membership", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const actions = new SpecActions("p", () => {});
    const row = () => dashboardQueue(overview, { ...update, projectHash: "other" })("z", actions);
    const add = () => actions.submit("z", "queue", { ...overview.graphs[2], busy: true });
    add();
    add();
    const reader = vi.fn();
    actions.submit("z", "run", { ...graph, busy: false }, reader);
    expect(post.mock.calls).toEqual([[{ type: "queueSpec", projectHash: "p", specId: "z", graphId: "busy", queueId }]]);
    for (const patch of [{ projectHash: "other" }, { specId: "a" }, { graphId: "g" },
      { queueId: "other" }, { action: "run" as const }]) {
      actions.receive({ ...result, ...patch });
      expect(row().label).toBe("Queueing…");
      expect(row().disabled).toBe(true);
    }
    actions.receive({ ...result, ok: false, message: "Refused" });
    expect(row().result?.message).toBe("Refused");
    expect(row().disabled).toBe(false);
    add();
    actions.receive(result, overview.members);
    expect(row().label).toBe("Queued");
    row().add();
    expect(post).toHaveBeenCalledTimes(2);
    expect(reader).not.toHaveBeenCalled();
    expect(dashboardQueue({ ...overview, members: [snapshot.specs[0]] })("z", actions).disabled).toBe(true);
    expect(dashboardQueue({ ...overview, members: [] })("z", actions).disabled).toBe(false);
  });

  it("appends to the selected unbound queue with its complete expected order", () => {
    const change = vi.fn();
    const row = dashboardQueue({ ...snapshot, graphs: [], selectedQueueId: "b",
      queues: [...snapshot.queues, { id: "b", name: "Beta" }] }, undefined, change)("z", new SpecActions("p", () => {}));
    expect(row.hint).toBe("Add to Beta");
    row.add();
    expect(change).toHaveBeenCalledWith({ action: "add", queueId: "b", projectHash: "p", specId: "z",
      expected: ["First", "Last"], beforeSpecId: null, requestId: expect.any(String) });
  });

  it("keeps a reader submission exclusive and returns its result only to the reader", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const actions = new SpecActions("p", () => {});
    const reader = vi.fn();
    actions.submit("z", "queue", { ...graph, busy: false }, reader);
    dashboardQueue(overview)("z", actions).add();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toMatchObject({ graphId: "g" });
    actions.receive({ ...result, graphId: "g" }, overview.members);
    expect(reader).toHaveBeenCalledOnce();
    expect(dashboardQueue(overview)("z", actions).result).toBeUndefined();
  });

  it("guards offline, unavailable, duplicate and busy states at activation", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const actions = new SpecActions("p", () => {});
    const cases: Partial<ProjectOverviewSnapshot>[] = [
      { status: "offline" }, { queues: [] }, { graphsUnavailable: true },
      { members: undefined }, { queueError: "stale" }, { members: [snapshot.specs[0]] }, { clearingId: "z" },
    ];
    for (const patch of cases) {
      const row = dashboardQueue({ ...overview, ...patch })("z", actions);
      expect(row.disabled).toBe(true);
      row.add();
    }
    dashboardQueue(overview, update)("z", actions).add();
    expect(post).not.toHaveBeenCalled();
    expect(dashboardQueue(overview, { ...update, queueId: "other" })("z", actions).disabled).toBe(false);
  });
});

describe("Embedded graph destinations", () => {
  afterEach(() => vi.restoreAllMocks());
  const graph = { ...snapshot.graphs[0], busy: true, queueId: "hidden", queueName: "Hidden" };
  const otherQueueMemberIds = { hidden: [] as string[] };
  const overview = { ...snapshot, otherQueueMemberIds };

  it("uses target membership, scopes feedback and reconciles a fresh off-tab read", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const actions = new SpecActions("p", () => {});
    const row = graphQueue(overview);
    row("z", actions, graph).add();
    expect(post.mock.calls).toEqual([[{ type: "queueSpec", projectHash: "p", specId: "z",
      graphId: "g", queueId: "hidden" }]]);
    actions.receive({ type: "specActionResult", action: "queue", projectHash: "p", specId: "z",
      graphId: "g", queueId: "hidden", ok: true, message: "Queued" }, snapshot.members, otherQueueMemberIds);
    expect(row("z", actions, graph).result?.ok).toBe(true);
    const shared = row("z", actions, { ...graph, id: "shared" });
    expect(shared.result).toBeUndefined();
    expect(shared.hint).toBe("Already queued.");
    expect(row("z", actions, { ...snapshot.graphs[0], busy: false }).disabled).toBe(false);
    actions.refresh(snapshot.members, { hidden: [] });
    expect(actions.get("z")).toBeUndefined();
  });

  it("guards unknown, unbound, offline, duplicate and concurrent additions", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const actions = new SpecActions("p", () => {});
    const pending = { projectHash: "p", requestId: "r", queueId: "tab", specId: "z", pending: true };
    for (const row of [
      graphQueue(snapshot)("z", actions, graph),
      graphQueue(overview)("z", actions),
      graphQueue(overview)("z", actions, { ...graph, queueId: undefined }),
      graphQueue({ ...overview, status: "offline" })("z", actions, graph),
      graphQueue({ ...overview, otherQueueMemberIds: { hidden: ["z"] } })("z", actions, graph),
      graphQueue(overview, pending)("z", actions, graph),
    ]) {
      expect(row.disabled).toBe(true);
      row.add();
    }
    expect(post).not.toHaveBeenCalled();
  });
});
