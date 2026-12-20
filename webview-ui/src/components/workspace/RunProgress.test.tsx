import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GraphTopology, ProjectOverviewGraph, StepSnapshot } from "@shared/protocol";
import { GraphTab } from "./GraphTab";
import { runProgress } from "./projectRun";
import {
  GraphApprovalPanel,
  RunProgressHeader,
  SelectedGraphViews,
  graphViewTabStop,
  historyExpandId,
  type GraphSelection,
  type GraphView,
} from "./RunProgress";
import type { ProjectOverviewSnapshot } from "@shared/protocol";

const graph: ProjectOverviewGraph = {
  id: "g", name: "Build", status: "running", blocked: false, currentNode: "b",
};

const topology: GraphTopology = {
  graphId: "g",
  projectHash: "hash",
  name: "Build",
  status: "running",
  nodeCount: 2,
  edgeCount: 1,
  runCount: 1,
  updatedAt: 1,
  nodes: [
    { id: "a", label: "Start", kind: "agent" },
    { id: "b", label: "Package", kind: "agent" },
  ],
  edges: [{ id: "ab", from: "a", to: "b", condition: "pass" }],
};

const data: StepSnapshot = {
  topology,
  activeExecutionId: "run",
  live: true,
  truncated: false,
  events: [],
  attempts: [
    { id: "a2", node_id: "b", node_name: "Package", status: "running", execution_id: "run", spec_id: "s" },
    { id: "a1", node_id: "a", node_name: "Start", status: "passed", execution_id: "run", spec_id: "s" },
    { id: "a2r", node_id: "b", node_name: "Package", status: "failed", execution_id: "run", spec_id: "s" },
  ],
};

const progress = runProgress(graph, data);

function overview(): ProjectOverviewSnapshot {
  return {
    projectHash: "hash",
    name: "canopy-ext",
    path: "/tmp/workspace",
    status: "active",
    daemonLabel: "ok",
    counts: { active: 1, queued: 0, done: 0, failed: 0, skipped: 0, total: 1 },
    specs: [],
    specsByScope: [],
    graphs: [{ queueId: "q", ...graph }],
    hiddenQueues: [],
    queues: [{ id: "q", name: "Build" }],
    activity: [],
    signals: [],
    updatedAt: 1,
  };
}

function details() {
  return (
    <section className="attempt-details" id="details-panel" aria-labelledby="attempt-title">
      <h4 id="attempt-title">Package · Attempt a2</h4>
      <p>Panel body</p>
    </section>
  );
}

function renderViews(
  view: GraphView,
  selection?: GraphSelection,
  extra?: Partial<Parameters<typeof SelectedGraphViews>[0]>,
) {
  const historySelectedId = historyExpandId(selection, progress.historyRows);
  const detailsOn = !selection ? undefined
    : view === "visualization" ? "visualization"
    : historySelectedId ? "runs" : undefined;
  return renderToStaticMarkup(
    <SelectedGraphViews
      view={view}
      onViewChange={() => {}}
      topology={topology}
      statuses={progress.statuses}
      currentNodeId={progress.currentNodeId}
      selectedNodeId={selection?.node}
      historyRows={progress.historyRows}
      activeSpecId={progress.activeSpecId}
      hasScope={progress.hasScope}
      historySelectedId={historySelectedId}
      details={selection ? details() : undefined}
      detailsId="details-panel"
      detailsOn={detailsOn}
      select={() => {}}
      selectHistory={() => {}}
      {...extra}
    />,
  );
}

