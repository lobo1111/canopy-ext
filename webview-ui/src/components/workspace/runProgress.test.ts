import { expect, it } from "vitest";
import type { StepSnapshot } from "@shared/protocol";
import { runProgress } from "./projectRun";

const graph = { id: "g", name: "Build", status: "running", blocked: false };
const data: StepSnapshot = {
  topology: { graphId: "g", projectHash: "p", name: "Build", status: "running", nodeCount: 1,
    edgeCount: 0, runCount: 2, updatedAt: 1, nodes: [{ id: "n", label: "Test", kind: "agent", lastStatus: "failed" }], edges: [] },
  activeExecutionId: "active", live: false, truncated: false, events: [],
  attempts: [
    { id: "4", node_id: "n", status: "failed" },
    { id: "3", node_id: "n", status: "passed", execution_id: "latest" },
    { id: "2", node_id: "n", status: "failed", execution_id: "latest" },
    { id: "1", node_id: "n", status: "running", execution_id: "active" },
  ],
};

it.each(["running", "pausing", "blocked"])("scopes %s to active and never guesses a missing ID", status => {
  const processor = { ...graph, status };
  const progress = runProgress(processor, data);
  expect(progress.summary).toBe(`Build · ${status} · Test · Active`);
  expect(progress.statuses.get("n")).toBe("running");
  // Busy without activeExecutionId and without activeSpecId → honest pending, no invented id.
  const legacyBusy = runProgress(processor, { ...data, activeExecutionId: undefined });
  expect(legacyBusy.statuses.get("n")).toBe("pending");
  expect([...legacyBusy.statuses.values()].every(s => s !== "unknown")).toBe(true);
  expect(legacyBusy.hasScope).toBe(false);
});

it("resolves current label and gives blocked precedence", () => {
  const progress = runProgress({ ...graph, currentNode: "Test", blocked: true }, data);
  expect(progress.currentNodeId).toBe("n");
  expect(progress.summary).toBe("Build · blocked · Test · Active");
});

it("uses newest identified retry when finished and isolates legacy-only history", () => {
  const finished = { ...graph, status: "completed" };
  const progress = runProgress(finished, data);
  expect(progress.statuses.get("n")).toBe("passed");
  expect(progress.summary).toContain("Completed");
  // Idle + no execution_id on sole attempt and no activeSpecId → honest empty.
  const legacy = runProgress(finished, { ...data, attempts: data.attempts.slice(0, 1) });
  expect(legacy.statuses.size).toBe(0);
  expect(legacy.historyRows).toEqual([]);
  expect(runProgress(finished, { ...data, attempts: [] }).statuses.size).toBe(0);
});

it("extends incomplete history only while the target run can continue", () => {
  const page = { ...data, hasOlder: true, attempts: [{ ...data.attempts[3], node_id: "other" }] };
  expect(runProgress(graph, page).needsOlder).toBe(true);
  expect(runProgress(graph, { ...page, attempts: [...page.attempts, data.attempts[1]] }).needsOlder).toBe(false);
  // Busy + no execution id + no spec: do not page forever for unscoped legacy.
  expect(runProgress(graph, { ...page, activeExecutionId: undefined }).needsOlder).toBe(false);
});

it("fills scoped attempts when busy and activeExecutionId is missing but activeSpecId is set", () => {
  const topology = {
    ...data.topology,
    nodes: [
      { id: "start", label: "Start", kind: "agent" as const },
      { id: "impl", label: "Implement [1]", kind: "agent" as const },
      { id: "pkg", label: "Package", kind: "agent" as const },
    ],
  };
  const progress = runProgress(
    { ...graph, name: "Feature to VSIX", currentNode: "impl" },
    {
      ...data,
      topology,
      activeExecutionId: undefined,
      activeSpecId: "spec-b",
      attempts: [
        { id: "2", node_id: "impl", node_name: "Implement [1]", status: "running", spec_id: "spec-b" },
        { id: "1", node_id: "start", node_name: "Start", status: "passed", spec_id: "spec-b" },
      ],
    },
  );
  expect(progress.summary).toBe("Feature to VSIX · running · Implement [1] · Active");
  expect(progress.currentNodeId).toBe("impl");
  expect(progress.currentNodeIds).toEqual(["impl"]);
  expect(progress.statuses.get("start")).toBe("passed");
  expect(progress.statuses.get("impl")).toBe("running");
  expect(progress.statuses.get("pkg")).toBe("pending");
  expect([...progress.statuses.values()]).not.toContain("unknown");
  expect(progress.hasScope).toBe(true);
});

