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

describe("Dashboard row enqueue (selected queue)", () => {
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
    // Queued only when the selected tab membership includes the spec.
    const queuedOverview = { ...overview, members: [snapshot.specs[0]] };
    actions.receive(result, queuedOverview.members);
    expect(dashboardQueue(queuedOverview)("z", actions).label).toBe("Queued");
    dashboardQueue(queuedOverview)("z", actions).add();
    expect(post).toHaveBeenCalledTimes(2);
    expect(reader).not.toHaveBeenCalled();
    expect(dashboardQueue(queuedOverview)("z", actions).disabled).toBe(true);
    expect(dashboardQueue({ ...overview, members: [] })("z", actions).disabled).toBe(false);
  });

  it("posts selectedQueueId only (no graphId) and refuses empty projects", () => {
    const change = vi.fn();
    const empty = dashboardQueue({
      ...snapshot,
      queues: [],
      members: [],
      graphs: [{ id: "g", name: "Build", status: "idle", blocked: false }],
    }, undefined, change)("z", new SpecActions("p", () => {}));
    expect(empty.disabled).toBe(true);
    expect(empty.hint).toMatch(/No visible queues/i);
    empty.add();
    expect(change).not.toHaveBeenCalled();

    const row = dashboardQueue(snapshot, undefined, change)("z", new SpecActions("p", () => {}));
    expect(row.hint).toBe("Add to Build");
    expect(row.disabled).toBe(false);
    row.add();
    expect(change).toHaveBeenCalledWith({
      action: "add", queueId, projectHash: "p", specId: "z",
      expected: ["First", "Last"], beforeSpecId: null, requestId: expect.any(String),
    });
    expect(change.mock.calls[0][0]).not.toHaveProperty("graphId");
  });

  it("appends to the selected tab with that tab's expected order", () => {
    const change = vi.fn();
    const row = dashboardQueue({
      ...snapshot,
      queues: [...snapshot.queues, { id: "b", name: "Beta" }],
      selectedQueueId: "b",
      members: [],
      otherQueueMemberIds: { b: [], [queueId]: ["First", "Last"] },
      graphs: [
        { id: "g", name: "Build", status: "idle", blocked: false, queueId: snapshot.queues[0].id },
        { id: "beta", name: "Beta", status: "idle", blocked: false, queueId: "b" },
      ],
    }, undefined, change)("z", new SpecActions("p", () => {}));
    expect(row.hint).toBe("Add to Beta");
    row.add();
    expect(change).toHaveBeenCalledWith({
      action: "add", queueId: "b", projectHash: "p", specId: "z",
      expected: [], beforeSpecId: null, requestId: expect.any(String),
    });
    expect(change.mock.calls[0][0]).not.toHaveProperty("graphId");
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

  it("guards offline, empty queues, unavailable, duplicate and busy states at activation", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const actions = new SpecActions("p", () => {});
    const cases: Partial<ProjectOverviewSnapshot>[] = [
      { status: "offline" }, { queues: [] }, { graphsUnavailable: true },
      { members: undefined }, { queueError: "stale" },
      { members: [snapshot.specs[0]] }, { clearingId: "z" },
    ];
    for (const patch of cases) {
      const row = dashboardQueue({ ...overview, ...patch })("z", actions);
      expect(row.disabled).toBe(true);
      row.add();
    }
    expect(dashboardQueue({
      ...overview,
      queues: [],
      graphs: [{ id: "g", name: "Build", status: "idle", blocked: false }],
    })("z", actions).disabled).toBe(true);
    dashboardQueue(overview, update)("z", actions).add();
    expect(post).not.toHaveBeenCalled();
    expect(dashboardQueue(overview, { ...update, queueId: "other" })("z", actions).disabled).toBe(true);
  });
});

it("disables enqueue for any known queue membership and names the holding queue", () => {
  const change = vi.fn();
  const actions = new SpecActions("p", () => {});
  const buildId = snapshot.queues[0].id;
  const overview = {
    ...snapshot,
    queues: [...snapshot.queues, { id: "b", name: "Beta" }],
    selectedQueueId: buildId,
    members: [{ id: "First", name: "First", status: "pending" as const }],
    otherQueueMemberIds: { b: ["a", "z"], [buildId]: ["First"] },
    graphs: [
      snapshot.graphs[0],
      { id: "beta", name: "Beta", status: "idle" as const, blocked: false, queueId: "b" },
    ],
  };
  const onBuild = dashboardQueue(overview, undefined, change);
  expect(onBuild("First", actions).hint).toBe("Already queued in Build");
  expect(onBuild("First", actions).draggable).toBe(false);
  expect(onBuild("z", actions).hint).toBe("Already queued in Beta");
  expect(onBuild("z", actions).disabled).toBe(true);
  expect(onBuild("z", actions).destination).toBe("Beta");
  expect(onBuild("z", actions).draggable).toBe(false);
  expect(onBuild("a", actions).hint).toBe("Already queued in Beta");
  expect(onBuild("a", actions).disabled).toBe(true);
  onBuild("a", actions).add();
  expect(change).not.toHaveBeenCalled();

  const free = onBuild("c", actions);
  expect(free.disabled).toBe(false);
  expect(free.hint).toBe("Add to Build");
  expect(free.draggable).toBe(true);
  free.add();
  expect(change).toHaveBeenCalledWith({
    action: "add", specId: "c", queueId: buildId, projectHash: "p",
    expected: ["First"], beforeSpecId: null, requestId: expect.any(String),
  });
  expect(change.mock.calls[0][0]).not.toHaveProperty("graphId");

  const onBeta = dashboardQueue({
    ...overview,
    selectedQueueId: "b",
    members: [{ id: "a", name: "a", status: "pending" }, { id: "z", name: "Zulu", status: "failed" }],
    otherQueueMemberIds: { [buildId]: ["First"] },
  }, undefined, change);
  expect(onBeta("a", actions).hint).toBe("Already queued in Beta");
  expect(onBeta("First", actions).hint).toBe("Already queued in Build");
  expect(onBeta("First", actions).disabled).toBe(true);
  expect(onBeta("First", actions).destination).toBe("Build");
  expect(onBeta("First", actions).draggable).toBe(false);
  expect(onBeta("z", actions).hint).toBe("Already queued in Beta");
  onBeta("First", actions).add();
  expect(change).toHaveBeenCalledTimes(1);

  const unknown = dashboardQueue({
    ...overview, selectedQueueId: "b", members: undefined, otherQueueMemberIds: {},
  }, undefined, change)("z", actions);
  expect(unknown.hint).toContain("Retry");
  unknown.add();
  expect(change).toHaveBeenCalledTimes(1);

  const incomplete = dashboardQueue({
    ...overview,
    selectedQueueId: buildId,
    members: [],
    otherQueueMemberIds: {},
  }, undefined, change)("z", actions);
  expect(incomplete.hint).toContain("Queue membership unavailable");
  expect(incomplete.disabled).toBe(true);
  incomplete.add();
  expect(change).toHaveBeenCalledTimes(1);
});

it("refuses a project-hidden destination with the hide reason and no posts", () => {
  const change = vi.fn();
  const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
  const actions = new SpecActions("p", () => {});
  const overview = {
    ...snapshot,
    queues: [],
    hiddenQueues: [{ id: "hidden", name: "Build" }],
    graphs: [{ id: "g", name: "Build", status: "idle" as const, blocked: false, queueId: "hidden" }],
  };
  const row = dashboardQueue(overview, undefined, change)("z", actions);
  expect(row.disabled).toBe(true);
  expect(row.hint).toMatch(/No visible queues/i);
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