describe("Selected graph inner tabs", () => {
  it("defaults Visualization with a visible DAG and a hidden Node runs panel", () => {
    const html = renderViews("visualization");
    expect(html).toContain('role="tablist" aria-label="Selected graph views"');
    expect(html).toMatch(/id="graph-view-visualization"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="graph-view-runs"[^>]*aria-selected="false"/);
    expect(html).toContain(">Visualization</button>");
    expect(html).toContain(">Node runs</button>");
    expect(html).toContain('id="graph-view-visualization-panel"');
    expect(html).toContain('id="graph-view-runs-panel"');
    expect(html).not.toMatch(/id="graph-view-visualization-panel"[^>]*hidden/);
    expect(html).toMatch(/id="graph-view-runs-panel"[^>]*hidden/);
    const visualization = html.split('id="graph-view-visualization-panel"')[1].split('id="graph-view-runs-panel"')[0];
    expect(visualization).toContain("dag-viewport");
    expect(visualization).not.toContain("run-node-history-list");
  });

  it("keeps DAG inspect details under the canvas even when the attempt is in history", () => {
    const html = renderViews("visualization", { node: "b", id: "a2", origin: "dag" });
    const visualization = html.split('id="graph-view-visualization-panel"')[1].split('id="graph-view-runs-panel"')[0];
    expect(visualization).toContain("dag-viewport");
    expect(visualization.match(/class="attempt-details"/g)).toHaveLength(1);
    expect(html.match(/class="attempt-details"/g)).toHaveLength(1);
    expect(html).not.toContain("is-expanded");
  });

  it("shows Node runs history, hides the DAG panel, and expands one details row", () => {
    const html = renderViews("runs", { node: "b", id: "a2", origin: "history" });
    expect(html).toMatch(/id="graph-view-runs"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="graph-view-visualization-panel"[^>]*hidden/);
    expect(html).not.toMatch(/id="graph-view-runs-panel"[^>]*hidden/);
    const runs = html.split('id="graph-view-runs-panel"')[1];
    expect(runs).toContain("run-node-history-list");
    expect(runs).not.toContain("dag-viewport");
    expect(html.match(/class="attempt-details"/g)).toHaveLength(1);
    expect(runs).toMatch(/aria-expanded="true"[\s\S]*?<\/button><section class="attempt-details"/);
    expect(html).toContain('aria-labelledby="graph-view-runs"');
    expect(html).not.toContain("<h4>Node runs</h4>");
  });

  it("maps a DAG selection onto the latest Node runs row and a history retry onto Visualization", () => {
    expect(historyExpandId({ node: "b", id: "a2", origin: "dag" }, progress.historyRows)).toBe("a2");
    expect(historyExpandId({ node: "b", id: "a2r", origin: "dag" }, progress.historyRows)).toBe("a2");
    expect(historyExpandId({ node: "b", id: "missing", origin: "dag" }, progress.historyRows)).toBeUndefined();
    expect(historyExpandId({ node: "b", id: "a2r", origin: "history" }, progress.historyRows)).toBe("a2r");
    expect(historyExpandId({ node: "b", origin: "dag" }, progress.historyRows)).toBeUndefined();

    const dagOnRuns = renderViews("runs", { node: "b", id: "a2r", origin: "dag" });
    expect(dagOnRuns).toContain("Collapse Package · running · attempt a2");
    expect(dagOnRuns).not.toContain("Collapse Package · failed · attempt a2r");
    expect(dagOnRuns.match(/class="attempt-details"/g)).toHaveLength(1);

    const historyOnViz = renderViews("visualization", { node: "b", id: "a2r", origin: "history" });
    const visualization = historyOnViz.split('id="graph-view-visualization-panel"')[1]
      .split('id="graph-view-runs-panel"')[0];
    expect(visualization).toContain("dag-viewport");
    expect(visualization).toContain('aria-pressed="true"');
    expect(visualization.match(/class="attempt-details"/g)).toHaveLength(1);
    expect(historyOnViz).not.toContain("is-expanded");
  });

  it("keeps inner-tab roving focus on the selected or focused view", () => {
    expect(graphViewTabStop()).toBe("visualization");
    expect(graphViewTabStop("runs")).toBe("runs");
    expect(graphViewTabStop("runs", "visualization")).toBe("visualization");
  });
});

describe("Graph loading and unavailable chrome", () => {
  it("keeps today's copy and omits inner tabs while progress is loading", () => {
    const html = renderToStaticMarkup(<GraphTab overview={overview()} />);
    expect(html).toContain("Loading run progress…");
    expect(html).not.toContain("Selected graph views");
    expect(html).not.toContain("graph-view-visualization");
    expect(html).not.toContain("Approval required");
  });

  it.each([
    ["offline", { status: "offline" as const }, "Offline"],
    ["unavailable", { graphsUnavailable: true }, "Graphs unavailable"],
  ] as const)("omits inner tabs when graphs are %s", (_name, patch, copy) => {
    const html = renderToStaticMarkup(<GraphTab overview={{ ...overview(), ...patch }} />);
    expect(html).toContain(copy);
    expect(html).not.toContain("Selected graph views");
  });

  it("omits inner tabs when the project has no graphs", () => {
    const html = renderToStaticMarkup(<GraphTab overview={{ ...overview(), graphs: [] }} />);
    expect(html).toMatch(/No graphs.*No project graphs/);
    expect(html).not.toContain("Selected graph views");
  });
});

