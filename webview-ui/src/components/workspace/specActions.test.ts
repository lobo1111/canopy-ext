import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectOverviewSnapshot } from "@shared/protocol";
import { PROJECT_HIDDEN_QUEUE_REASON } from "@shared/protocol";
import * as api from "../../vscodeApi";
import { dashboardQueue, graphQueue, SpecActions } from "./specActions";

const snapshot: ProjectOverviewSnapshot = {
  projectHash: "p", name: "Test", path: "/test", status: "active", daemonLabel: "ok", updatedAt: 1,
  specs: [{ id: "z", name: "Zulu", status: "failed" }, { id: "a", name: "Alpha", status: "pending" },
    { id: "c", name: "Done", status: "completed" }],
  members: ["First", "Last"].map(name => ({ id: name, name, status: "pending" })),
  hiddenQueues: [],
  queues: [{ id: "11111111-1111-4111-8111-111111111111", name: "Build" }],
  counts: { total: 3, done: 1, failed: 1, active: 0, queued: 0, skipped: 0 },
  graphs: [{ id: "g", name: "Build", status: "idle", blocked: false, queueId: "11111111-1111-4111-8111-111111111111" }], activity: [], signals: [], specsByScope: [],
};

describe("Dashboard row Add", () => {
  const queueId = snapshot.queues[0].id;
  const graph = snapshot.graphs[0];
  const overview = {
    ...snapshot,
    graphs: [
      { ...graph, id: "unbound", queueId: undefined, name: "A", status: "running" as const },
      graph,
      { ...graph, id: "busy", name: "Z", status: "running" as const },
    ],
  };
  const update = { queueId, projectHash: "p", pending: true, requestId: "request", graphId: "g" };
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
    // Reader/submit entry is on graph "busy"; Dashboard row for Build stays independent.
    const busyRow = () => dashboardQueue(overview, { ...update, projectHash: "other" })("z", actions, "busy");
    actions.receive({ ...result, ok: false, message: "Refused" });
    expect(busyRow().result?.message).toBe("Refused");
    expect(busyRow().disabled).toBe(false);
    add();
    // Confirm queued via same-named membership for graph Z (busy), not via SpecActions entry alone.
    const queuedOverview = {
      ...overview,
      queues: [...overview.queues, { id: "z-q", name: "Z" }],
      otherQueueMemberIds: { "z-q": [snapshot.specs[0].id] },
    };
    actions.receive(result, overview.members, queuedOverview.otherQueueMemberIds);
    expect(dashboardQueue(queuedOverview)("z", actions, "busy").label).toBe("Queued");
    dashboardQueue(queuedOverview)("z", actions, "busy").add();
    expect(post).toHaveBeenCalledTimes(2);
    expect(reader).not.toHaveBeenCalled();
    expect(dashboardQueue(queuedOverview)("z", actions, "busy").disabled).toBe(true);
    expect(dashboardQueue({ ...overview, members: [] })("z", actions, "g").disabled).toBe(false);
  });

  it("posts graphId for the selected graph and allows Add when the same-named queue is missing", () => {
    const change = vi.fn();
    const row = dashboardQueue({
      ...snapshot,
      queues: [],
      graphs: [{ id: "g", name: "Build", status: "idle", blocked: false }],
    }, undefined, change)("z", new SpecActions("p", () => {}));
    expect(row.hint).toBe("Add to Build");
    expect(row.disabled).toBe(false);
    row.add();
    expect(change).toHaveBeenCalledWith({
      action: "add", graphId: "g", queueId: undefined, projectHash: "p", specId: "z",
      expected: [], beforeSpecId: null, requestId: expect.any(String),
    });
  });

  it("appends to the same-named queue with its complete expected order", () => {
    const change = vi.fn();
    const row = dashboardQueue({
      ...snapshot,
      queues: [...snapshot.queues, { id: "b", name: "Beta" }],
      graphs: [
        { id: "g", name: "Build", status: "idle", blocked: false, queueId: snapshot.queues[0].id },
        { id: "beta", name: "Beta", status: "idle", blocked: false, queueId: "b" },
      ],
      otherQueueMemberIds: { b: [] },
    }, undefined, change)("z", new SpecActions("p", () => {}), "beta");
    expect(row.hint).toBe("Add to Beta");
    row.add();
    expect(change).toHaveBeenCalledWith({
      action: "add", graphId: "beta", queueId: "b", projectHash: "p", specId: "z",
      expected: [], beforeSpecId: null, requestId: expect.any(String),
    });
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

  it("guards offline, empty graphs, unavailable, duplicate and busy states at activation", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const actions = new SpecActions("p", () => {});
    const cases: Partial<ProjectOverviewSnapshot>[] = [
      { status: "offline" }, { graphs: [] }, { graphsUnavailable: true },
      { members: undefined }, { queueError: "stale" },
      { members: [snapshot.specs[0]] }, { clearingId: "z" },
    ];
    for (const patch of cases) {
      // Pin Build so membership gates apply to the same-named visible queue.
      const row = dashboardQueue({ ...overview, ...patch })("z", actions, "g");
      expect(row.disabled).toBe(true);
      row.add();
    }
    // Graph with no same-named queue yet stays enabled (host lazy-creates).
    expect(dashboardQueue({
      ...overview,
      queues: [],
      graphs: [{ id: "g", name: "Build", status: "idle", blocked: false }],
    })("z", actions, "g").disabled).toBe(false);
    dashboardQueue(overview, update)("z", actions, "g").add();
    expect(post).not.toHaveBeenCalled();
    expect(dashboardQueue(overview, { ...update, graphId: "other" })("z", actions, "g").disabled).toBe(true);
  });
});

