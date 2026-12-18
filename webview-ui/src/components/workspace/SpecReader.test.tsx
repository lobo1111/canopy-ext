import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProjectOverviewSnapshot, SpecDetail } from "@shared/protocol";
import {
  buildSpecActionRequest,
  resolveSpecActionState,
} from "@shared/protocol";
import { SpecReader } from "./SpecReader";

const overview: ProjectOverviewSnapshot = {
  projectHash: "hash",
  name: "canopy-ext",
  path: "/tmp/workspace",
  status: "idle",
  daemonLabel: "ok",
  counts: { active: 0, queued: 0, done: 0, failed: 0, skipped: 0, total: 1 },
  specs: [
    {
      id: "s4",
      code: "FEAT-4",
      name: "Output",
      status: "pending",
    },
  ],
  specsByScope: [],
  graphs: [
    {
      id: "g1",
      name: "Feature to VSIX",
      status: "completed",
      queueId: "q1",
      queueName: "feat7",
      blocked: false,
    },
    {
      id: "g2",
      name: "Busy graph",
      status: "running",
      queueId: "q2",
      queueName: "busy",
      blocked: false,
    },
  ],
  hiddenQueues: [],
  queues: [],
  activity: [],
  signals: [],
  updatedAt: 1,
};

const detail: SpecDetail = {
  id: "s4",
  code: "FEAT-4",
  name: "Output",
  status: "pending",
  description: "desc",
  sections: [],
  notes: [],
  projectGraphs: [
    {
      id: "g1",
      name: "Feature to VSIX",
      status: "completed",
      queueId: "q1",
      queueName: "feat7",
      blocked: false,
      busy: false,
    },
    {
      id: "g2",
      name: "Busy graph",
      status: "running",
      queueId: "q2",
      queueName: "busy",
      blocked: false,
      busy: true,
      runDisabledReason: "Graph busy — use Add to queue",
    },
  ],
  linkedExecutions: [
    {
      id: "e1",
      graphId: "g1",
      graphName: "Feature to VSIX",
      specCode: "FEAT-4",
      status: "pass",
      startedAt: "2026-12-15T12:00:00Z",
      attemptCount: 2,
      attemptIds: ["a1", "a2"],
    },
  ],
};

describe("SpecReader run controls", () => {
  it("renders graph select, run/queue actions, and linked executions", () => {
    const html = renderToStaticMarkup(
      <SpecReader
        specId={detail.id}
        overview={overview}
        detail={detail}
      />,
    );
    expect(html).toContain("Run on graph");
    expect(html).toContain("Feature to VSIX");
    expect(html).toContain("Run now");
    expect(html).toContain("Add to queue");
    expect(html).toContain("Linked executions");
    expect(html).toContain("e1".slice(0, 8) === "e1" ? "e1" : "e1");
    expect(html).toContain("Feature to VSIX · Queue");
    expect(html).toContain("Busy graph · Queue · busy");
    expect(html).not.toContain(" · queue feat7");
    expect(html).not.toContain(" · queue busy");
    expect(html).not.toContain("feat7");
  });

  it("exposes busy-graph disable reason for Run now", () => {
    const busy = detail.projectGraphs![1];
    const state = resolveSpecActionState(busy);
    expect(state.runDisabled).toBe(true);
    expect(state.queueDisabled).toBe(false);
    expect(state.hint).toMatch(/busy/i);
  });

  it("T5: shows no-graphs eligibility when projectGraphs is empty", () => {
    const emptyDetail: SpecDetail = { ...detail, projectGraphs: [] };
    const html = renderToStaticMarkup(
      <SpecReader
        specId={detail.id}
        overview={overview}
        detail={emptyDetail}
      />,
    );
    expect(html).toContain("No graphs available");
    expect(html).toContain("No graphs in this project");
    expect(html).toMatch(/disabled[^>]*>Run now/);
    expect(html).toMatch(/disabled[^>]*>Add to queue/);
  });

  it("T13: postMessage payload tracks selected graph exactly", () => {
    const graphs = detail.projectGraphs!;
    expect(buildSpecActionRequest("run", "hash", "s4", graphs[0])).toEqual({
      type: "runSpecNow",
      projectHash: "hash",
      specId: "s4",
      graphId: "g1",
      queueId: "q1",
    });
    expect(buildSpecActionRequest("queue", "hash", "s4", graphs[1])).toEqual({
      type: "queueSpec",
      projectHash: "hash",
      specId: "s4",
      graphId: "g2",
      queueId: "q2",
    });
    // Busy graph: Run refused, Queue still allowed with exact B ids.
    expect(buildSpecActionRequest("run", "hash", "s4", graphs[1])).toBeUndefined();
    expect(buildSpecActionRequest("queue", "hash", "s4", graphs[1])).toEqual({
      type: "queueSpec",
      projectHash: "hash",
      specId: "s4",
      graphId: "g2",
      queueId: "q2",
    });
  });
});

it("renders sections, commit and notes instead of the fallback, preserving unknown execution identity", () => {
  const html = renderToStaticMarkup(<SpecReader overview={overview} specId={detail.id} detail={{
    ...detail, commitMessage: "commit text", description: "unused fallback",
    sections: [{ id: "s", title: "Objective", body: "~~old~~" }],
    notes: [{ id: "n", author: "A", kind: "note", when: "now", summary: "", body: "**note body**" }],
    linkedExecutions: [{ ...detail.linkedExecutions![0], id: undefined }],
  }} />);
  for (const text of ["commit text", "Objective", "<del>old</del>", "Notes (1)", "<strong>note body</strong>", "execution unknown"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toContain("unused fallback");
});