it("keeps run-progress live names on daemon member labels", () => {
  const html = renderViews("visualization", undefined, {
    topology: {
      ...topology,
      nodes: [
        { id: "a", label: "Design [1]", kind: "agent" },
        { id: "b", label: "Design (quorum)", kind: "quorum" },
      ],
      groups: [{ id: "Design", name: "Design", kind: "cascade", joinNodeId: "b", memberNodeIds: ["a"] }],
    },
    currentNodeIds: ["a"],
    statuses: new Map([["a", "running"], ["b", "pending"]]),
  });
  expect(html).toContain("Design [1]");
  expect(html).toMatch(/aria-label="Design \[1\] · running · Select step"/);
  expect(html).not.toMatch(/aria-label="Design · running/);
});

it("documents Visualization and Node runs inspect paths", () => {
  const doc = readFileSync("doc/graph.md", "utf8").split("## Inspect a step")[1]?.split("## ")[0] ?? "";
  expect(doc).toMatch(/Visualization/);
  expect(doc).toMatch(/Node runs/);
  expect(doc).toMatch(/DAG/);
  expect(doc).toMatch(/attempt history/);
  expect(doc).not.toMatch(/Node runs stay below the canvas/);
  expect(doc).toMatch(/awaiting_approval/);
  expect(doc).toMatch(/pending node on the Dashboard Queue head card/);
  expect(doc).toMatch(/full-width panel under the Queue strip/);
  expect(doc).toMatch(/Approve/);
  expect(doc).toMatch(/Reject/);
  expect(doc).toMatch(/Queue Start and Stop stay disabled/);
  expect(doc).toMatch(/Canopy 3.2 this panel stays hidden/);
  const projects = readFileSync("doc/projects.md", "utf8");
  expect(projects).toMatch(/pending node on the Dashboard Queue head card/);
  expect(projects).toMatch(/full-width panel under the Queue strip/);
  expect(projects).toMatch(/Queue Start and Stop stay disabled/);
  expect(doc).toContain("Graph shows an execution ID only when the daemon provides one. Legacy runs without an ID stay grouped by spec.");
  expect(doc).not.toMatch(/labeled unknown/);
});

describe("FIX-41 Run progress header markup", () => {
  const spec = { id: "s", name: "Projects view lists the registry", status: "completed" };

  it("omits Execution unknown when an unscoped snapshot has attempts and no execution ID", () => {
    const unnamed: StepSnapshot = {
      ...data,
      activeExecutionId: undefined,
      attempts: [
        { id: "a2", node_id: "b", node_name: "Package", status: "passed", spec_id: "s" },
        { id: "a1", node_id: "a", node_name: "Start", status: "passed", spec_id: "s" },
      ],
    };
    const finished = { ...graph, status: "completed", currentNode: undefined };
    const unnamedProgress = runProgress(finished, unnamed);
    const html = renderToStaticMarkup(
      <RunProgressHeader progress={unnamedProgress} loaded spec={spec} busy={false} />,
    );
    expect(unnamedProgress.execution).toBeUndefined();
    expect(html).toContain("Latest run");
    expect(html).toContain("Projects view lists the registry");
    expect(html).not.toContain("Execution unknown");
    expect(html).not.toContain("execution unknown");
    expect(html).not.toContain("Execution ·");
  });

  it("keeps Execution · id when the daemon provides an execution ID", () => {
    const html = renderToStaticMarkup(
      <RunProgressHeader progress={progress} loaded spec={spec} busy />,
    );
    expect(html).toContain("Execution · run");
    expect(html).toContain("Processing");
    expect(html).not.toContain("Execution unknown");
  });

  it("pins an unavailable empty execution as Pinned without an unknown suffix", () => {
    const html = renderToStaticMarkup(
      <RunProgressHeader
        unavailable="Graph unavailable · other"
        focus={{ projectHash: "hash", graphId: "other", executionId: "", attemptIds: ["a"] }}
      />,
    );
    expect(html).toContain("· other · Pinned");
    expect(html).not.toContain("Execution unknown");
    expect(html).not.toContain("Pinned ·");
  });
});

describe("FIX-38 GraphApprovalPanel markup", () => {
  const pending = { nodeName: "Ship gate", prompt: "Ship it" };

  it("shows Approval required, Approve, Reject, Comment, and the pending prompt", () => {
    const html = renderToStaticMarkup(<GraphApprovalPanel pending={pending} />);
    expect(html).toContain("Approval required");
    expect(html).toContain("Approve");
    expect(html).toContain("Reject");
    expect(html).toContain("Ship it");
    expect(html).toContain("Comment");
    expect(html).toContain("Ship gate");
    expect(html).toContain('class="markdown"');
    expect(html).toContain('aria-busy="false"');
  });

  it("omits Markdown when the pending prompt is missing and still shows the actions", () => {
    const html = renderToStaticMarkup(<GraphApprovalPanel pending={{ nodeName: "Ship gate" }} />);
    expect(html).toContain("Approval required");
    expect(html).toContain("Approve");
    expect(html).toContain("Reject");
    expect(html).not.toContain('class="markdown"');
  });

  it("disables Approve and Reject while a request is in flight", () => {
    const html = renderToStaticMarkup(<GraphApprovalPanel pending={pending} busy comment="keep" />);
    expect(html).toContain('aria-busy="true"');
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toMatch(/<textarea[^>]*disabled=""/);
  });
});
