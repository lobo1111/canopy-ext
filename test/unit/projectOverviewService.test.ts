import { describe, expect, it, vi } from "vitest";
import {
  ProjectOverviewService,
  deriveStatus,
} from "../../src/services/projectOverviewService";
import type { ProjectOverviewSnapshot } from "@shared/protocol";
import type { ProjectService } from "../../src/services/projectService";
import type { CanopyClient } from "../../src/services/canopyClient";
import type { Logger } from "../../src/output/logger";

function mockLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  } as unknown as Logger;
}

describe("deriveStatus", () => {
  it("returns offline / active / queued / idle", () => {
    expect(
      deriveStatus({
        connected: false,
        counts: { active: 0, queued: 0 },
        graphs: [],
      }),
    ).toBe("offline");
    expect(
      deriveStatus({
        connected: true,
        counts: { active: 1, queued: 0 },
        graphs: [],
      }),
    ).toBe("active");
    expect(
      deriveStatus({
        connected: true,
        counts: { active: 0, queued: 2 },
        graphs: [],
      }),
    ).toBe("queued");
    expect(
      deriveStatus({
        connected: true,
        counts: { active: 0, queued: 0 },
        graphs: [{ status: "completed", blocked: false }],
      }),
    ).toBe("idle");
  });
});

describe("ProjectOverviewService", () => {
  it("aggregates direct + graph-linked specs and groups by scope", async () => {
    const client = {
      listAllSpecs: vi.fn(async () => [
        {
          id: "1",
          name: "direct",
          status: "completed",
          workdir: "/tmp/alpha",
          scope: "creatio",
          code: "FEAT-1",
        },
        {
          id: "2",
          name: "linked",
          status: "running",
          workdir: null,
          graph_id: "g1",
          scope: "identity",
          code: "FEAT-2",
        },
        {
          id: "3",
          name: "other",
          status: "pending",
          workdir: "/tmp/other",
          scope: "other",
        },
      ]),
      listGraphs: vi.fn(async () => [
        {
          id: "g1",
          name: "alpha-graph",
          status: "running",
          workdir: "/tmp/alpha",
          blocked: false,
          queue: { id: "q1", name: "creatio" },
          created_at: "2026-12-12T00:00:00Z",
        },
      ]),
      listQueues: vi.fn(async () => [{ id: "q1", name: "creatio" }]),
      listQueueMembers: vi.fn(async () => []),
      getProjectContext: vi.fn(async () => ({
        activity: [
          {
            id: 1,
            created_at: 1_700_000_000,
            message: "Completed",
            source: "graph:alpha-graph",
          },
        ],
        project_knowledge: [
          {
            id: "k1",
            title: "Signal",
            body: "A durable project fact",
            kind: "fact",
          },
        ],
      })),
    } as unknown as CanopyClient;

    const projects = {
      getProject: vi.fn(() => ({
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
        counts: {
          active: 1,
          queued: 0,
          done: 1,
          failed: 0,
          skipped: 0,
          total: 2,
        },
      })),
      getConnection: vi.fn(() => "connected"),
      getConnectionError: vi.fn(() => undefined),
      getDaemonStatus: vi.fn(() => ({
        connected: true,
        version: "3.2.3",
        port: 7755,
      })),
      trackedProjects: vi.fn(() => [{
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
      }]),
    } as unknown as ProjectService;

    const service = new ProjectOverviewService(client, projects, mockLogger());
    const overview = await service.getOverview("aaa");

    expect(overview?.status).toBe("active");
    expect(overview?.counts).toEqual({
      active: 1,
      queued: 0,
      done: 1,
      failed: 0,
      skipped: 0,
      total: 2,
    });
    expect(overview?.specs.map((s) => s.code)).toEqual(["FEAT-1", "FEAT-2"]);
    expect(overview?.specsByScope).toEqual([
      { scope: "creatio", count: 1 },
      { scope: "identity", count: 1 },
    ]);
    expect(overview?.queues[0]?.name).toBe("creatio");
    expect(overview?.signals[0]?.title).toBe("Signal");
    expect(overview?.signals[0]?.body).toBe("A durable project fact");
    expect(client.getProjectContext).toHaveBeenCalledWith("aaa");
    expect(overview?.activity).toHaveLength(1);
  });

  it("maps light signal bodies from already-mapped knowledge excerpts", async () => {
    const client = {
      listAllSpecs: vi.fn(async () => []),
      listGraphs: vi.fn(async () => []),
      listQueues: vi.fn(async () => []),
      getProjectContext: vi.fn(async () => ({
        activity: [],
        project_knowledge: [
          {
            id: "k1",
            title: "Signal",
            body: "Excerpt from 3.3 light context",
          },
        ],
      })),
    } as unknown as CanopyClient;

    const projects = {
      getProject: vi.fn(() => ({
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
        counts: emptyLike(),
      })),
      getConnection: vi.fn(() => "connected"),
      getConnectionError: vi.fn(() => undefined),
      getDaemonStatus: vi.fn(() => ({
        connected: true,
        version: "3.2.3",
        port: 7755,
      })),
      trackedProjects: vi.fn(() => [{
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
      }]),
    } as unknown as ProjectService;

    const service = new ProjectOverviewService(client, projects, mockLogger());
    const overview = await service.getOverview("aaa");

    expect(client.getProjectContext).toHaveBeenCalledWith("aaa");
    expect(overview?.signals[0]?.body).toBe("Excerpt from 3.3 light context");
  });

  it("degrades when intelligence fails but still returns specs", async () => {
    const client = {
      listAllSpecs: vi.fn(async () => [
        {
          id: "1",
          name: "direct",
          status: "completed",
          workdir: "/tmp/alpha",
          scope: "creatio",
        },
      ]),
      listGraphs: vi.fn(async () => []),
      listQueues: vi.fn(async () => []),
      getProjectContext: vi.fn(async () => {
        throw new Error("intel down");
      }),
    } as unknown as CanopyClient;

    const projects = {
      getProject: vi.fn(() => ({
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
        counts: emptyLike(),
      })),
      getConnection: vi.fn(() => "connected"),
      getConnectionError: vi.fn(() => undefined),
      getDaemonStatus: vi.fn(() => ({ connected: true, version: "3.2.3", port: 7755 })),
      trackedProjects: vi.fn(() => [{
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
      }]),
    } as unknown as ProjectService;

    const service = new ProjectOverviewService(client, projects, mockLogger());
    const overview = await service.getOverview("aaa");
    expect(overview?.specs).toHaveLength(1);
    expect(overview?.activity).toEqual([]);
    expect(overview?.signals).toEqual([]);
    expect(overview?.signalsUnavailable).toBe(true);
    expect(overview?.status).toBe("idle");
  });
});

function emptyLike() {
  return { active: 0, queued: 0, done: 0, failed: 0, skipped: 0, total: 0 };
}

it("resolves by ID then unique name, distinguishes inferred bindings and isolates failures", async () => {
  const queue = { id: "q1", name: "old" };
  const client = {
    listAllSpecs: vi.fn().mockRejectedValue(new Error("specs down")),
    listGraphs: vi.fn().mockResolvedValue([
      { id: "g1", name: "A", queue }, { id: "g2", name: "B", queue: { name: "beta" } },
      { id: "g3", name: "C", archived: true, queue: { id: "unknown" } },
    ]),
    listQueues: vi.fn().mockResolvedValue([{ id: "q2", name: "beta" }, { id: "q1", name: "renamed" }]),
    listQueueMembers: vi.fn().mockResolvedValue([]),
    getProjectContext: vi.fn().mockResolvedValue({ activity: [], project_knowledge: [] }),
  };
  const projects = {
    getProject: () => ({ workdir_hash: "p", path: "/p" }),
    getConnection: () => "connected", getDaemonStatus: vi.fn(),
    trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
  };
  const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
  const snapshot = await service.getOverview("p");
  expect(snapshot?.specsUnavailable).toBe(true);
  expect(snapshot?.graphs.map(g => g.queueName)).toEqual(["renamed", "beta"]);
  expect(snapshot?.queues[0].id).toBe("q2");
  expect(snapshot?.graphs[1].queueIdInferred).toBe(true);
  expect(snapshot?.otherQueueMemberIds).toEqual({ q1: [] });
  expect(client.listQueueMembers.mock.calls).toEqual([["q2"], ["q1"]]);
  client.listQueues.mockResolvedValueOnce([{ id: "q1", name: "beta" }, { id: "q2", name: "beta" }]);
  expect((await service.getOverview("p"))?.queueError).toContain("Cannot identify");
  expect(client.listQueueMembers).toHaveBeenCalledTimes(2);
  client.listGraphs.mockRejectedValueOnce(new Error("offline"));
  expect((await service.getOverview("p"))?.graphsUnavailable).toBe(true);
});

