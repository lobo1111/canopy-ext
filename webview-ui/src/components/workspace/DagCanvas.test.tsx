import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GraphTopology } from "@shared/protocol";
import { DagCanvas } from "./DagCanvas";
import { dagLayoutMemoKey } from "./dagLayout";

const topology: GraphTopology = {
  graphId: "g",
  projectHash: "p",
  name: "Build",
  status: "running",
  nodeCount: 2,
  edgeCount: 0,
  runCount: 1,
  updatedAt: 1,
  nodes: [
    { id: "a", label: "Start", kind: "agent", lastStatus: "failed" },
    { id: "b", label: "Package", kind: "agent" },
  ],
  edges: [],
};

it("keeps dagLayoutMemoKey stable for status-only topology changes", () => {
  // DagCanvas keys computeDAGLayout useMemo on this topology node/edge identity.
  const base = dagLayoutMemoKey(topology);
  const statusOnly: GraphTopology = {
    ...topology,
    updatedAt: 99,
    status: "completed",
    nodes: topology.nodes.map(node => ({ ...node, lastStatus: "passed" })),
  };
  expect(dagLayoutMemoKey(statusOnly)).toBe(base);
  expect(dagLayoutMemoKey({
    nodes: [...topology.nodes].reverse(),
    edges: [...topology.edges].reverse(),
  })).toBe(base);
  expect(dagLayoutMemoKey({
    nodes: [{ id: "z", label: "Start" }, topology.nodes[1]],
    edges: topology.edges,
  })).not.toBe(base);
  expect(dagLayoutMemoKey({
    nodes: [{ id: "a", label: "Begin" }, topology.nodes[1]],
    edges: topology.edges,
  })).not.toBe(base);
  expect(dagLayoutMemoKey({
    nodes: topology.nodes,
    edges: [{ id: "ab", from: "a", to: "b" }],
  })).not.toBe(base);
  expect(dagLayoutMemoKey({
    nodes: topology.nodes,
    edges: [{ id: "ab", from: "a", to: "b", isBackEdge: true }],
  })).not.toBe(dagLayoutMemoKey({
    nodes: topology.nodes,
    edges: [{ id: "ab", from: "a", to: "b" }],
  }));
  expect(dagLayoutMemoKey({
    nodes: topology.nodes,
    edges: [{ id: "ab", from: "a", to: "b", route: "design" }],
  })).not.toBe(dagLayoutMemoKey({
    nodes: topology.nodes,
    edges: [{ id: "ab", from: "a", to: "b" }],
  }));
});