it("falls back to spec-scoped legacy when activeExecutionId is set but attempts omit it", () => {
  const progress = runProgress(graph, {
    ...data,
    activeExecutionId: "active",
    activeSpecId: "spec-b",
    attempts: [
      { id: "2", node_id: "n", status: "running", spec_id: "spec-b" },
      { id: "1", node_id: "n", status: "passed", spec_id: "spec-a" },
    ],
  });
  expect(progress.statuses.get("n")).toBe("running");
  expect(progress.summary).toContain("Active");
});

it("excludes foreign execution_id when active scope matches", () => {
  const progress = runProgress(graph, data);
  expect(progress.statuses.get("n")).toBe("running");
  expect(progress.statuses.size).toBe(1);
});

it("marks quorum join pending when only members have attempts", () => {
  const topology = {
    ...data.topology,
    nodes: [
      { id: "a", label: "Design [1]", kind: "agent" as const },
      { id: "b", label: "Design [2]", kind: "agent" as const },
      { id: "join", label: "Design (quorum)", kind: "quorum" as const },
    ],
  };
  const progress = runProgress(
    { ...graph, currentNode: "b" },
    {
      ...data,
      topology,
      activeExecutionId: undefined,
      activeSpecId: "spec-b",
      attempts: [
        { id: "2", node_id: "b", status: "running", spec_id: "spec-b" },
        { id: "1", node_id: "a", status: "passed", spec_id: "spec-b" },
      ],
    },
  );
  expect(progress.statuses.get("a")).toBe("passed");
  expect(progress.statuses.get("b")).toBe("running");
  expect(progress.statuses.get("join")).toBe("pending");
  expect(progress.currentNodeId).toBe("b");
});

it("Ops execution link scopes labels via executionId override", () => {
  const topology = {
    ...data.topology,
    nodes: [
      { id: "n", label: "Test", kind: "agent" as const },
      { id: "later", label: "Package", kind: "agent" as const },
    ],
  };
  const snapshot = { ...data, topology };
  const active = runProgress(graph, snapshot, { executionId: "active" });
  expect(active.statuses.get("n")).toBe("running");
  expect(active.statuses.get("later")).toBe("pending");

  const saved = runProgress(graph, snapshot, { executionId: "latest" });
  expect(saved.statuses.get("n")).toBe("passed");
  expect(saved.statuses.get("later")).toBe("pending");

  const legacy = runProgress(graph, {
    ...snapshot,
    activeSpecId: "spec-x",
    attempts: [
      { id: "4", node_id: "n", status: "failed", spec_id: "spec-x" },
      ...snapshot.attempts.slice(1),
    ],
  }, { executionId: "" });
  expect(legacy.statuses.get("n")).toBe("failed");
  expect(legacy.statuses.get("later")).toBe("pending");
});

it("resolves currentNode UUID and unique label", () => {
  expect(runProgress({ ...graph, currentNode: "n" }, data).currentNodeId).toBe("n");
  expect(runProgress({ ...graph, currentNode: "Test" }, data).currentNodeId).toBe("n");
});

it("scopes busy DAG to activeSpecId B and drops A leftovers", () => {
  const topology = {
    ...data.topology,
    nodes: [
      { id: "design", label: "Design [1]", kind: "agent" as const },
      { id: "ux", label: "UX UI [2]", kind: "agent" as const },
      { id: "impl", label: "Implement [1]", kind: "agent" as const },
    ],
  };
  const snapshot: StepSnapshot = {
    ...data,
    topology,
    activeExecutionId: undefined,
    activeSpecId: "spec-b",
    attempts: [
      { id: "b2", node_id: "impl", node_name: "Implement [1]", status: "running", spec_id: "spec-b", started_at: "2026-12-16T14:00:00Z" },
      { id: "a2", node_id: "ux", node_name: "UX UI [2]", status: "pass", spec_id: "spec-a", started_at: "2026-12-16T13:00:00Z" },
      { id: "a1", node_id: "design", node_name: "Design [1]", status: "fail", spec_id: "spec-a", started_at: "2026-12-16T12:00:00Z" },
    ],
  };
  const progress = runProgress(graph, snapshot);
  expect(progress.statuses.get("impl")).toBe("running");
  expect(progress.statuses.get("design")).toBe("pending");
  expect(progress.statuses.get("ux")).toBe("pending");
  expect(progress.statuses.get("design")).not.toBe("fail");
  expect(progress.statuses.get("ux")).not.toBe("pass");
  expect(progress.historyRows.map(r => r.id)).toEqual(["b2"]);
  expect(progress.historyRows[0].node_name).toBe("Implement [1]");
});