it("revalidates queue controls against fresh bindings and status and retries a refused launch", async () => {
  const client = {
    graphControlRun: vi.fn().mockRejectedValueOnce(new Error("refused")).mockResolvedValue({}),
    graphControlPause: vi.fn(),
  };
  const service = new ProjectOverviewService(client as never, { refreshAfterWrite: vi.fn().mockResolvedValue(undefined) } as never, mockLogger());
  const graph = { id: "g", name: "Build", queueId: "q", status: "idle", blocked: false };
  const snapshot = {
    projectHash: "p", status: "active", queues: [{ id: "q", name: "Primary" }],
    graphs: [graph, { ...graph, id: "a", name: "Alpha" }],
  } as ProjectOverviewSnapshot;
  vi.spyOn(service, "getOverview").mockResolvedValue(snapshot);
  const start = { projectHash: "p", queueId: "q", requestId: "1", action: "start", graphId: "g" } as const;
  const preferred = { ...start, preferredId: "g" };
  await expect(service.changeQueue(start)).rejects.toThrow("changed");
  await expect(service.changeQueue({ ...preferred, action: "stop" })).rejects.toThrow("changed");
  await expect(service.changeQueue(preferred)).rejects.toThrow("refused");
  await service.changeQueue(preferred);
  graph.blocked = true;
  await expect(service.changeQueue(preferred)).rejects.toThrow("changed");
  await service.changeQueue({ ...preferred, action: "stop" });
  graph.queueId = "other";
  await expect(service.changeQueue({ ...preferred, action: "stop" })).rejects.toThrow("changed");
  snapshot.status = "offline";
  await expect(service.changeQueue({ ...start, graphId: "a" })).rejects.toThrow("changed");
  expect(client.graphControlRun.mock.calls).toEqual([["g", { queueId: "q" }], ["g", { queueId: "q" }]]);
  expect(client.graphControlPause.mock.calls).toEqual([["g"]]);
});

describe("Queue Start", () => {
  const start = { projectHash: "p", queueId: "q", requestId: "1", action: "start", graphId: "g" } as const;

  function setup(status: string) {
    const client = { graphControlReset: vi.fn(), graphControlRun: vi.fn(), graphControlPause: vi.fn() };
    const refreshAfterWrite = vi.fn().mockResolvedValue(undefined);
    const service = new ProjectOverviewService(client as never, { refreshAfterWrite } as never, mockLogger());
    const graph = { id: "g", name: "Build", queueId: "q", status, blocked: false };
    vi.spyOn(service, "getOverview").mockResolvedValue({
      projectHash: "p", status: "active", queues: [{ id: "q", name: "Primary" }], graphs: [graph],
    } as ProjectOverviewSnapshot);
    return { client, service, graph, refreshAfterWrite };
  }

  it("awaits one pull after reset and run, including partial success", async () => {
    const { client, service, refreshAfterWrite } = setup("completed");
    let release!: () => void;
    refreshAfterWrite.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
    const done = vi.fn();
    const pending = service.changeQueue(start).then(done);
    await vi.waitFor(() => expect(refreshAfterWrite).toHaveBeenCalledOnce());
    expect(client.graphControlRun).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    release();
    await pending;
    client.graphControlRun.mockRejectedValueOnce(new Error("refused"));
    await expect(service.changeQueue(start)).rejects.toThrow("refused");
    expect(refreshAfterWrite).toHaveBeenCalledTimes(2);
    client.graphControlReset.mockRejectedValueOnce(new Error("denied"));
    await expect(service.changeQueue(start)).rejects.toThrow("denied");
    expect(refreshAfterWrite).toHaveBeenCalledTimes(2);
  });

  it.each(["completed", "failed"])("waits for reset before running the same queue on %s", async status => {
    const { client, service } = setup(status);
    let finishReset!: () => void;
    client.graphControlReset.mockReturnValue(new Promise<void>(resolve => { finishReset = resolve; }));
    const pending = service.changeQueue(start);
    await vi.waitFor(() => expect(client.graphControlReset.mock.calls).toEqual([["g"]]));
    expect(client.graphControlRun).not.toHaveBeenCalled();
    finishReset();
    await pending;
    expect(client.graphControlRun.mock.calls).toEqual([["g", { queueId: "q" }]]);
  });

  it.each(["idle", "ready", "paused"])("runs directly on %s", async status => {
    const { client, service } = setup(status);
    await service.changeQueue(start);
    expect(client.graphControlReset).not.toHaveBeenCalled();
    expect(client.graphControlRun.mock.calls).toEqual([["g", { queueId: "q" }]]);
  });

  it.each(["running", "blocked", "pausing", "pause_pending", "completed"])("rejects busy %s and allows Stop", async status => {
    const { client, service, graph } = setup(status);
    graph.blocked = status === "completed";
    await expect(service.changeQueue(start)).rejects.toThrow("changed");
    await service.changeQueue({ ...start, action: "stop" });
    expect(client.graphControlPause.mock.calls).toEqual([["g"]]);
    expect(client.graphControlReset).not.toHaveBeenCalled();
    expect(client.graphControlRun).not.toHaveBeenCalled();
  });

  it("rejects a stale binding before resetting", async () => {
    const { client, service } = setup("completed");
    await expect(service.changeQueue({ ...start, graphId: "old" })).rejects.toThrow("changed");
    expect(client.graphControlReset).not.toHaveBeenCalled();
    expect(client.graphControlRun).not.toHaveBeenCalled();
  });

  it("reports reset failure and skips run", async () => {
    const { client, service } = setup("failed");
    client.graphControlReset.mockRejectedValueOnce(new Error("denied"));
    await expect(service.changeQueue(start)).rejects.toThrow("Queue reset failed. denied");
    expect(client.graphControlRun).not.toHaveBeenCalled();
  });

  it("FIX-38: awaiting_approval does not start or pause the processor", async () => {
    const { client, service } = setup("awaiting_approval");
    await expect(service.changeQueue(start)).rejects.toThrow("Queue graph changed or unavailable. Refresh and try again.");
    await expect(service.changeQueue({ ...start, action: "stop" })).rejects.toThrow(
      "Queue graph changed or unavailable. Refresh and try again.",
    );
    expect(client.graphControlRun).not.toHaveBeenCalled();
    expect(client.graphControlPause).not.toHaveBeenCalled();
    expect(client.graphControlReset).not.toHaveBeenCalled();
  });

  it("reports run failure after reset and retries from idle without another reset", async () => {
    const { client, service, graph } = setup("completed");
    client.graphControlRun.mockRejectedValueOnce("refused");
    await expect(service.changeQueue(start)).rejects.toThrow("Queue reset succeeded but run failed. refused");
    graph.status = "idle";
    await service.changeQueue(start);
    expect(client.graphControlReset.mock.calls).toEqual([["g"]]);
    expect(client.graphControlRun.mock.calls).toEqual([["g", { queueId: "q" }], ["g", { queueId: "q" }]]);
  });
});

it("refreshes only successful finished-member removals", async () => {
  const queueRemoveSpec = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("busy"));
  const refreshAfterWrite = vi.fn().mockResolvedValue(undefined);
  const service = new ProjectOverviewService({ queueRemoveSpec } as never, { refreshAfterWrite } as never, mockLogger());
  await service.removeFinished("q", "done");
  expect(refreshAfterWrite).toHaveBeenCalledOnce();
  await expect(service.removeFinished("q", "other")).rejects.toThrow("busy");
  expect(refreshAfterWrite).toHaveBeenCalledOnce();
});

