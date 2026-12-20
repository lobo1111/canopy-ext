import { describe, expect, it } from "vitest";
import {
  groupGraphExecutions,
  isBusyGraphStatus,
  type NodeRunEntry,
} from "../../shared/protocol";
import {
  specRunPairing,
  toSpecRunGraphOption,
} from "../../src/services/projectWorkspaceService";
import type { QueueClaimContext } from "../../src/services/projectQueueIdentity";

function run(partial: Partial<NodeRunEntry> & Pick<NodeRunEntry, "id" | "nodeId">): NodeRunEntry {
  return {
    graphId: "g1",
    graphName: "Feature to VSIX",
    nodeName: partial.nodeId,
    status: "pass",
    iteration: 1,
    startedAt: "2026-12-15T10:00:00Z",
    ...partial,
  };
}

describe("groupGraphExecutions", () => {
  it("keeps daemon execution ids distinct and newest-first", () => {
    const executions = groupGraphExecutions([
      run({
        id: "a1",
        nodeId: "n1",
        executionId: "e-feat4-1",
        specId: "s4",
        specCode: "FEAT-4",
        startedAt: "2026-12-15T10:00:00Z",
      }),
      run({
        id: "a2",
        nodeId: "n2",
        executionId: "e-feat6",
        specId: "s6",
        specCode: "FEAT-6",
        startedAt: "2026-12-15T11:00:00Z",
      }),
      run({
        id: "a3",
        nodeId: "n1",
        executionId: "e-feat4-2",
        specId: "s4",
        specCode: "FEAT-4",
        startedAt: "2026-12-15T12:00:00Z",
      }),
      run({
        id: "a4",
        nodeId: "n2",
        executionId: "e-feat4-1",
        specId: "s4",
        specCode: "FEAT-4",
        startedAt: "2026-12-15T10:05:00Z",
      }),
    ]);

    expect(executions).toHaveLength(3);
    expect(executions.map((e) => e.id)).toEqual([
      "e-feat4-2",
      "e-feat6",
      "e-feat4-1",
    ]);
    expect(executions.filter((e) => e.specCode === "FEAT-4")).toHaveLength(2);
    expect(executions.find((e) => e.id === "e-feat4-1")?.attemptCount).toBe(2);
  });

  it("labels legacy attempts without inventing execution ids", () => {
    const executions = groupGraphExecutions([
      run({
        id: "legacy-1",
        nodeId: "n1",
        specId: "s4",
        specCode: "FEAT-4",
        startedAt: "2026-12-14T09:00:00Z",
      }),
      run({
        id: "legacy-2",
        nodeId: "n2",
        specId: "s6",
        specCode: "FEAT-6",
        startedAt: "2026-12-14T10:00:00Z",
      }),
    ]);

    expect(executions).toHaveLength(2);
    expect(executions.every((e) => e.id === undefined)).toBe(true);
    expect(executions[0].specCode).toBe("FEAT-6");
    expect(executions[1].specCode).toBe("FEAT-4");
  });

  it("does not mix known and unknown bindings into one bucket", () => {
    const executions = groupGraphExecutions([
      run({
        id: "k1",
        nodeId: "n1",
        executionId: "e1",
        specId: "s4",
        specCode: "FEAT-4",
      }),
      run({
        id: "u1",
        nodeId: "n1",
        specId: "s4",
        specCode: "FEAT-4",
      }),
    ]);
    expect(executions).toHaveLength(2);
    expect(executions.some((e) => e.id === "e1")).toBe(true);
    expect(executions.some((e) => e.id === undefined)).toBe(true);
  });
});

