import { describe, expect, it } from "vitest";
import {
  groupGraphExecutions,
  isBusyGraphStatus,
  type NodeRunEntry,
} from "../../shared/protocol";
import { toSpecRunGraphOption } from "../../src/services/projectWorkspaceService";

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

  it("prefers a unique same-named queue over a mismatched daemon bind", () => {
    const option = toSpecRunGraphOption({
      id: "g1",
      name: "Feature to VSIX",
      status: "idle",
      queue: { id: "old", name: "canopy-ext FEAT-42" },
    }, { exclusiveQueues: [{ id: "fresh", name: "Feature to VSIX" }] });
    expect(option.queueId).toBe("fresh");
    expect(option.queueName).toBe("Feature to VSIX");
  });

  it("does not select a globally unique foreign queue named like the graph", () => {
    const option = toSpecRunGraphOption({
      id: "g1",
      name: "Feature to VSIX",
      status: "idle",
      queue: null,
    }, { exclusiveQueues: [] });
    expect(option.queueId).toBeUndefined();
    expect(option.queueName).toBeUndefined();
  });

  it("clears a shared daemon bind that another project already claims", () => {
    const option = toSpecRunGraphOption({
      id: "g1",
      name: "Feature to VSIX",
      status: "idle",
      queue: { id: "shared", name: "Feature to VSIX" },
    }, { exclusiveQueues: [], daemonBindClaimed: true });
    expect(option.queueId).toBeUndefined();
    expect(option.queueName).toBeUndefined();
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