it("protects the first active member on a fresh read and removes waiting members without pausing", async () => {
  const client = { queueRemoveSpec: vi.fn(), graphControlPause: vi.fn() };
  const service = new ProjectOverviewService(client as never, { refreshAfterWrite: vi.fn().mockResolvedValue(undefined) } as never, mockLogger());
  const graph = { id: "g", name: "Build", queueId: "q", status: "running", blocked: false };
  const expected = ["finished", "a", "b"];
  const snapshot: ProjectOverviewSnapshot = {
    projectHash: "p", status: "active", hiddenQueues: [], queues: [{ id: "q", name: "Primary" }], specs: [],
    name: "Project", path: "/p", daemonLabel: "ok", activity: [], signals: [], updatedAt: 1, specsByScope: [],
    counts: { active: 0, queued: 2, done: 1, failed: 0, skipped: 0, total: 3 },
    members: expected.map((id, i) => ({ id, name: id, status: i ? "pending" : "completed" })),
    graphs: [{ ...graph, id: "idle", status: "idle" }, graph],
  };
  vi.spyOn(service, "getOverview").mockResolvedValue(snapshot);
  const remove = { projectHash: "p", queueId: "q", requestId: "r", action: "remove", specId: "a", expected } as const;
  await expect(service.changeQueue(remove)).rejects.toThrow("Stop the queue");
  await service.changeQueue({ ...remove, specId: "b" });
  expect(client.queueRemoveSpec.mock.calls).toEqual([["q", "b"]]);
  expect(client.graphControlPause).not.toHaveBeenCalled();
  graph.status = "paused";
  snapshot.members!.pop();
  await service.changeQueue({ ...remove, expected: ["finished", "a"] });
  expect(client.queueRemoveSpec).toHaveBeenLastCalledWith("q", "a");
});

it("resolves running queue steps without losing membership on detail failure", async () => {
  const queue = { id: "q", name: "Primary" };
  const id = "22222222-2222-4222-8222-222222222222";
  const graph = { id: "g", name: "Build", queue, current_node: id, status: "paused" };
  const members = [{ id: "f", status: "failed" }, { id: "s", status: "running" }];
  const detail = { id: "g", workdir: "/p", nodes: [{ id, name: "Implement" }] };
  const client = {
    listAllSpecs: async () => [],
    listGraphs: async () => [graph],
    listQueues: async () => [queue],
    listQueueMembers: async () => members,
    getProjectContext: async () => ({ activity: [], project_knowledge: [] }),
    getGraph: vi.fn().mockResolvedValue(detail),
  };
  const projects = {
    getProject: () => ({ workdir_hash: "p", path: "/p" }),
    getConnection: () => "connected", getDaemonStatus: vi.fn(),
    trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
  };
  const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
  const read = () => service.getOverview("p");
  const snapshot = await read();
  expect(snapshot?.graphs[0].currentNode).toBe(id);
  expect(snapshot?.graphs[0]).not.toHaveProperty("nodes");
  expect(snapshot?.graphs[0]).toHaveProperty("currentNodeName", "Implement");
  graph.current_node = "Implement";
  expect((await read())?.graphs[0].currentNodeName).toBe("Implement");
  for (const invalid of [
    { ...detail, id: "other" },
    { ...detail, workdir: "/other" },
    { ...detail, nodes: [] },
    { ...detail, nodes: [...detail.nodes, { id: "second", name: "Implement" }] },
  ]) {
    client.getGraph.mockResolvedValueOnce(invalid);
    expect((await read())?.graphs[0].currentNodeName).toBeNull();
  }
  client.getGraph.mockRejectedValueOnce(new Error("detail unavailable"));
  const failed = await read();
  expect(failed?.graphs[0].currentNodeName).toBeNull();
  expect(failed?.members).toEqual(members);
  expect(failed?.queueError).toBeUndefined();

  client.getGraph.mockClear();
  members[1].status = "pending";
  await read();
  expect(client.getGraph).not.toHaveBeenCalled();
});

it("FEAT-76: awaiting_approval copies pendingApproval and currentNodeName even when list omitted the object", async () => {
  const queue = { id: "q", name: "Primary" };
  const nodeId = "44444444-4444-4444-8444-444444444444";
  const graph = {
    id: "g", name: "Build", queue, current_node: nodeId, status: "awaiting_approval",
  };
  const members = [{ id: "s", status: "running" }];
  const client = {
    listAllSpecs: async () => [],
    listGraphs: async () => [graph],
    listQueues: async () => [queue],
    listQueueMembers: async () => members,
    getProjectContext: async () => ({ activity: [], project_knowledge: [] }),
    getGraph: vi.fn().mockResolvedValue({
      id: "g",
      workdir: "/p",
      nodes: [{ id: nodeId, name: "Ship gate" }],
      pendingApproval: { nodeName: "Ship gate", prompt: "Ship it", runId: "r1", nodeId: "n1" },
    }),
  };
  const projects = {
    getProject: () => ({ workdir_hash: "p", path: "/p" }),
    getConnection: () => "connected", getDaemonStatus: vi.fn(),
    trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
  };
  const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
  const snapshot = await service.getOverview("p");
  expect(snapshot?.graphs[0].pendingApproval).toEqual({
    nodeName: "Ship gate", prompt: "Ship it", runId: "r1", nodeId: "n1",
  });
  expect(snapshot?.graphs[0].currentNodeName).toBe("Ship gate");
  expect(client.getGraph).toHaveBeenCalledTimes(1);

  client.getGraph.mockClear();
  const listed = {
    ...graph,
    pendingApproval: { nodeName: "Ship gate", prompt: "Ship it" },
  };
  client.listGraphs = async () => [listed];
  client.getGraph.mockResolvedValue({
    id: "g",
    workdir: "/p",
    nodes: [{ id: nodeId, name: "Ship gate" }],
  });
  const fromList = await service.getOverview("p");
  expect(fromList?.graphs[0].pendingApproval).toEqual({ nodeName: "Ship gate", prompt: "Ship it" });
  expect(fromList?.graphs[0].currentNodeName).toBe("Ship gate");
});

it("FEAT-76: omitted pendingApproval on a 3.2 park still returns the overview", async () => {
  const queue = { id: "q", name: "Primary" };
  const graph = { id: "g", name: "Build", queue, status: "awaiting_approval" };
  const client = {
    listAllSpecs: async () => [],
    listGraphs: async () => [graph],
    listQueues: async () => [queue],
    listQueueMembers: async () => [{ id: "s", status: "running" }],
    getProjectContext: async () => ({ activity: [], project_knowledge: [] }),
    getGraph: vi.fn().mockResolvedValue({ id: "g", workdir: "/p", nodes: [] }),
  };
  const projects = {
    getProject: () => ({ workdir_hash: "p", path: "/p" }),
    getConnection: () => "connected", getDaemonStatus: vi.fn(),
    trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
  };
  const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
  const snapshot = await service.getOverview("p");
  expect(snapshot?.graphs[0].status).toBe("awaiting_approval");
  expect(snapshot?.graphs[0].pendingApproval).toBeUndefined();
  expect(snapshot?.queueError).toBeUndefined();
});

it("FEAT-76: failed getGraph fallback leaves pendingApproval undefined and still returns the overview", async () => {
  const queue = { id: "q", name: "Primary" };
  const graph = { id: "g", name: "Build", queue, status: "awaiting_approval" };
  const client = {
    listAllSpecs: async () => [],
    listGraphs: async () => [graph],
    listQueues: async () => [queue],
    listQueueMembers: async () => [{ id: "s", status: "pending" }],
    getProjectContext: async () => ({ activity: [], project_knowledge: [] }),
    getGraph: vi.fn().mockRejectedValue(new Error("detail unavailable")),
  };
  const projects = {
    getProject: () => ({ workdir_hash: "p", path: "/p" }),
    getConnection: () => "connected", getDaemonStatus: vi.fn(),
    trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
  };
  const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
  const snapshot = await service.getOverview("p");
  expect(snapshot?.graphs[0].pendingApproval).toBeUndefined();
  expect(snapshot?.members).toEqual([{ id: "s", status: "pending" }]);
  expect(snapshot?.queueError).toBeUndefined();
});