it("rebuilds when activeSpecId changes A→B while busy", () => {
  const topology = {
    ...data.topology,
    nodes: [
      { id: "n", label: "Test", kind: "agent" as const },
      { id: "later", label: "Package", kind: "agent" as const },
    ],
  };
  const withA: StepSnapshot = {
    ...data,
    topology,
    activeExecutionId: undefined,
    activeSpecId: "A",
    attempts: [
      { id: "a1", node_id: "n", node_name: "Test", status: "fail", spec_id: "A" },
    ],
  };
  const withB: StepSnapshot = {
    ...withA,
    activeSpecId: "B",
    attempts: [
      { id: "b1", node_id: "n", node_name: "Test", status: "running", spec_id: "B" },
      ...withA.attempts,
    ],
  };
  expect(runProgress(graph, withA).statuses.get("n")).toBe("fail");
  const next = runProgress(graph, withB);
  expect(next.statuses.get("n")).toBe("running");
  expect(next.statuses.get("later")).toBe("pending");
  expect(next.historyRows.map(r => r.id)).toEqual(["b1"]);
});

it("idle last finished spec C scopes statuses and history", () => {
  const finished = { ...graph, status: "completed" };
  const snapshot: StepSnapshot = {
    ...data,
    activeExecutionId: undefined,
    activeSpecId: "C",
    attempts: [
      { id: "c2", node_id: "n", node_name: "Test", status: "pass", spec_id: "C", started_at: "2026-12-16T15:00:00Z" },
      { id: "c1", node_id: "n", node_name: "Test", status: "fail", spec_id: "C", started_at: "2026-12-16T14:00:00Z" },
      { id: "b1", node_id: "n", node_name: "Test", status: "pass", spec_id: "B", started_at: "2026-12-16T13:00:00Z" },
    ],
  };
  const progress = runProgress(finished, snapshot);
  expect(progress.statuses.get("n")).toBe("pass");
  expect(progress.historyRows.map(r => r.id)).toEqual(["c2", "c1"]);
  expect(progress.historyRows.every(r => !r.id.startsWith("b"))).toBe(true);
});

it("history rows are newest-first with ensemble labels; foreign spec excluded", () => {
  const snapshot: StepSnapshot = {
    ...data,
    activeExecutionId: undefined,
    activeSpecId: "B",
    attempts: [
      { id: "3", node_id: "ux2", node_name: "UX UI [2]", status: "running", spec_id: "B", started_at: "2026-12-16T16:00:00Z" },
      { id: "2", node_id: "ux1", node_name: "UX UI [1]", status: "fail", spec_id: "B", started_at: "2026-12-16T15:00:00Z" },
      { id: "1", node_id: "d", node_name: "Design [2]", status: "pass", spec_id: "A", started_at: "2026-12-16T14:00:00Z" },
    ],
  };
  const rows = runProgress(graph, snapshot).historyRows;
  expect(rows.map(r => r.node_name)).toEqual(["UX UI [2]", "UX UI [1]"]);
  expect(rows.map(r => r.status)).toEqual(["running", "fail"]);
});

it("execution scope still wins over activeSpecId (FIX-12 regression)", () => {
  const snapshot: StepSnapshot = {
    ...data,
    activeSpecId: "spec-b",
    attempts: [
      { id: "x", node_id: "n", status: "failed", spec_id: "spec-b" },
      { id: "1", node_id: "n", status: "running", execution_id: "active", spec_id: "spec-b" },
    ],
  };
  const progress = runProgress(graph, snapshot);
  expect(progress.statuses.get("n")).toBe("running");
  expect(progress.historyRows.map(r => r.id)).toEqual(["1"]);
});

