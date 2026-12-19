import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProjectOverviewSnapshot, SpecDetail } from "@shared/protocol";
import {
  buildSpecActionRequest,
  PROJECT_HIDDEN_QUEUE_REASON,
  resolveSpecActionState,
} from "@shared/protocol";
import * as api from "../../vscodeApi";
import { SpecReader } from "./SpecReader";
import { SpecActions } from "./specActions";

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
  queues: [
    { id: "q1", name: "feat7" },
    { id: "q2", name: "busy" },
  ],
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

  it("disables Run and Queue with hide reason when graph queue is project-hidden", () => {
    const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
    const hiddenOverview = {
      ...overview,
      queues: [],
      hiddenQueues: [{ id: "q1", name: "feat7" }, { id: "q2", name: "busy" }],
    };
    const html = renderToStaticMarkup(
      <SpecReader
        specId={detail.id}
        overview={hiddenOverview}
        detail={detail}
        actions={new SpecActions("hash", () => {})}
      />,
    );
    expect(html).toContain(PROJECT_HIDDEN_QUEUE_REASON);
    expect(html).toMatch(/disabled[^>]*>Run now/);
    expect(html).toMatch(/disabled[^>]*>Add to queue/);
    expect(html).not.toContain('title="Queue hidden from this project"');
    expect(html).toMatch(/aria-describedby="[^"]+"[^>]*>Run now/);
    expect(post).not.toHaveBeenCalled();
  });

  it("with dashboardAdd keeps Queue on visible destination while Run stays hide-gated", () => {
    const hiddenOverview = {
      ...overview,
      queues: [{ id: "visible", name: "Visible" }],
      hiddenQueues: [{ id: "q1", name: "feat7" }],
    };
    const html = renderToStaticMarkup(
      <SpecReader
        specId={detail.id}
        overview={hiddenOverview}
        detail={detail}
        dashboardAdd={{
          pending: false,
          disabled: false,
          destination: "Visible",
          hint: "Add to Visible",
          add() {},
        }}
      />,
    );
    expect(html).toContain(PROJECT_HIDDEN_QUEUE_REASON);
    expect(html).toMatch(/disabled[^>]*>Run now/);
    expect(html).not.toContain('title="Queue hidden from this project"');
    expect(html).toMatch(/>Add to queue · Visible</);
    expect(html).not.toMatch(/disabled[^>]*>Add to queue · Visible</);
  });
});

it("does not post notifyUser when SpecReader action fails or succeeds (host already toasts)", () => {
  const post = vi.spyOn(api, "postMessage").mockImplementation(() => {});
  const actions = new SpecActions("hash", () => {});
  const onResult = vi.fn();
  actions.submit("s4", "run", detail.projectGraphs![0], onResult);
  actions.receive({
    type: "specActionResult",
    projectHash: "hash",
    specId: "s4",
    action: "run",
    ok: false,
    message: "busy",
    graphId: "g1",
    queueId: "q1",
  });
  expect(onResult).toHaveBeenCalledWith(
    expect.objectContaining({ ok: false, message: "busy" }),
  );
  actions.submit("s4", "queue", detail.projectGraphs![0], onResult);
  actions.receive({
    type: "specActionResult",
    projectHash: "hash",
    specId: "s4",
    action: "queue",
    ok: true,
    message: "Queued on feat7",
    graphId: "g1",
    queueId: "q1",
  });
  expect(onResult).toHaveBeenCalledWith(
    expect.objectContaining({ ok: true, message: "Queued on feat7" }),
  );
  expect(post.mock.calls.every(([msg]) => msg.type !== "notifyUser")).toBe(true);
});

it("keeps Retry affordance without duplicate outcome alert/status chrome", () => {
  const src = readFileSync(new URL("./SpecReader.tsx", import.meta.url), "utf8");
  expect(src).toMatch(/>\s*Retry\s*</);
  expect(src).not.toMatch(/role="alert">\{status\.text\}/);
  expect(src).not.toMatch(/status\.kind === "ok"/);
  expect(src).not.toMatch(/statusRef/);
});

it("renders sections, commit and notes instead of the fallback, omitting a missing linked execution id", () => {
  const html = renderToStaticMarkup(<SpecReader overview={overview} specId={detail.id} detail={{
    ...detail, commitMessage: "commit text", description: "unused fallback",
    sections: [{ id: "s", title: "Objective", body: "~~old~~" }],
    notes: [{ id: "n", author: "A", kind: "note", when: "now", summary: "", body: "**note body**" }],
    linkedExecutions: [{ ...detail.linkedExecutions![0], id: undefined }],
  }} />);
  for (const text of ["commit text", "Objective", "<del>old</del>", "Notes (1)", "<strong>note body</strong>", "FEAT-4", "Feature to VSIX"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toContain("unused fallback");
  expect(html).not.toContain("execution unknown");
  expect(html).not.toContain("Execution unknown");
});

it("keeps the unlabeled legacy empty-state sentence when no linked executions exist", () => {
  const html = renderToStaticMarkup(<SpecReader overview={overview} specId={detail.id} detail={{
    ...detail, linkedExecutions: [],
  }} />);
  expect(html).toContain("No linked executions. Legacy attempts without an execution id stay unlabeled until the daemon provides one.");
  expect(html).not.toContain("execution unknown");
});