it("joins concurrent live queue steps and falls back when node_runs fails", async () => {
  const queue = { id: "q", name: "Primary" };
  const joinId = "33333333-3333-4333-8333-333333333333";
  const graph = {
    id: "g", name: "Build", queue, current_node: joinId, current_spec: "spec-b", status: "running",
  };
  const members = [{ id: "spec-b", status: "running" }];
  const detail = {
    id: "g",
    workdir: "/p",
    nodes: [
      { id: "router", name: "Router", position: 0 },
      { id: "design", name: "Design", position: 1 },
      { id: "impl", name: "Implement", position: 2 },
      { id: joinId, name: "Join", position: 3 },
    ],
  };
  const client = {
    listAllSpecs: async () => [],
    listGraphs: async () => [graph],
    listQueues: async () => [queue],
    listQueueMembers: async () => members,
    getProjectContext: async () => ({ activity: [], project_knowledge: [] }),
    getGraph: vi.fn().mockResolvedValue(detail),
    listGraphNodeRuns: vi.fn().mockResolvedValue({
      graph_id: "g",
      total: 3,
      runs: [
        { node_id: joinId, status: "waiting" },
        { node_id: "impl", status: "running" },
        { node_id: "design", status: "running" },
        { node_id: "router", status: "passed" },
      ],
    }),
  };
  const projects = {
    getProject: () => ({ workdir_hash: "p", path: "/p" }),
    getConnection: () => "connected", getDaemonStatus: vi.fn(),
    trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
  };
  const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
  expect((await service.getOverview("p"))?.graphs[0].currentNodeName).toBe("Design · Implement · Join");
  expect(client.listGraphNodeRuns).toHaveBeenCalledTimes(1);
  expect(client.listGraphNodeRuns).toHaveBeenCalledWith("g", { specId: "spec-b", limit: 50 });
  client.listGraphNodeRuns.mockRejectedValueOnce(new Error("node runs unavailable"));
  expect((await service.getOverview("p"))?.graphs[0].currentNodeName).toBe("Join");
});

it("does not list node runs for a paused overview graph", async () => {
  const queue = { id: "q", name: "Primary" };
  const id = "22222222-2222-4222-8222-222222222222";
  const graph = { id: "g", name: "Build", queue, current_node: id, current_spec: "s", status: "paused" };
  const client = {
    listAllSpecs: async () => [],
    listGraphs: async () => [graph],
    listQueues: async () => [queue],
    listQueueMembers: async () => [{ id: "s", status: "running" }],
    getProjectContext: async () => ({ activity: [], project_knowledge: [] }),
    getGraph: vi.fn().mockResolvedValue({ id: "g", workdir: "/p", nodes: [{ id, name: "Implement" }] }),
    listGraphNodeRuns: vi.fn(),
  };
  const projects = {
    getProject: () => ({ workdir_hash: "p", path: "/p" }),
    getConnection: () => "connected", getDaemonStatus: vi.fn(),
    trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
  };
  const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
  expect((await service.getOverview("p"))?.graphs[0].currentNodeName).toBe("Implement");
  expect(client.listGraphNodeRuns).not.toHaveBeenCalled();
});