it("renders a later linear node with a greater y than the first", () => {
  const html = renderToStaticMarkup(
    <DagCanvas
      topology={{
        ...topology,
        edgeCount: 1,
        edges: [{ id: "ab", from: "a", to: "b", condition: "pass" }],
      }}
      select={() => {}}
    />,
  );
  const rects = [...html.matchAll(/<rect x="([^"]+)" y="([^"]+)"[^>]*class="dag-node-rect/g)];
  expect(rects).toHaveLength(2);
  expect(Number(rects[1][2])).toBeGreaterThan(Number(rects[0][2]));
});

it("uses pending not unknown when a run-scoped statuses Map is supplied", () => {
  const statuses = new Map([["a", "running"]]);
  const html = renderToStaticMarkup(
    <DagCanvas topology={topology} statuses={statuses} currentNodeId="a" select={() => {}} />,
  );
  expect(html).toContain("running");
  expect(html).toContain("pending");
  expect(html).not.toContain("unknown");
  expect(html).toMatch(/aria-label="Start · running/);
  expect(html).toMatch(/aria-label="Package · pending/);
});

it("falls back to lastStatus when no statuses Map is supplied", () => {
  const html = renderToStaticMarkup(
    <DagCanvas topology={topology} select={() => {}} />,
  );
  expect(html).toContain("failed");
  expect(html).toContain("unknown");
});

it("paints router and join kinds with the route label", () => {
  const html = renderToStaticMarkup(
    <DagCanvas
      topology={{
        ...topology,
        nodeCount: 2,
        edgeCount: 1,
        nodes: [
          { id: "router", label: "Choose", kind: "router" },
          { id: "join", label: "Wait", kind: "join" },
        ],
        edges: [
          { id: "e-design", from: "router", to: "join", condition: "route", route: "design" },
        ],
      }}
      select={() => {}}
    />,
  );
  expect(html).toContain("kind-router");
  expect(html).toContain("kind-join");
  expect(html).toContain("dag-edge-label");
  expect(html).toContain(">design<");
  expect(html).toMatch(/aria-label="Choose · unknown · Select step"/);
  expect(html).toMatch(/aria-label="Wait · unknown · Select step"/);
});

it("leaves Feature to VSIX edges unlabeled when route is missing", () => {
  const html = renderToStaticMarkup(
    <DagCanvas
      topology={{
        ...topology,
        name: "Feature to VSIX",
        nodeCount: 3,
        edgeCount: 2,
        nodes: [
          { id: "start", label: "Start", kind: "agent" },
          { id: "check", label: "Check", kind: "check" },
          { id: "quorum", label: "Design", kind: "quorum" },
        ],
        edges: [
          { id: "e1", from: "start", to: "check", condition: "pass" },
          { id: "e2", from: "check", to: "quorum", condition: "error" },
        ],
      }}
      select={() => {}}
    />,
  );
  expect(html).toContain("kind-agent");
  expect(html).toContain("kind-check");
  expect(html).toContain("kind-quorum");
  expect(html).not.toContain("dag-edge-label");
  expect(html).not.toContain(">design<");
});

it("keeps unknown kinds selectable with the existing aria-label", () => {
  const html = renderToStaticMarkup(
    <DagCanvas
      topology={{
        ...topology,
        nodes: [{ id: "x", label: "Mystery", kind: "other" }],
        nodeCount: 1,
      }}
      select={() => {}}
    />,
  );
  expect(html).toContain("kind-other");
  expect(html).toMatch(/aria-label="Mystery · unknown · Select step"/);
});

it("paints every currentNodeIds id and falls back to currentNodeId", () => {
  const html = renderToStaticMarkup(
    <DagCanvas topology={topology} currentNodeId="a" currentNodeIds={["a", "b"]} select={() => {}} />,
  );
  expect(html.match(/class="dag-current"/g)).toHaveLength(2);
  expect(html.match(/aria-current="step"/g)).toHaveLength(2);
  const one = renderToStaticMarkup(
    <DagCanvas topology={topology} currentNodeId="a" select={() => {}} />,
  );
  expect(one.match(/class="dag-current"/g)).toHaveLength(1);
  expect(one.match(/aria-current="step"/g)).toHaveLength(1);
});

it("marks a taken route edge and leaves the sibling untaken", () => {
  const html = renderToStaticMarkup(
    <DagCanvas
      topology={{
        ...topology,
        nodeCount: 3,
        edgeCount: 2,
        nodes: [
          { id: "router", label: "Choose", kind: "router" },
          { id: "design", label: "Design", kind: "agent" },
          { id: "skip", label: "Skip", kind: "agent" },
        ],
        edges: [
          { id: "e-design", from: "router", to: "design", condition: "route", route: "design" },
          { id: "e-skip", from: "router", to: "skip", condition: "route", route: "skip" },
        ],
      }}
      takenRoutes={{ router: ["design"] }}
      select={() => {}}
    />,
  );
  const edges = [...html.matchAll(/<path d="[^"]+" class="(dag-edge[^"]*)"/g)].map(match => match[1]);
  expect(edges).toHaveLength(2);
  expect(edges.filter(cls => cls.split(/\s+/).includes("taken"))).toHaveLength(1);
  expect(edges.filter(cls => !cls.split(/\s+/).includes("taken"))).toHaveLength(1);
  expect(html).toContain(">design<");
  expect(html).toContain(">skip<");
});

it("sets markerUnits userSpaceOnUse on the DAG arrow marker", () => {
  const html = renderToStaticMarkup(
    <DagCanvas topology={topology} select={() => {}} />,
  );
  expect(html).toContain("id=\"dag-arrow\"");
  expect(html).toContain("markerUnits=\"userSpaceOnUse\"");
  expect(html).toMatch(/id="dag-arrow"[^>]*markerWidth="8"[^>]*markerHeight="8"/);
});

it("renders Graph Visualization stage and viewport label without zoom toolbar chrome", () => {
  const html = renderToStaticMarkup(
    <DagCanvas topology={topology} select={() => {}} />,
  );
  expect(html).not.toContain("Zoom in");
  expect(html).not.toContain("Zoom out");
  expect(html).not.toContain("Fit");
  expect(html).not.toContain("dag-toolbar");
  expect(html).toContain("dag-stage");
  expect(html).toMatch(/class="dag-viewport"[^>]*tabindex="0"[^>]*aria-label="Graph visualization"/);
});

it("uses chart tokens for new kinds and foreground for route labels", () => {
  const css = readFileSync("webview-ui/src/styles/vscode.css", "utf8");
  expect(css).toContain(".dag-node-rect.kind-router");
  expect(css).toContain(".dag-node-rect.kind-parallel");
  expect(css).toContain(".dag-node-rect.kind-join");
  expect(css).toContain(".dag-node-rect.kind-gate");
  expect(css).toContain(".dag-node-rect.kind-approval");
  expect(css).toContain(".dag-node-rect.kind-deliver");
  expect(css).toMatch(/\.dag-node-rect\.kind-router[\s\S]*--vscode-charts-orange/);
  expect(css).toMatch(/\.dag-node-rect\.kind-join[\s\S]*--vscode-charts-yellow/);
  expect(css).toMatch(/\.dag-node-rect\.kind-gate[\s\S]*--vscode-charts-red/);
  expect(css).toMatch(/\.dag-node-rect\.kind-deliver[\s\S]*--vscode-charts-foreground/);
  expect(css).toMatch(/\.dag-edge-label\s*\{[^}]*fill:\s*var\(--canopy-fg\)/);
  expect(css).toMatch(/\.dag-edge\.taken\s*\{[^}]*--vscode-focusBorder/);
  expect(css).toMatch(/\.dag-edge\.taken\s*\{[^}]*stroke-width:\s*2\.5/);
  expect(css).toMatch(/@media \(forced-colors: active\)[\s\S]*\.dag-edge\.taken\s*\{[^}]*stroke:\s*Highlight/);
  expect(css).not.toContain(".run-progress .dag-viewport { max-height: 40vh; }");
  expect(css).not.toMatch(/\.dag-node-rect\.kind-(router|join|gate|approval|deliver|parallel)[^{]*\{[^}]*grey/);
  expect(css).toMatch(/\.dag-edge\.internal\s*\{[^}]*stroke-width:\s*1\.25/);
  expect(css).toMatch(/\.dag-edge\.internal\s*\{[^}]*opacity:\s*0\.55/);
  expect(css).toMatch(/\.dag-group,[\s\S]*pointer-events:\s*none/);
  expect(css).toMatch(/\.dag-group-rect\s*\{[^}]*stroke:\s*var\(--canopy-border\)/);
  expect(css).toMatch(/@media \(forced-colors: active\)[\s\S]*\.dag-group-rect\s*\{[^}]*stroke:\s*CanvasText/);
  expect(css).toMatch(/@media \(forced-colors: active\)[\s\S]*\.dag-edge\.internal\s*\{[^}]*stroke:\s*CanvasText[^}]*opacity:\s*1/);
  expect(css).not.toMatch(/\.dag-group[^{]*\{[^}]*grey/);
});

function featureTopology(): GraphTopology {
  const names: Array<[string, GraphTopology["nodes"][number]["kind"]]> = [
    ["Start", "agent"], ["Design [1]", "agent"], ["Design [2]", "agent"], ["Design (quorum)", "quorum"],
    ["UX UI [1]", "agent"], ["UX UI [2]", "agent"], ["UX UI (quorum)", "quorum"],
    ["Implement [1]", "agent"], ["Implement [2]", "agent"], ["Implement (quorum)", "quorum"],
    ["Test", "check"], ["Land", "agent"], ["Package", "check"], ["Install", "agent"],
    ["Fix Package [1]", "agent"], ["Fix Package [2]", "agent"], ["Fix Package (quorum)", "quorum"],
  ];
  const ensemble = (name: string) => ({
    id: name, name, kind: "cascade", joinNodeId: name + " (quorum)",
    memberNodeIds: [name + " [1]", name + " [2]"],
  });
  return {
    graphId: "g", projectHash: "p", name: "Feature to VSIX", status: "idle",
    nodeCount: 17, edgeCount: 23, runCount: 0, updatedAt: 1,
    nodes: names.map(([label, kind]) => ({ id: label, label, kind, lastStatus: "pending" })),
    edges: [
      { id: "s1", from: "Start", to: "Design [1]", condition: "pass" },
      { id: "s2", from: "Start", to: "Design [2]", condition: "pass" },
      { id: "d1", from: "Design [1]", to: "Design (quorum)", condition: "always" },
      { id: "d2", from: "Design [2]", to: "Design (quorum)", condition: "always" },
    ],
    groups: ["Design", "UX UI", "Implement", "Fix Package"].map(ensemble),
  };
}

it("paints Feature ensemble groups with selectable inner members", () => {
  const html = renderToStaticMarkup(
    <DagCanvas topology={featureTopology()} select={() => {}} />,
  );
  expect(html).toContain("Design · cascade");
  expect(html).toContain("UX UI · cascade");
  expect(html).toContain("Implement · cascade");
  expect(html).toContain("Fix Package · cascade");
  expect(html).toMatch(/aria-label="Design \[1\] · pending · Select step"/);
  expect(html).toMatch(/aria-label="Design \[2\] · pending · Select step"/);
  expect(html).toMatch(/aria-label="Design \(quorum\) · pending · Select step"/);
  expect(html).toContain("dag-group");
  expect(html).toContain("dag-edge internal");
  const group = html.split('class="dag-group"')[1].split("</g>")[0];
  expect(group).not.toContain("role=\"button\"");
  expect(group).not.toContain("tabindex");
  expect(html).toMatch(/class="dag-group"/);
});

it("paints Release checks without ensemble group titles", () => {
  const labels = ["Preflight", "Start", "Land", "Verify", "Publish", "Report"];
  const html = renderToStaticMarkup(
    <DagCanvas
      topology={{
        ...topology,
        name: "Release",
        nodeCount: 6,
        nodes: labels.map(label => ({ id: label, label, kind: "check" as const })),
        edges: [],
        groups: [],
      }}
      select={() => {}}
    />,
  );
  for (const label of labels) expect(html).toContain(label);
  expect(html).not.toContain("dag-group");
  expect(html).not.toContain(" · cascade");
  expect(html).not.toContain(" · round_robin");
});

it("paints a 3.2-shaped payload without throwing", () => {
  const html = renderToStaticMarkup(
    <DagCanvas
      topology={{
        ...topology,
        nodes: [
          { id: "start", label: "Start", kind: "agent" },
          { id: "check", label: "Check", kind: "check" },
          { id: "join", label: "Design (quorum)", kind: "quorum" },
        ],
        edges: [{ id: "e1", from: "start", to: "check", condition: "pass" }],
      }}
      select={() => {}}
    />,
  );
  expect(html).toContain("Start");
  expect(html).not.toContain("dag-group");
});
