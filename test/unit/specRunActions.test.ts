import { describe, expect, it, vi } from "vitest";
import { ProjectWorkspaceService } from "../../src/services/projectWorkspaceService";
import type { CanopyClient } from "../../src/services/canopyClient";
import type { ProjectService } from "../../src/services/projectService";
import type { Logger } from "../../src/output/logger";
import {
  buildSpecActionRequest,
  resolveSpecActionState,
  type SpecRunGraphOption,
} from "../../shared/protocol";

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

describe("runOrQueueSpec", () => {
  it.each(["queue", "run"] as const)("blocks %s for raw failed members before mutation", async action => {
    const { service, listQueueMembers, queueAddSpec, reopenSkippedSpec, graphControlRun } = setup();
    listQueueMembers.mockResolvedValueOnce([{ id: "s", name: "Broken", status: "failed" }]);
    const result = await service.runOrQueueSpec("hash", { action, specId: "s", graphId: "g1", queueId: "q1" });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/already queued/i);
    expect(queueAddSpec).not.toHaveBeenCalled();
    expect(reopenSkippedSpec).not.toHaveBeenCalled();
    expect(graphControlRun).not.toHaveBeenCalled();
  });

  function setup(overrides?: {
    graphStatus?: string;
    queueId?: string | null;
    runResult?: { executionId?: string };
    addError?: Error;
    addErrors?: Error[];
    runError?: Error;
    graphs?: Array<{
      id: string;
      name: string;
      status: string;
      queue: { id: string; name: string } | null;
      archived?: boolean;
    }>;
    queues?: Array<{ id: string; name: string }>;
    overviewQueues?: Array<{ id: string; name: string }>;
  }) {
    const queueAddSpec = overrides?.addErrors
      ? overrides.addErrors.reduce(
          (mock, err) => mock.mockRejectedValueOnce(err),
          vi.fn(),
        ).mockResolvedValue(undefined)
      : overrides?.addError
        ? vi.fn().mockRejectedValue(overrides.addError)
        : vi.fn().mockResolvedValue(undefined);
    const reopenSkippedSpec = vi.fn().mockResolvedValue(undefined);
    const graphControlRun = overrides?.runError
      ? vi.fn().mockRejectedValue(overrides.runError)
      : vi.fn().mockResolvedValue(overrides?.runResult ?? {});
    const defaultGraphs = [
      {
        id: "g1",
        name: "Feature to VSIX",
        status: overrides?.graphStatus ?? "completed",
        queue:
          overrides?.queueId === null
            ? null
            : { id: overrides?.queueId ?? "q1", name: "feat7" },
      },
      {
        id: "g2",
        name: "Other",
        status: "idle",
        queue: { id: "q2", name: "other" },
      },
    ];
    const listQueueMembers = vi.fn(async () => queueAddSpec.mock.calls.map(([, id]) =>
      ({ id, name: id, status: "pending" })));
    const client = {
      listQueueMembers,
      queueAddSpec,
      reopenSkippedSpec,
      graphControlRun,
      listGraphs: vi.fn().mockResolvedValue(overrides?.graphs ?? defaultGraphs),
    } as unknown as CanopyClient;
    const refreshAfterWrite = vi.fn().mockResolvedValue(undefined);
    const projects = {
      refreshAfterWrite,
      getProject: vi.fn(() => ({
        workdir_hash: "hash",
        path: "/tmp/workspace",
        name: "canopy-ext",
      })),
      trackedProjects: vi.fn(() => [{
        workdir_hash: "hash",
        path: "/tmp/workspace",
      }]),
    } as unknown as ProjectService;
    const overview = {
      getOverview: vi.fn().mockResolvedValue({
        queues: overrides?.overviewQueues ?? [
          { id: "q1", name: "Feature to VSIX" },
          { id: "q2", name: "Other" },
        ],
        hiddenQueues: [],
      }),
      queuePrefs: vi.fn(() => ({ optedIn: ["q1", "q2"], hidden: [] })),
      resolveOrCreateSameNamedQueue: vi.fn(async (_hash: string, graph: { id: string; name: string }) => {
        if (graph.id === "g2") return { queueId: "q2" };
        if (overrides?.queueId === null) return { queueId: "created" };
        return { queueId: overrides?.queueId ?? "q1" };
      }),
    };
    const listQueues = vi.fn().mockResolvedValue(overrides?.queues ?? [
      { id: "q1", name: "Feature to VSIX" },
      { id: "q2", name: "Other" },
      { id: "created", name: "Feature to VSIX" },
    ]);
    Object.assign(client, { listQueues });
    const service = new ProjectWorkspaceService(client, projects, mockLogger(), overview as never);
    return { service, overview, refreshAfterWrite, listQueueMembers, queueAddSpec, reopenSkippedSpec, graphControlRun, listQueues };
  }

  it.each(["queue", "run"] as const)("refuses %s when bound queue is project-hidden", async action => {
    const { service, overview, queueAddSpec, graphControlRun } = setup();
    overview.getOverview.mockResolvedValue({
      queues: [],
      hiddenQueues: [{ id: "q1", name: "feat7" }],
    });
    const result = await service.runOrQueueSpec("hash", {
      action, specId: "s", graphId: "g1", queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Queue hidden from this project");
    expect(queueAddSpec).not.toHaveBeenCalled();
    expect(graphControlRun).not.toHaveBeenCalled();
  });

  it("refreshes a committed reopen when enqueue still fails", async () => {
    const { service, refreshAfterWrite } = setup({
      addErrors: [new Error("cannot add: status is failed"), new Error("denied")],
    });
    refreshAfterWrite.mockRejectedValueOnce(new Error("refresh unavailable"));
    const result = await service.runOrQueueSpec("hash", {
      action: "queue", specId: "s", graphId: "g1", queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("denied");
    expect(refreshAfterWrite).toHaveBeenCalledOnce();
  });

  it("T1: Run now adds the exact spec once then launches with the selected queue", async () => {
    const { service, queueAddSpec, graphControlRun, refreshAfterWrite } = setup({
      runResult: { executionId: "exec-1" },
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat4",
      graphId: "g1",
      queueId: "q1",
    });
    expect(refreshAfterWrite).toHaveBeenCalledOnce();
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
    expect(queueAddSpec).toHaveBeenCalledWith("q1", "spec-feat4");
    expect(graphControlRun).toHaveBeenCalledTimes(1);
    expect(graphControlRun).toHaveBeenCalledWith("g1", {
      queueId: "q1",
      workdir: "/tmp/workspace",
    });
    expect(result.ok).toBe(true);
    expect(result.executionId).toBe("exec-1");
    expect(result.message).toContain("execution exec-1");
  });

  it("T2: Add to queue does not start a second execution", async () => {
    const { service, queueAddSpec, graphControlRun } = setup({
      graphStatus: "running",
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "queue",
      specId: "spec-feat6",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(/Queued on Feature to VSIX/i);
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
    expect(queueAddSpec).toHaveBeenCalledWith("q1", "spec-feat6");
    expect(graphControlRun).not.toHaveBeenCalled();
    expect(result.executionId).toBeUndefined();
  });

  it("T3: switching to graph B Run uses B ids exactly once", async () => {
    const { service, queueAddSpec, graphControlRun } = setup({
      runResult: { executionId: "exec-b" },
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat5",
      graphId: "g2",
      queueId: "q2",
    });
    expect(result.ok).toBe(true);
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
    expect(queueAddSpec).toHaveBeenCalledWith("q2", "spec-feat5");
    expect(graphControlRun).toHaveBeenCalledTimes(1);
    expect(graphControlRun).toHaveBeenCalledWith("g2", {
      queueId: "q2",
      workdir: "/tmp/workspace",
    });
    expect(result.graphId).toBe("g2");
    expect(result.queueId).toBe("q2");
  });

  it("T4: switching to graph B Queue uses B ids exactly once with no run", async () => {
    const { service, queueAddSpec, graphControlRun } = setup();
    const result = await service.runOrQueueSpec("hash", {
      action: "queue",
      specId: "spec-feat5",
      graphId: "g2",
      queueId: "q2",
    });
    expect(result.ok).toBe(true);
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
    expect(queueAddSpec).toHaveBeenCalledWith("q2", "spec-feat5");
    expect(graphControlRun).not.toHaveBeenCalled();
    expect(result.graphId).toBe("g2");
    expect(result.queueId).toBe("q2");
  });

  it("T6: resolve-or-creates when the graph has no daemon-bound queue", async () => {
    const { service, overview, queueAddSpec, graphControlRun } = setup({
      queueId: null,
      queues: [{ id: "q2", name: "Other" }],
    });
    overview.getOverview.mockResolvedValue({
      queues: [{ id: "created", name: "Feature to VSIX" }],
      hiddenQueues: [],
    });
    const queue = await service.runOrQueueSpec("hash", {
      action: "queue",
      specId: "spec-feat5",
      graphId: "g1",
      queueId: "",
    });
    expect(queue.ok).toBe(true);
    expect(overview.resolveOrCreateSameNamedQueue).toHaveBeenCalledWith("hash", {
      id: "g1",
      name: "Feature to VSIX",
    });
    expect(queueAddSpec).toHaveBeenCalledWith("created", "spec-feat5");
    expect(graphControlRun).not.toHaveBeenCalled();
    expect(queue.queueId).toBe("created");
  });

  it("T7: refuses Run now on a busy graph without launching", async () => {
    const { service, queueAddSpec, graphControlRun } = setup({
      graphStatus: "running",
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat4",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/busy/i);
    expect(queueAddSpec).not.toHaveBeenCalled();
    expect(graphControlRun).not.toHaveBeenCalled();
  });

  it("returns Started on graph when daemon omits execution_id", async () => {
    const { service } = setup({ runResult: {} });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat4",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(true);
    expect(result.executionId).toBeUndefined();
    expect(result.message).toBe("Started on Feature to VSIX");
    expect(result.message).not.toContain("execution unknown");
  });

  it("T8: rejects a stale graph that left the project", async () => {
    const { service, queueAddSpec, graphControlRun } = setup();
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat4",
      graphId: "missing",
      queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/no longer in project/i);
    expect(queueAddSpec).not.toHaveBeenCalled();
    expect(graphControlRun).not.toHaveBeenCalled();
  });

  it("T9: ignores a stale client queueId and uses the paired queue", async () => {
    const { service, overview, queueAddSpec, graphControlRun } = setup({
      runResult: { executionId: "exec-same" },
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat5",
      graphId: "g1",
      queueId: "stale-q",
    });
    expect(overview.resolveOrCreateSameNamedQueue).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(queueAddSpec).toHaveBeenCalledWith("q1", "spec-feat5");
    expect(graphControlRun).toHaveBeenCalledWith("g1", {
      queueId: "q1",
      workdir: "/tmp/workspace",
    });
    expect(result.queueId).toBe("q1");
  });

  it("enqueues a busy graph to the usable bind when a leftover same-named queue exists", async () => {
    const { service, overview, queueAddSpec } = setup({
      graphStatus: "running",
      graphs: [{
        id: "g1",
        name: "Homelab Spec Loop",
        status: "running",
        queue: { id: "bind", name: "Homelab specs" },
      }],
      queues: [
        { id: "bind", name: "Homelab specs" },
        { id: "leftover", name: "Homelab Spec Loop" },
      ],
      overviewQueues: [
        { id: "bind", name: "Homelab specs" },
        { id: "leftover", name: "Homelab Spec Loop" },
      ],
    });
    overview.queuePrefs.mockReturnValue({ optedIn: ["bind", "leftover"], hidden: [] });
    const result = await service.runOrQueueSpec("hash", {
      action: "queue",
      specId: "docs-4",
      graphId: "g1",
      queueId: "leftover",
    });
    expect(result.ok).toBe(true);
    expect(overview.resolveOrCreateSameNamedQueue).not.toHaveBeenCalled();
    expect(queueAddSpec).toHaveBeenCalledWith("bind", "docs-4");
    expect(result.queueId).toBe("bind");
  });

  it("T10: preserves selection context on transport failure", async () => {
    const { service } = setup({ addError: new Error("daemon down") });
    const result = await service.runOrQueueSpec("hash", {
      action: "queue",
      specId: "spec-feat4",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("daemon down");
    expect(result.graphId).toBe("g1");
    expect(result.queueId).toBe("q1");
  });

  it("T11: add ok then run fail admits already queued and keeps selection", async () => {
    const { service, queueAddSpec, graphControlRun } = setup({
      runError: new Error("daemon refused run"),
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat5",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/already queued/i);
    expect(result.message).toContain("daemon refused run");
    expect(result.graphId).toBe("g1");
    expect(result.queueId).toBe("q1");
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
    expect(graphControlRun).toHaveBeenCalledTimes(1);
  });

  it("allows Run on a completed graph (no client status gate)", async () => {
    const { service, queueAddSpec, graphControlRun } = setup({
      graphStatus: "completed",
      runResult: { executionId: "exec-reuse" },
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-completed",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(true);
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
    expect(graphControlRun).toHaveBeenCalledTimes(1);
  });

  it("reopens once on status refusal then queues", async () => {
    const { service, queueAddSpec, reopenSkippedSpec } = setup({
      addErrors: [new Error("cannot add: status is failed")],
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "queue",
      specId: "spec-failed",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(true);
    expect(queueAddSpec).toHaveBeenCalledTimes(2);
    expect(reopenSkippedSpec).toHaveBeenCalledTimes(1);
    expect(reopenSkippedSpec).toHaveBeenCalledWith("spec-failed");
    expect(reopenSkippedSpec.mock.invocationCallOrder[0])
      .toBeLessThan(queueAddSpec.mock.invocationCallOrder[1]);
  });

  it("does not reopen on non-status queue errors", async () => {
    const { service, queueAddSpec, reopenSkippedSpec } = setup({
      addError: new Error("timeout"),
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "queue",
      specId: "spec-failed",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("timeout");
    expect(reopenSkippedSpec).not.toHaveBeenCalled();
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
  });

  it("preserves already-queued partial-fail wording after successful add", async () => {
    const { service, queueAddSpec, reopenSkippedSpec, graphControlRun } = setup({
      runError: new Error("daemon refused run"),
    });
    const result = await service.runOrQueueSpec("hash", {
      action: "run",
      specId: "spec-feat5",
      graphId: "g1",
      queueId: "q1",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/already queued/i);
    expect(reopenSkippedSpec).not.toHaveBeenCalled();
    expect(queueAddSpec).toHaveBeenCalledTimes(1);
    expect(graphControlRun).toHaveBeenCalledTimes(1);
  });
});

describe("resolveSpecActionState", () => {
  const eligible: SpecRunGraphOption = {
    id: "g1",
    name: "G",
    status: "completed",
    queueId: "q1",
    blocked: false,
    busy: false,
  };

  it("T5: locks both actions when no graph is selected", () => {
    const state = resolveSpecActionState(undefined);
    expect(state.runDisabled).toBe(true);
    expect(state.queueDisabled).toBe(true);
    expect(state.hint).toMatch(/No graphs/i);
  });

  it("T6: allows Run/Queue when queueId is absent (host lazy-creates)", () => {
    const state = resolveSpecActionState({
      ...eligible,
      queueId: undefined,
    });
    expect(state.runDisabled).toBe(false);
    expect(state.queueDisabled).toBe(false);
  });

  it("T7: busy graph disables Run but keeps Queue", () => {
    const state = resolveSpecActionState({
      ...eligible,
      busy: true,
      runDisabledReason: "Graph busy — use Add to queue",
    });
    expect(state.runDisabled).toBe(true);
    expect(state.queueDisabled).toBe(false);
    expect(state.hint).toMatch(/busy/i);
  });

  it("T12: locks both actions while a request is pending", () => {
    const state = resolveSpecActionState(eligible, "run");
    expect(state.runDisabled).toBe(true);
    expect(state.queueDisabled).toBe(true);
  });
});

describe("buildSpecActionRequest (T13)", () => {
  const graphA: SpecRunGraphOption = {
    id: "g1",
    name: "Feature to VSIX",
    status: "completed",
    queueId: "q1",
    queueName: "feat7",
    blocked: false,
    busy: false,
  };
  const graphB: SpecRunGraphOption = {
    id: "g2",
    name: "Other",
    status: "idle",
    queueId: "q2",
    queueName: "other",
    blocked: false,
    busy: false,
  };

  it("posts exact selected graph ids for Run and Queue", () => {
    expect(
      buildSpecActionRequest("run", "hash", "spec-1", graphA),
    ).toEqual({
      type: "runSpecNow",
      projectHash: "hash",
      specId: "spec-1",
      graphId: "g1",
      queueId: "q1",
    });
    expect(
      buildSpecActionRequest("queue", "hash", "spec-1", graphA),
    ).toEqual({
      type: "queueSpec",
      projectHash: "hash",
      specId: "spec-1",
      graphId: "g1",
      queueId: "q1",
    });
  });

  it("switching to graph B changes ids with no silent substitute", () => {
    expect(
      buildSpecActionRequest("run", "hash", "spec-1", graphB),
    ).toEqual({
      type: "runSpecNow",
      projectHash: "hash",
      specId: "spec-1",
      graphId: "g2",
      queueId: "q2",
    });
    expect(
      buildSpecActionRequest("queue", "hash", "spec-1", graphB),
    ).toEqual({
      type: "queueSpec",
      projectHash: "hash",
      specId: "spec-1",
      graphId: "g2",
      queueId: "q2",
    });
  });

  it("refuses ineligible graphs instead of inventing ids", () => {
    expect(buildSpecActionRequest("run", "hash", "spec-1", undefined)).toBeUndefined();
    expect(
      buildSpecActionRequest("run", "hash", "spec-1", {
        ...graphA,
        queueId: undefined,
      }),
    ).toEqual({
      type: "runSpecNow",
      projectHash: "hash",
      specId: "spec-1",
      graphId: "g1",
      queueId: "",
    });
    expect(
      buildSpecActionRequest("run", "hash", "spec-1", {
        ...graphA,
        runDisabledReason: "Graph busy — use Add to queue",
      }),
    ).toBeUndefined();
  });
});