describe("Dashboard project queues", () => {
  function fixture() {
    const canonical = { id: "19725fcf-72c5-4679-9c0a-7cd38531bc2f", name: "Original" };
    const queues = [canonical, { id: "a", name: "Alpha" }, { id: "other", name: "Unrelated" }];
    const graphs = [{ id: "g", name: "Build", status: "idle", queue: { name: "Alpha" } }];
    const client = {
      listAllSpecs: vi.fn().mockResolvedValue([{ id: "x", name: "X", status: "pending", workdir: "/p" }]),
      listGraphs: vi.fn().mockResolvedValue(graphs),
      listQueues: vi.fn().mockResolvedValue(queues),
      listQueueMembers: vi.fn().mockResolvedValue([]),
      createQueue: vi.fn(async (name: string) => {
        queues.push({ id: "b", name });
        return "b";
      }),
      queueAddSpec: vi.fn(),
      getProjectContext: vi.fn().mockResolvedValue({ activity: [], project_knowledge: [] }),
    };
    const projects = {
      refreshAfterWrite: vi.fn().mockResolvedValue(undefined),
      getProject: (hash: string) => ({ workdir_hash: hash, path: "/p" }),
      getConnection: vi.fn().mockReturnValue("connected"), getDaemonStatus: vi.fn(), getConnectionError: vi.fn(),
      trackedProjects: () => [
        { workdir_hash: "p", path: "/p" },
        { workdir_hash: "66a74fbd", path: "/p" },
      ],
    };
    const data = new Map<string, unknown>();
    const state = { get: data.get.bind(data), update: async (key: string, value: unknown) => data.set(key, value) };
    const reload = () => new ProjectOverviewService(client as never, projects as never, mockLogger(), state as never);
    const service = reload();
    const base = { projectHash: "p", requestId: "request" };
    const read = () => service.getOverview("p");
    const create = (name = " Beta ") => service.manageProjectQueue({ ...base, action: "create", name });
    const target = (action: "select" | "hide" | "show", queueId: string) =>
      service.manageProjectQueue({ ...base, action, queueId });
    return { data, client, projects, graphs, queues, canonical, reload, service, base, read, create, target };
  }

  it("restores only live hidden IDs and retains members and opt-ins across reloads", async () => {
    const { data, client, projects, read, target, reload } = fixture();
    data.set("ops.queues.p", { hidden: ["gone", "a"], optedIn: [] });
    expect(await read()).toMatchObject({ queues: [], hiddenQueues: [{ id: "a", name: "Alpha" }] });
    projects.getConnection.mockReturnValueOnce("offline");
    expect((await read())?.hiddenQueues).toEqual([]);
    for (const id of ["gone", "other"]) {
      await expect(target("show", id)).rejects.toThrow("Queue unavailable. Refresh and try again.");
    }
    await target("show", "a");
    await expect(target("show", "a")).rejects.toThrow("Queue unavailable. Refresh and try again.");
    client.listQueueMembers.mockResolvedValue([{ id: "x", status: "completed" }]);
    await target("hide", "a");
    await target("show", "a");
    expect(data.get("ops.queues.p")).toEqual({ selected: "a", optedIn: ["a"], hidden: ["gone"] });
    expect(await reload().getOverview("p")).toMatchObject({
      selectedQueueId: "a", hiddenQueues: [], members: [{ id: "x" }],
    });
    expect(client.createQueue).not.toHaveBeenCalled();
    expect(projects.refreshAfterWrite).not.toHaveBeenCalled();
  });

  it("checks other rows independently and preserves selection when hiding one", async () => {
    const { client, create, target, read } = fixture();
    await create();
    client.listQueueMembers.mockImplementation(async id => {
      if (id === "a") throw Error("offline");
      return [];
    });
    expect((await read())?.queues[0].hideBlockReason).toBe("Refresh to check queue status");
    await expect(target("hide", "a")).rejects.toThrow("unavailable");
    client.listQueueMembers.mockResolvedValue([]);
    await target("hide", "a");
    expect(await read()).toMatchObject({ selectedQueueId: "b", hiddenQueues: [{ id: "a" }] });
    await expect(target("hide", "a")).rejects.toThrow("unavailable");
  });

  it("reads a hidden shared binding once and isolates failed membership reads", async () => {
    const { client, target, read, canonical } = fixture();
    client.listGraphs.mockResolvedValue(["a", "other", "other", canonical.id].map((id, i) =>
      ({ id: String(i), name: String(i), status: "idle", queue: { id } })));
    await target("select", "other");
    await target("hide", "other");
    await target("select", "a");
    client.listQueueMembers.mockClear().mockImplementation(async (id: string) => {
      if (id === canonical.id) throw Error("unavailable");
      return id === "other" ? [{ id: "x" }] : [];
    });
    const snapshot = await read();
    expect(snapshot?.queues.map(q => q.id)).not.toContain("other");
    expect(snapshot?.members).toEqual([]);
    expect(snapshot?.otherQueueMemberIds).toEqual({ other: ["x"] });
    expect(client.listQueueMembers.mock.calls.flat().sort()).toEqual([canonical.id, "a", "other"].sort());
  });

  it("FEAT-61: sets activeCount from non-terminal members and omits it when membership fails", async () => {
    const { client, create, target, read } = fixture();
    await create();
    await target("select", "a");
    client.listQueueMembers.mockImplementation(async (id: string) => {
      if (id === "a") {
        return [
          { id: "1", name: "A", status: "pending" },
          { id: "2", name: "B", status: "running" },
          { id: "3", name: "C", status: "completed" },
          { id: "4", name: "D", status: "failed" },
        ];
      }
      if (id === "b") {
        return [
          { id: "t1", name: "T1", status: "completed" },
          { id: "t2", name: "T2", status: "skipped" },
        ];
      }
      return [];
    });
    const snapshot = await read();
    expect(snapshot?.queues.find(q => q.id === "a")?.activeCount).toBe(2);
    expect(snapshot?.queues.find(q => q.id === "b")?.activeCount).toBe(0);
    client.listQueueMembers.mockImplementation(async (id: string) => {
      if (id === "b") throw new Error("offline");
      return [{ id: "x", name: "X", status: "pending" }];
    });
    const partial = await read();
    expect(partial?.queues.find(q => q.id === "a")?.activeCount).toBe(1);
    expect(partial?.queues.find(q => q.id === "b")?.activeCount).toBeUndefined();
    expect(partial?.otherQueueMemberIds?.b).toBeUndefined();
  });

  it("appends to an inactive opted-in queue without selecting it or permitting inactive inserts", async () => {
    const { client, service, base, read, create, target } = fixture();
    await create();
    await target("select", "a");
    const request = { ...base, action: "add" as const, queueId: "b", specId: "x", expected: [], beforeSpecId: null };
    expect((await read())?.otherQueueMemberIds).toEqual({ b: [] });
    await expect(service.changeQueue({ ...request, expected: ["old"] })).rejects.toThrow("changed");
    await expect(service.changeQueue({ ...request, beforeSpecId: "old" })).rejects.toThrow("changed");
    client.listQueueMembers.mockImplementation(async id =>
      id === "b" && client.queueAddSpec.mock.calls.length ? [{ id: "x", status: "pending" }] : []);
    await service.changeQueue(request);
    expect((await read())?.selectedQueueId).toBe("a");
    await expect(service.changeQueue(request)).rejects.toThrow("already queued");
    client.listQueueMembers.mockResolvedValue([]);
    await target("select", "b");
    await target("hide", "b");
    await expect(service.changeQueue(request)).rejects.toThrow("unavailable");
    expect(client.queueAddSpec.mock.calls).toEqual([["b", "x"]]);
  });

  it("persists explicit opt-ins, appends to B, isolates other projects and hides locally", async () => {
    const { client, projects, service, base, read, create, target, reload, canonical, queues } = fixture();
    expect((await read())?.queues.map(q => q.id)).toEqual(["a"]);
    expect(client.createQueue).not.toHaveBeenCalled();
    await expect(create("   ")).rejects.toThrow("Enter a queue name");
    await expect(target("select", "other")).rejects.toThrow("unavailable");
    await create();
    expect(client.createQueue.mock.calls).toEqual([["Beta"]]);
    expect(await reload().getOverview("p")).toMatchObject({
      selectedQueueId: "b", members: [], queues: [{ id: "a" }, { id: "b", name: "Beta" }],
    });
    expect((await service.getOverview("66a74fbd"))?.queues.map(q => q.id)).toEqual([canonical.id, "a"]);
    client.listQueueMembers.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "x", status: "pending" }]);
    await service.changeQueue({ ...base, action: "add", queueId: "b", specId: "x", expected: [], beforeSpecId: null });
    expect(client.queueAddSpec.mock.calls).toEqual([["b", "x"]]);
    expect(client.listQueueMembers.mock.calls.slice(-3)).toEqual([["b"], ["a"], ["b"]]);
    client.listQueueMembers.mockRejectedValueOnce(new Error("unavailable"));
    await expect(target("select", "a")).rejects.toThrow("unavailable");
    expect(client.listQueueMembers.mock.calls.slice(-2)).toEqual([["a"], ["b"]]);
    expect((await read())?.selectedQueueId).toBe("b");
    await target("select", "a");
    expect((await read())?.graphs[0].queueId).toBe("a");
    await target("hide", "a");
    expect(await reload().getOverview("p")).toMatchObject({ selectedQueueId: "b", queues: [{ id: "b" }] });
    await target("hide", "b");
    expect((await read())?.queues).toEqual([]);
    expect(queues.map(q => q.id)).toContain("b");
    expect(projects.refreshAfterWrite).toHaveBeenCalledTimes(2);
  });

  it("preserves selection through failed discovery and falls back on confirmed disappearance", async () => {
    const { client, projects, create, read, queues, reload } = fixture();
    await create();
    projects.getConnection.mockReturnValueOnce("offline");
    expect((await read())?.status).toBe("offline");
    client.listQueues.mockRejectedValueOnce(new Error("lost"));
    expect((await read())?.queueError).toBeTruthy();
    expect((await read())?.selectedQueueId).toBe("b");
    queues.pop();
    expect((await read())?.selectedQueueId).toBe("a");
    queues.push({ id: "b", name: "Beta" });
    expect((await reload().getOverview("p"))?.selectedQueueId).toBe("a");
  });

  it("refuses stale, incomplete, occupied and secondary busy targets", async () => {
    const { client, create, target, graphs, read } = fixture();
    await create();
    await expect(target("hide", "other")).rejects.toThrow("unavailable");
    client.listQueueMembers.mockRejectedValueOnce(new Error("partial"));
    await expect(target("hide", "b")).rejects.toThrow("unavailable");
    client.listQueueMembers.mockResolvedValueOnce([{ id: "x", status: "pending" }]);
    await expect(target("hide", "b")).rejects.toThrow("active members");
    graphs.push({ id: "g2", name: "First", status: "idle", queue: { name: "Beta" } },
      { id: "g3", name: "Second", status: "pausing", queue: { name: "Beta" } });
    await expect(target("hide", "b")).rejects.toThrow("processors");
    expect((await read())?.selectedQueueId).toBe("b");
  });

  it("prefers a unique same-named queue over a mismatched daemon bind for Start pairing", async () => {
    const { client, read, queues, data } = fixture();
    client.listGraphs.mockResolvedValue([
      { id: "g", name: "Feature to VSIX", status: "idle", queue: { id: "a", name: "Alpha" }, workdir: "/p" },
    ]);
    queues.push({ id: "named", name: "Feature to VSIX" });
    data.set("ops.queues.p", { optedIn: ["named"], hidden: [] });
    const snapshot = await read();
    expect(snapshot?.graphs[0]).toMatchObject({
      queueId: "named",
      queueName: "Feature to VSIX",
      queueIdInferred: true,
    });
    expect(snapshot?.queues.some(q => q.id === "named")).toBe(true);
    expect(client.createQueue).not.toHaveBeenCalled();
  });

});