it("missing activeSpecId and execution_id yields honest empty/pending", () => {
  const busyProgress = runProgress(graph, {
    ...data,
    activeExecutionId: undefined,
    activeSpecId: undefined,
    attempts: [
      { id: "1", node_id: "n", status: "failed" },
      { id: "0", node_id: "n", status: "passed" },
    ],
  });
  expect(busyProgress.statuses.get("n")).toBe("pending");
  expect(busyProgress.historyRows).toEqual([]);
  expect(busyProgress.hasScope).toBe(false);

  const idle = runProgress({ ...graph, status: "completed" }, {
    ...data,
    activeExecutionId: undefined,
    activeSpecId: undefined,
    attempts: [{ id: "1", node_id: "n", status: "failed" }],
  });
  expect(idle.statuses.size).toBe(0);
  expect(idle.historyRows).toEqual([]);
});

it("needsOlder stops once older pages leave the target spec_id", () => {
  const topology = {
    ...data.topology,
    nodes: [
      { id: "n", label: "Test", kind: "agent" as const },
      { id: "later", label: "Package", kind: "agent" as const },
    ],
  };
  const covered = runProgress(graph, {
    ...data,
    topology,
    activeExecutionId: undefined,
    activeSpecId: "B",
    hasOlder: true,
    attempts: [
      { id: "b1", node_id: "n", status: "running", spec_id: "B" },
      { id: "b0", node_id: "later", status: "passed", spec_id: "B" },
      { id: "a1", node_id: "n", status: "fail", spec_id: "A" },
    ],
  });
  expect(covered.needsOlder).toBe(false);

  const stillOnSpec = runProgress(graph, {
    ...data,
    topology,
    activeExecutionId: undefined,
    activeSpecId: "B",
    hasOlder: true,
    attempts: [
      { id: "b1", node_id: "n", status: "running", spec_id: "B" },
      { id: "b0", node_id: "n", status: "fail", spec_id: "B" },
    ],
  });
  expect(stillOnSpec.needsOlder).toBe(true);

  const leftSpec = runProgress(graph, {
    ...data,
    topology,
    activeExecutionId: undefined,
    activeSpecId: "B",
    hasOlder: true,
    attempts: [
      { id: "b1", node_id: "n", status: "running", spec_id: "B" },
      { id: "a1", node_id: "later", status: "pass", spec_id: "A" },
    ],
  });
  expect(leftSpec.needsOlder).toBe(false);
});

it("pages past other executions for a pin without borrowing live state", () => {
  const pin = { executionId: "latest", attemptIds: ["3", "2"] };
  const page = { ...data, attempts: data.attempts.slice(-1), hasOlder: true };
  const missing = runProgress({ ...graph, currentNode: "n" }, page, pin);
  expect(missing.needsOlder).toBe(true);
  expect(missing.currentNodeId).toBeUndefined();
  expect(missing.historyRows).toEqual([]);
  expect(missing.statuses.get("n")).toBe("pending");
  expect(missing.summary).toBe("Build · Pinned · latest");
  const found = runProgress(graph, { ...data, hasOlder: true }, pin);
  expect(found.needsOlder).toBe(false);
  const partial = runProgress(graph, { ...data, attempts: data.attempts.slice(0, 2) }, pin);
  expect(partial.missingLinked).toBe(true);
  expect(partial.needsOlder).toBe(false);
  expect(found.scoped.map(a => a.id)).toEqual(["3", "2"]);
  expect(found.statuses.get("n")).toBe("passed");
});

it("limits unknown links to unidentified linked attempts, even on an active graph", () => {
  const snapshot = { ...data, attempts: [...data.attempts, { ...data.attempts[0], id: "foreign" }] };
  const unknown = runProgress(graph, snapshot, { executionId: "", attemptIds: ["4", "1"] });
  expect(unknown.summary).toBe("Build · Pinned");
  expect(unknown.execution).toBeUndefined();
  expect(unknown.historyRows.map(row => row.id)).toEqual(["4"]);
  expect(runProgress(graph, snapshot, { executionId: "", attemptIds: [] }).scoped).toEqual([]);
});