it("checks membership and expected order only for the chosen same-named destination", () => {
  const change = vi.fn();
  const actions = new SpecActions("p", () => {});
  const overview = {
    ...snapshot,
    queues: [...snapshot.queues, { id: "b", name: "Beta" }],
    graphs: [
      snapshot.graphs[0],
      { id: "beta", name: "Beta", status: "idle", blocked: false, queueId: "b" },
    ],
    otherQueueMemberIds: { b: ["terminal", "a"], hidden: [] },
  };
  const row = dashboardQueue(overview, undefined, change);
  expect(row("First", actions, "g").hint).toBe("Already queued in Build");
  expect(row("z", actions, "g").disabled).toBe(false);
  expect(row("a", actions, "beta").hint).toBe("Already queued in Beta");
  row("a", actions, "beta").add();
  const unknown = dashboardQueue({ ...overview, otherQueueMemberIds: {} }, undefined, change)("z", actions, "beta");
  expect(unknown.hint).toContain("Refresh");
  unknown.add();
  expect(change).not.toHaveBeenCalled();
  expect(row("First", actions, "g").disabled).toBe(true);
  row("First", actions, "beta").add();
  expect(change.mock.calls).toEqual([[{
    action: "add", specId: "First", graphId: "beta", queueId: "b", projectHash: "p",
    expected: ["terminal", "a"], beforeSpecId: null, requestId: expect.any(String),
  }]]);
});

it("refuses a project-hidden same-named destination with the hide reason and no posts", () => {
  const change = vi.fn();
  const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
  const actions = new SpecActions("p", () => {});
  const overview = {
    ...snapshot,
    queues: [],
    hiddenQueues: [{ id: "hidden", name: "Build" }],
    graphs: [{ id: "g", name: "Build", status: "idle", blocked: false, queueId: "hidden" }],
  };
  const row = dashboardQueue(overview, undefined, change)("z", actions, "g");
  expect(row.disabled).toBe(true);
  expect(row.hint).toBe(PROJECT_HIDDEN_QUEUE_REASON);
  row.add();
  expect(change).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();

  const gate = graphQueue(overview, { ...snapshot.graphs[0], queueId: "hidden", busy: false });
  expect(gate.disabled).toBe(true);
  expect(gate.reason).toBe(PROJECT_HIDDEN_QUEUE_REASON);

  const visible = graphQueue({ ...overview, queues: snapshot.queues, hiddenQueues: [] },
    { ...snapshot.graphs[0], busy: false });
  expect(visible.disabled).toBe(false);
});