describe("resolveOrCreateSameNamedQueue", () => {
  function fixture() {
    const queues = [{ id: "a", name: "Alpha" }];
    const client = {
      listQueues: vi.fn(async () => [...queues]),
      listGraphs: vi.fn(async () => []),
      createQueue: vi.fn(async (name: string) => {
        const id = "new";
        queues.push({ id, name });
        return id;
      }),
    };
    const projects = {
      getProject: (hash: string) => ({ workdir_hash: hash, path: "/p" }),
      getConnection: vi.fn().mockReturnValue("connected"),
      refreshAfterWrite: vi.fn().mockResolvedValue(undefined),
      getDaemonStatus: vi.fn(),
      getConnectionError: vi.fn(),
      trackedProjects: () => [{ workdir_hash: "p", path: "/p" }],
    };
    const data = new Map<string, unknown>();
    const state = { get: data.get.bind(data), update: async (key: string, value: unknown) => data.set(key, value) };
    const service = new ProjectOverviewService(client as never, projects as never, mockLogger(), state as never);
    return { client, projects, queues, data, service };
  }

  it("creates and opts in once when missing, then reuses without recreate", async () => {
    const { service, client, data } = fixture();
    const first = await service.resolveOrCreateSameNamedQueue("p", { id: "g", name: "Build" });
    expect(first.queueId).toBe("new");
    expect(client.createQueue).toHaveBeenCalledOnce();
    expect(client.createQueue).toHaveBeenCalledWith("Build");
    expect(data.get("ops.queues.p")).toEqual({ selected: "new", optedIn: ["new"], hidden: [] });
    const second = await service.resolveOrCreateSameNamedQueue("p", { id: "g", name: "Build" });
    expect(second.queueId).toBe("new");
    expect(client.createQueue).toHaveBeenCalledOnce();
  });

  it("refuses duplicate names and hidden destinations without unhiding", async () => {
    const { service, client, data, queues } = fixture();
    queues.push({ id: "dup1", name: "Build" }, { id: "dup2", name: "Build" });
    data.set("ops.queues.p", { optedIn: ["dup1", "dup2"], hidden: [] });
    await expect(service.resolveOrCreateSameNamedQueue("p", { id: "g", name: "Build" }))
      .rejects.toThrow(/Multiple queues named "Build"/);
    expect(client.createQueue).not.toHaveBeenCalled();

    queues.length = 0;
    queues.push({ id: "hidden", name: "Build" });
    data.set("ops.queues.p", { optedIn: ["hidden"], hidden: ["hidden"] });
    await expect(service.resolveOrCreateSameNamedQueue("p", { id: "g", name: "Build" }))
      .rejects.toThrow("Queue hidden from this project");
    expect(data.get("ops.queues.p")).toEqual({ optedIn: ["hidden"], hidden: ["hidden"] });
    expect(client.createQueue).not.toHaveBeenCalled();
  });

  it("never creates during getOverview", async () => {
    const { client, projects, data, queues } = fixture();
    queues.push({ id: "foreign", name: "Build" });
    data.set("ops.queues.other", { optedIn: ["foreign"], hidden: [] });
    const tracked = [
      { workdir_hash: "p", path: "/p" },
      { workdir_hash: "other", path: "/other" },
    ];
    const full = {
      ...client,
      listAllSpecs: vi.fn().mockResolvedValue([]),
      listGraphs: vi.fn().mockResolvedValue([{ id: "g", name: "Build", status: "idle", workdir: "/p" }]),
      getProjectContext: vi.fn().mockResolvedValue({ activity: [], project_knowledge: [] }),
      listQueueMembers: vi.fn().mockResolvedValue([]),
    };
    const scopedProjects = {
      ...projects,
      getProject: (hash: string) => tracked.find(project => project.workdir_hash === hash),
      trackedProjects: () => tracked,
    };
    const state = { get: data.get.bind(data), update: async (key: string, value: unknown) => data.set(key, value) };
    const service = new ProjectOverviewService(full as never, scopedProjects as never, mockLogger(), state as never);
    await service.getOverview("p");
    expect(full.createQueue).not.toHaveBeenCalled();
  });

  it("creates a second Feature to VSIX queue for project B when A already owns shared", async () => {
    const queues = [{ id: "shared", name: "Feature to VSIX" }];
    const tracked = [
      { workdir_hash: "a", path: "/a" },
      { workdir_hash: "b", path: "/b" },
    ];
    const client = {
      listQueues: vi.fn(async () => [...queues]),
      listGraphs: vi.fn(async () => []),
      createQueue: vi.fn(async (name: string) => {
        const id = "created-b";
        queues.push({ id, name });
        return id;
      }),
    };
    const projects = {
      getProject: (hash: string) => tracked.find(project => project.workdir_hash === hash),
      getConnection: vi.fn().mockReturnValue("connected"),
      trackedProjects: () => tracked,
    };
    const data = new Map<string, unknown>([
      ["ops.queues.a", { optedIn: ["shared"], hidden: [] }],
    ]);
    const state = { get: data.get.bind(data), update: async (key: string, value: unknown) => data.set(key, value) };
    const service = new ProjectOverviewService(client as never, projects as never, mockLogger(), state as never);
    const resolved = await service.resolveOrCreateSameNamedQueue("b", { id: "gb", name: "Feature to VSIX" });
    expect(resolved.queueId).toBe("created-b");
    expect(resolved.queueId).not.toBe("shared");
    expect(client.createQueue).toHaveBeenCalledWith("Feature to VSIX");
    expect(data.get("ops.queues.b")).toEqual({ selected: "created-b", optedIn: ["created-b"], hidden: [] });
    expect(data.get("ops.queues.a")).toEqual({ optedIn: ["shared"], hidden: [] });
  });

  it("pairs overview for project B to B's exclusive Feature to VSIX queue without error", async () => {
    const queues = [
      { id: "queue-a", name: "Feature to VSIX" },
      { id: "queue-b", name: "Feature to VSIX" },
    ];
    const tracked = [
      { workdir_hash: "a", path: "/a" },
      { workdir_hash: "b", path: "/b" },
    ];
    const graphs = [
      { id: "ga", name: "Feature to VSIX", status: "idle", workdir: "/a", queue: { id: "queue-a", name: "Feature to VSIX" } },
      { id: "gb", name: "Feature to VSIX", status: "idle", workdir: "/b", queue: { id: "queue-b", name: "Feature to VSIX" } },
    ];
    const client = {
      listAllSpecs: vi.fn().mockResolvedValue([]),
      listGraphs: vi.fn(async (workdir?: string) =>
        workdir ? graphs.filter(graph => graph.workdir === workdir) : graphs),
      listQueues: vi.fn(async () => queues),
      listQueueMembers: vi.fn().mockResolvedValue([]),
      createQueue: vi.fn(),
      getProjectContext: vi.fn().mockResolvedValue({ activity: [], project_knowledge: [] }),
    };
    const projects = {
      getProject: (hash: string) => tracked.find(project => project.workdir_hash === hash),
      getConnection: () => "connected",
      getDaemonStatus: vi.fn(),
      trackedProjects: () => tracked,
    };
    const service = new ProjectOverviewService(client as never, projects as never, mockLogger());
    const snapshot = await service.getOverview("b");
    expect(snapshot?.queueError).toBeUndefined();
    expect(snapshot?.graphs).toHaveLength(1);
    expect(snapshot?.graphs[0]).toMatchObject({ id: "gb", queueId: "queue-b", queueName: "Feature to VSIX" });
    expect(snapshot?.queues.map(queue => queue.id)).toEqual(["queue-b"]);
    expect(client.createQueue).not.toHaveBeenCalled();
  });

  it("creates a new queue when B's opted-in bind is also bound to A's same-named graph", async () => {
    const queues = [{ id: "shared", name: "Feature to VSIX" }];
    const tracked = [
      { workdir_hash: "a", path: "/a" },
      { workdir_hash: "b", path: "/b" },
    ];
    const graphs = [
      { id: "ga", name: "Feature to VSIX", status: "idle", workdir: "/a", queue: { id: "shared", name: "Feature to VSIX" } },
      { id: "gb", name: "Feature to VSIX", status: "idle", workdir: "/b", queue: { id: "shared", name: "Feature to VSIX" } },
    ];
    const client = {
      listQueues: vi.fn(async () => [...queues]),
      listGraphs: vi.fn(async (workdir?: string) =>
        workdir ? graphs.filter(graph => graph.workdir === workdir) : graphs),
      createQueue: vi.fn(async (name: string) => {
        const id = "created-b";
        queues.push({ id, name });
        return id;
      }),
    };
    const projects = {
      getProject: (hash: string) => tracked.find(project => project.workdir_hash === hash),
      getConnection: vi.fn().mockReturnValue("connected"),
      trackedProjects: () => tracked,
    };
    const data = new Map<string, unknown>([
      ["ops.queues.b", { optedIn: ["shared"], hidden: [] }],
    ]);
    const state = { get: data.get.bind(data), update: async (key: string, value: unknown) => data.set(key, value) };
    const service = new ProjectOverviewService(client as never, projects as never, mockLogger(), state as never);
    const resolved = await service.resolveOrCreateSameNamedQueue("b", { id: "gb", name: "Feature to VSIX" });
    expect(resolved.queueId).toBe("created-b");
    expect(resolved.queueId).not.toBe("shared");
    expect(client.createQueue).toHaveBeenCalledWith("Feature to VSIX");
  });

  it("leaves a shared Feature to VSIX bind unpaired on overview", async () => {
    const queues = [{ id: "shared", name: "Feature to VSIX" }];
    const tracked = [
      { workdir_hash: "a", path: "/a" },
      { workdir_hash: "b", path: "/b" },
    ];
    const graphs = [
      { id: "ga", name: "Feature to VSIX", status: "idle", workdir: "/a", queue: { id: "shared", name: "Feature to VSIX" } },
      { id: "gb", name: "Feature to VSIX", status: "idle", workdir: "/b", queue: { id: "shared", name: "Feature to VSIX" } },
    ];
    const client = {
      listAllSpecs: vi.fn().mockResolvedValue([]),
      listGraphs: vi.fn(async (workdir?: string) =>
        workdir ? graphs.filter(graph => graph.workdir === workdir) : graphs),
      listQueues: vi.fn(async () => queues),
      listQueueMembers: vi.fn().mockResolvedValue([]),
      createQueue: vi.fn(),
      getProjectContext: vi.fn().mockResolvedValue({ activity: [], project_knowledge: [] }),
    };
    const projects = {
      getProject: (hash: string) => tracked.find(project => project.workdir_hash === hash),
      getConnection: () => "connected",
      getDaemonStatus: vi.fn(),
      trackedProjects: () => tracked,
    };
    const data = new Map<string, unknown>([
      ["ops.queues.b", { optedIn: ["shared"], hidden: [] }],
    ]);
    const state = { get: data.get.bind(data), update: async (key: string, value: unknown) => data.set(key, value) };
    const service = new ProjectOverviewService(client as never, projects as never, mockLogger(), state as never);
    const snapshot = await service.getOverview("b");
    expect(snapshot?.queueError).toBeUndefined();
    expect(snapshot?.graphs[0]?.queueId).toBeUndefined();
    expect(snapshot?.graphs[0]?.queueName).toBeUndefined();
    expect(snapshot?.queues.map(queue => queue.id)).toEqual(["shared"]);
    expect(client.createQueue).not.toHaveBeenCalled();
  });
});