describe("isBusyGraphStatus / toSpecRunGraphOption", () => {
  it("disables Run now on busy graphs but keeps queue eligible", () => {
    const option = toSpecRunGraphOption({
      id: "g1",
      name: "Feature to VSIX",
      status: "running",
      queue: { id: "q1", name: "feat7" },
    });
    expect(option.busy).toBe(true);
    expect(option.runDisabledReason).toBe("Graph busy — use Add to queue");
    expect(option.queueDisabledReason).toBeUndefined();
    expect(option.queueId).toBe("q1");
  });

  it("keeps Run/Queue eligible when no queue exists yet (host lazy-creates)", () => {
    const option = toSpecRunGraphOption({
      id: "g1",
      name: "Orphan",
      status: "completed",
      queue: null,
    });
    expect(option.runDisabledReason).toBeUndefined();
    expect(option.queueDisabledReason).toBeUndefined();
    expect(option.queueId).toBeUndefined();
  });

  function claimContext(partial: Partial<QueueClaimContext> & Pick<QueueClaimContext, "queues" | "allGraphs">): QueueClaimContext {
    return {
      projectHash: "p",
      projectPath: "/p",
      scopedGraphIds: new Set(partial.allGraphs.map(graph => graph.id).filter((id): id is string => Boolean(id))),
      tracked: [{ workdir_hash: "p", path: "/p" }],
      optedInFor: () => partial.queues.map(queue => queue.id),
      hiddenFor: () => [],
      ...partial,
    };
  }

  it("prefers a unique same-named queue over a mismatched daemon bind", () => {
    const graph = {
      id: "g1",
      name: "Feature to VSIX",
      status: "idle",
      workdir: "/p",
      queue: { id: "old", name: "canopy-ext FEAT-42" },
    };
    const queues = [
      { id: "old", name: "canopy-ext FEAT-42" },
      { id: "fresh", name: "Feature to VSIX" },
    ];
    const option = toSpecRunGraphOption(graph, specRunPairing(graph, claimContext({
      queues,
      allGraphs: [graph],
    })));
    expect(option.queueId).toBe("fresh");
    expect(option.queueName).toBe("Feature to VSIX");
  });

  it("does not select a globally unique foreign queue named like the graph", () => {
    const graph = {
      id: "g1",
      name: "Feature to VSIX",
      status: "idle",
      workdir: "/p",
      queue: null,
    };
    const option = toSpecRunGraphOption(graph, specRunPairing(graph, claimContext({
      queues: [],
      allGraphs: [graph],
      optedInFor: () => [],
    })));
    expect(option.queueId).toBeUndefined();
    expect(option.queueName).toBeUndefined();
  });

  it("clears a shared daemon bind that another project already claims", () => {
    const graph = {
      id: "g1",
      name: "Feature to VSIX",
      status: "idle",
      workdir: "/p",
      queue: { id: "shared", name: "Feature to VSIX" },
    };
    const other = {
      id: "g2",
      name: "Feature to VSIX",
      status: "idle",
      workdir: "/other",
      queue: { id: "shared", name: "Feature to VSIX" },
    };
    const option = toSpecRunGraphOption(graph, specRunPairing(graph, claimContext({
      queues: [{ id: "shared", name: "Feature to VSIX" }],
      allGraphs: [graph, other],
      tracked: [
        { workdir_hash: "p", path: "/p" },
        { workdir_hash: "other", path: "/other" },
      ],
      optedInFor: () => [],
    })));
    expect(option.queueId).toBeUndefined();
    expect(option.queueName).toBeUndefined();
  });

  it("pairs a busy graph to a usable differently named bind even when a leftover same-named queue exists", () => {
    const graph = {
      id: "g1",
      name: "Feature to VSIX",
      status: "running",
      workdir: "/p",
      queue: { id: "bind", name: "Homelab specs" },
    };
    const option = toSpecRunGraphOption(graph, specRunPairing(graph, claimContext({
      queues: [
        { id: "bind", name: "Homelab specs" },
        { id: "leftover", name: "Feature to VSIX" },
      ],
      allGraphs: [graph],
    })));
    expect(option.queueId).toBe("bind");
    expect(option.queueName).toBe("Homelab specs");
  });

  it("treats blocked graphs as busy", () => {
    expect(isBusyGraphStatus("paused", true)).toBe(true);
    expect(isBusyGraphStatus("completed", false)).toBe(false);
  });

  it("FIX-38: marks awaiting_approval busy so Run now queues", () => {
    const option = toSpecRunGraphOption({
      id: "g1",
      name: "Feature to VSIX",
      status: "awaiting_approval",
      queue: { id: "q1", name: "feat7" },
    });
    expect(option.busy).toBe(true);
    expect(option.runDisabledReason).toBe("Graph busy — use Add to queue");
  });
});