it("completed unscoped run with attempts and no execution ID omits unknown wording", () => {
  const finished = { ...graph, name: "Feature to VSIX", status: "completed" };
  const progress = runProgress(finished, {
    ...data,
    activeExecutionId: undefined,
    activeSpecId: "spec-b",
    attempts: [
      { id: "2", node_id: "n", node_name: "Test", status: "passed", spec_id: "spec-b" },
      { id: "1", node_id: "n", node_name: "Test", status: "failed", spec_id: "spec-b" },
    ],
  });
  expect(progress.execution).toBeUndefined();
  expect(progress.historyRows.map(row => row.id)).toEqual(["2", "1"]);
  expect(progress.summary).toContain("Completed");
  expect(progress.summary).not.toMatch(/execution unknown/i);
  expect(progress.summary).not.toContain("Execution unknown");
  expect(progress.summary).not.toContain("Latest known");
});

it("selects newer legacy work ahead of an older execution without mixing their attempts", () => {
  const snapshot = { ...data, activeSpecId: "unrelated", attempts: [
    { ...data.attempts[0], spec_id: "new" },
    { ...data.attempts[1], spec_id: "new" },
    { ...data.attempts[2], spec_id: "old" },
  ] };
  const latest = runProgress({ ...graph, status: "idle" }, snapshot);
  expect(latest.execution).toBeUndefined();
  expect(latest.activeSpecId).toBe("new");
  expect(latest.historyRows.map(row => row.id)).toEqual(["4"]);
});

it("uses the spec from scoped attempts across active, idle and pinned runs", () => {
  const snapshot = { ...data, activeSpecId: "unrelated", attempts: [
    { ...data.attempts[1], spec_id: "finished" },
    { ...data.attempts[3], spec_id: "processing" },
  ] };
  expect(runProgress(graph, snapshot).activeSpecId).toBe("processing");
  expect(runProgress({ ...graph, status: "idle" }, snapshot).activeSpecId).toBe("finished");
  expect(runProgress(graph, snapshot, { executionId: "latest" }).activeSpecId).toBe("finished");
  expect(runProgress(graph, snapshot, { executionId: "", attemptIds: ["missing"] }).activeSpecId).toBeUndefined();
  expect(runProgress({ ...graph, status: "idle" }, { ...snapshot, attempts: [] }).hasScope).toBe(false);
});

it("collects concurrent live branches and a waiting join in topology order", () => {
  const topology = {
    ...data.topology,
    nodeCount: 4,
    nodes: [
      { id: "router", label: "Router", kind: "router" as const },
      { id: "design", label: "Design", kind: "agent" as const },
      { id: "impl", label: "Implement", kind: "agent" as const },
      { id: "join", label: "Join", kind: "join" as const },
    ],
  };
  const progress = runProgress(
    { ...graph, currentNode: "join" },
    {
      ...data,
      topology,
      activeExecutionId: undefined,
      activeSpecId: "spec-b",
      attempts: [
        { id: "4", node_id: "join", node_name: "Join", status: "waiting", spec_id: "spec-b" },
        { id: "3", node_id: "impl", node_name: "Implement", status: "running", spec_id: "spec-b" },
        { id: "2", node_id: "design", node_name: "Design", status: "running", spec_id: "spec-b" },
        { id: "1", node_id: "router", node_name: "Router", status: "passed", spec_id: "spec-b",
          output: { routes: ["design", "implement"] } },
      ],
    },
  );
  expect(progress.currentNodeIds).toEqual(["design", "impl", "join"]);
  expect(progress.currentNodeId).toBe("join");
  expect(progress.summary).toBe("Build · running · Design · Implement · Join · Active");
  expect(progress.takenRoutes.router).toEqual(["design", "implement"]);
});

it("keeps a 3.2 one-node live set and today's single-label summary", () => {
  const progress = runProgress({ ...graph, currentNode: "n" }, data);
  expect(progress.currentNodeIds).toEqual(["n"]);
  expect(progress.currentNodeId).toBe("n");
  expect(progress.summary).toBe("Build · running · Test · Active");
});

it("keeps a previous execution of the same spec out of a starting run", () => {
  const snapshot = { ...data, activeExecutionId: undefined, activeSpecId: "repeat",
    attempts: [{ ...data.attempts[1], spec_id: "repeat" }] };
  const progress = runProgress(graph, snapshot);
  expect(progress.execution).toBeUndefined();
  expect(progress.historyRows).toEqual([]);
  expect(progress.statuses.get("n")).toBe("pending");
});