describe("ensureGraphQueues", () => {
  function fixture(options?: {
    graphs?: Array<{
      id: string;
      name: string;
      status?: string;
      workdir?: string;
      archived?: boolean;
      blocked?: boolean;
      queue?: { id: string; name: string } | null;
    }>;
    queues?: Array<{ id: string; name: string }>;
    tracked?: Array<{ workdir_hash: string; path: string }>;
    prefs?: Record<string, { optedIn: string[]; hidden: string[]; selected?: string }>;
    members?: Record<string, Array<{ id: string; name: string; status: string }>>;
  }) {
    const queues = [...(options?.queues ?? [])];
    const graphs = options?.graphs ?? [{ id: "g", name: "Build", status: "idle", workdir: "/p" }];
    const tracked = options?.tracked ?? [{ workdir_hash: "p", path: "/p" }];
    let created = 0;
    const client = {
      listAllSpecs: vi.fn().mockResolvedValue([]),
      listGraphs: vi.fn(async (workdir?: string) =>
        workdir ? graphs.filter(graph => graph.workdir === workdir) : graphs),
      listQueues: vi.fn(async () => [...queues]),
      listQueueMembers: vi.fn(async (queueId: string) => options?.members?.[queueId] ?? []),
      getProjectContext: vi.fn().mockResolvedValue({ activity: [], project_knowledge: [] }),
      createQueue: vi.fn(async (name: string) => {
        created += 1;
        const id = created === 1 ? "new" : `new-${created}`;
        queues.push({ id, name });
        return id;
      }),
    };
    const projects = {
      getProject: (hash: string) => tracked.find(project => project.workdir_hash === hash),
      getConnection: vi.fn().mockReturnValue("connected"),
      getDaemonStatus: vi.fn(),
      getConnectionError: vi.fn(),
      trackedProjects: () => tracked,
    };
    const data = new Map<string, unknown>(Object.entries(options?.prefs ?? {}));
    const state = { get: data.get.bind(data), update: async (key: string, value: unknown) => data.set(key, value) };
    const service = new ProjectOverviewService(client as never, projects as never, mockLogger(), state as never);
    return { client, projects, queues, data, service, graphs };
  }

  it("creates Build once, opts it in, and the overview snapshot shows it", async () => {
    const { service, client, data } = fixture();
    await service.ensureGraphQueues("p");
    expect(client.createQueue).toHaveBeenCalledOnce();
    expect(client.createQueue).toHaveBeenCalledWith("Build");
    expect(data.get("ops.queues.p")).toEqual({ selected: "new", optedIn: ["new"], hidden: [] });
    const snapshot = await service.getOverview("p");
    expect(snapshot?.queues.map(queue => ({ id: queue.id, name: queue.name }))).toEqual([
      { id: "new", name: "Build" },
    ]);
    expect(snapshot?.selectedQueueId).toBe("new");
  });

  it("does not call createQueue again on a second ensure", async () => {
    const { service, client } = fixture();
    await service.ensureGraphQueues("p");
    await service.ensureGraphQueues("p");
    expect(client.createQueue).toHaveBeenCalledOnce();
  });

  it("does not create a queue from getOverview alone", async () => {
    const { service, client } = fixture();
    await service.getOverview("p");
    expect(client.createQueue).not.toHaveBeenCalled();
  });

  it("does not unhide a hidden exclusive Build queue or create a replacement", async () => {
    const { service, client, data } = fixture({
      queues: [{ id: "hidden", name: "Build" }],
      prefs: { "ops.queues.p": { optedIn: ["hidden"], hidden: ["hidden"] } },
    });
    await expect(service.ensureGraphQueues("p")).rejects.toThrow("Queue hidden from this project");
    expect(client.createQueue).not.toHaveBeenCalled();
    expect(data.get("ops.queues.p")).toEqual({ optedIn: ["hidden"], hidden: ["hidden"] });
    const snapshot = await service.getOverview("p");
    expect(snapshot?.queues).toEqual([]);
    expect(snapshot?.hiddenQueues).toEqual([{ id: "hidden", name: "Build" }]);
  });

  it("refuses duplicate exclusive Build queues without creating another", async () => {
    const { service, client } = fixture({
      queues: [{ id: "dup1", name: "Build" }, { id: "dup2", name: "Build" }],
      prefs: { "ops.queues.p": { optedIn: ["dup1", "dup2"], hidden: [] } },
    });
    await expect(service.ensureGraphQueues("p")).rejects.toThrow(/Multiple queues named "Build"/);
    expect(client.createQueue).not.toHaveBeenCalled();
  });

  it("creates no queue when the project has no graphs", async () => {
    const { service, client } = fixture({ graphs: [] });
    await service.ensureGraphQueues("p");
    expect(client.createQueue).not.toHaveBeenCalled();
  });

  it("creates no queue when the only graphs are archived", async () => {
    const { service, client } = fixture({
      graphs: [{ id: "g", name: "Build", status: "idle", workdir: "/p", archived: true }],
    });
    await service.ensureGraphQueues("p");
    expect(client.createQueue).not.toHaveBeenCalled();
  });

  it("creates one queue when ensure calls overlap", async () => {
    const { service, client, queues } = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const create = client.createQueue.getMockImplementation()!;
    client.createQueue.mockImplementation(async (name: string) => {
      await gate;
      return create(name);
    });
    const pending = Promise.all([service.ensureGraphQueues("p"), service.ensureGraphQueues("p")]);
    await vi.waitFor(() => expect(client.createQueue).toHaveBeenCalledOnce());
    release();
    await pending;
    expect(client.createQueue).toHaveBeenCalledOnce();
    expect(client.createQueue).toHaveBeenCalledWith("Build");
    expect(queues).toEqual([{ id: "new", name: "Build" }]);
  });

  it("does not opt in a foreign project's same-named queue and creates this project's queue", async () => {
    const { service, client, data } = fixture({
      queues: [{ id: "foreign", name: "Build" }],
      tracked: [
        { workdir_hash: "p", path: "/p" },
        { workdir_hash: "other", path: "/other" },
      ],
      prefs: { "ops.queues.other": { optedIn: ["foreign"], hidden: [] } },
    });
    await service.ensureGraphQueues("p");
    expect(client.createQueue).toHaveBeenCalledOnce();
    expect(client.createQueue).toHaveBeenCalledWith("Build");
    expect(data.get("ops.queues.p")).toEqual({ selected: "new", optedIn: ["new"], hidden: [] });
    expect(data.get("ops.queues.other")).toEqual({ optedIn: ["foreign"], hidden: [] });
  });

  it("creates a missing sibling queue even when another graph name is hidden", async () => {
    const { service, client, data } = fixture({
      graphs: [
        { id: "g1", name: "Build", status: "idle", workdir: "/p" },
        { id: "g2", name: "Ship", status: "idle", workdir: "/p" },
      ],
      queues: [{ id: "hidden", name: "Build" }],
      prefs: { "ops.queues.p": { optedIn: ["hidden"], hidden: ["hidden"] } },
    });
    await expect(service.ensureGraphQueues("p")).rejects.toThrow("Queue hidden from this project");
    expect(client.createQueue).toHaveBeenCalledOnce();
    expect(client.createQueue).toHaveBeenCalledWith("Ship");
    expect(data.get("ops.queues.p")).toEqual({
      selected: "new", optedIn: ["hidden", "new"], hidden: ["hidden"],
    });
  });

  const homelabMembers = [
    { id: "docs-4", name: "DOCS-4", status: "running" },
    { id: "docs-5", name: "DOCS-5", status: "pending" },
  ];

  it("adopts a usable Homelab specs bind and does not create Homelab Spec Loop", async () => {
    const { service, client, data } = fixture({
      graphs: [{
        id: "g",
        name: "Homelab Spec Loop",
        status: "running",
        workdir: "/p",
        queue: { id: "homelab-specs", name: "Homelab specs" },
      }],
      queues: [{ id: "homelab-specs", name: "Homelab specs" }],
      members: { "homelab-specs": homelabMembers },
    });
    await service.ensureGraphQueues("p");
    expect(client.createQueue).not.toHaveBeenCalled();
    expect(data.get("ops.queues.p")).toEqual({ optedIn: ["homelab-specs"], hidden: [] });
    const snapshot = await service.getOverview("p");
    expect(snapshot?.queues.map(queue => queue.id)).toEqual(["homelab-specs"]);
    expect(snapshot?.selectedQueueId).toBe("homelab-specs");
    expect(snapshot?.members?.some(member => member.id === "docs-4" && member.status === "running")).toBe(true);
  });

  it("selects the busy Homelab specs bind when leftover Homelab Spec Loop is empty and selected", async () => {
    const { service, client, data, queues } = fixture({
      graphs: [{
        id: "g",
        name: "Homelab Spec Loop",
        status: "running",
        workdir: "/p",
        queue: { id: "homelab-specs", name: "Homelab specs" },
      }],
      queues: [
        { id: "homelab-specs", name: "Homelab specs" },
        { id: "leftover", name: "Homelab Spec Loop" },
      ],
      prefs: { "ops.queues.p": { selected: "leftover", optedIn: ["leftover"], hidden: [] } },
      members: { "homelab-specs": homelabMembers, leftover: [] },
    });
    await service.ensureGraphQueues("p");
    expect(client.createQueue).not.toHaveBeenCalled();
    const snapshot = await service.getOverview("p");
    expect(snapshot?.queues.some(queue => queue.id === "homelab-specs")).toBe(true);
    expect(snapshot?.queues.some(queue => queue.id === "leftover")).toBe(true);
    expect(snapshot?.selectedQueueId).toBe("homelab-specs");
    expect(snapshot?.members).toEqual(homelabMembers);
    expect(queues.some(queue => queue.id === "leftover")).toBe(true);
    expect((data.get("ops.queues.p") as { selected?: string }).selected).toBe("homelab-specs");
    const explicit = await service.getOverview("p", "leftover");
    expect(explicit?.selectedQueueId).toBe("leftover");
    expect(explicit?.members).toEqual([]);
  });

  it("does not override leftover selection when leftover or bind members cannot be listed", async () => {
    const { service, client } = fixture({
      graphs: [{
        id: "g",
        name: "Homelab Spec Loop",
        status: "running",
        workdir: "/p",
        queue: { id: "homelab-specs", name: "Homelab specs" },
      }],
      queues: [
        { id: "homelab-specs", name: "Homelab specs" },
        { id: "leftover", name: "Homelab Spec Loop" },
      ],
      prefs: { "ops.queues.p": { selected: "leftover", optedIn: ["leftover", "homelab-specs"], hidden: [] } },
      members: { "homelab-specs": homelabMembers, leftover: [] },
    });
    client.listQueueMembers.mockImplementation(async (queueId: string) => {
      if (queueId === "leftover") throw new Error("partial");
      return homelabMembers;
    });
    const snapshot = await service.getOverview("p");
    expect(snapshot?.selectedQueueId).toBe("leftover");
    expect(snapshot?.queueError).toContain("Cannot read queue");
  });

  it("does not unhide a hidden Homelab specs bind or create a replacement queue", async () => {
    const { service, client, data } = fixture({
      graphs: [{
        id: "g",
        name: "Homelab Spec Loop",
        status: "running",
        workdir: "/p",
        queue: { id: "homelab-specs", name: "Homelab specs" },
      }],
      queues: [{ id: "homelab-specs", name: "Homelab specs" }],
      prefs: { "ops.queues.p": { optedIn: ["homelab-specs"], hidden: ["homelab-specs"] } },
    });
    await expect(service.ensureGraphQueues("p")).rejects.toThrow("Queue hidden from this project");
    expect(client.createQueue).not.toHaveBeenCalled();
    expect(data.get("ops.queues.p")).toEqual({ optedIn: ["homelab-specs"], hidden: ["homelab-specs"] });
    const snapshot = await service.getOverview("p");
    expect(snapshot?.queues).toEqual([]);
    expect(snapshot?.hiddenQueues).toEqual([{ id: "homelab-specs", name: "Homelab specs" }]);
  });

  it("pairs a busy Feature to VSIX graph to a differently named bind", async () => {
    const { service } = fixture({
      graphs: [{
        id: "g",
        name: "Feature to VSIX",
        status: "running",
        workdir: "/p",
        queue: { id: "alpha", name: "Alpha" },
      }],
      queues: [
        { id: "alpha", name: "Alpha" },
        { id: "named", name: "Feature to VSIX" },
      ],
      prefs: { "ops.queues.p": { optedIn: ["named"], hidden: [] } },
    });
    const snapshot = await service.getOverview("p");
    expect(snapshot?.graphs[0]).toMatchObject({
      queueId: "alpha",
      queueName: "Alpha",
    });
    expect(snapshot?.graphs[0].queueIdInferred).toBeFalsy();
    expect(snapshot?.queues.some(q => q.id === "alpha")).toBe(true);
    expect(snapshot?.queues.some(q => q.id === "named")).toBe(true);
  });

  it("does not opt in a bind claimed by another tracked project", async () => {
    const { service, client, data } = fixture({
      graphs: [
        {
          id: "g",
          name: "Homelab Spec Loop",
          status: "running",
          workdir: "/p",
          queue: { id: "shared", name: "Homelab specs" },
        },
        {
          id: "other-g",
          name: "Homelab Spec Loop",
          status: "idle",
          workdir: "/other",
          queue: { id: "shared", name: "Homelab specs" },
        },
      ],
      queues: [{ id: "shared", name: "Homelab specs" }],
      tracked: [
        { workdir_hash: "p", path: "/p" },
        { workdir_hash: "other", path: "/other" },
      ],
    });
    await service.ensureGraphQueues("p");
    expect((data.get("ops.queues.p") as { optedIn?: string[] } | undefined)?.optedIn ?? []).not.toContain("shared");
    expect(client.createQueue).toHaveBeenCalledWith("Homelab Spec Loop");
  });
});

