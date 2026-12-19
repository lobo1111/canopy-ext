import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GraphTopology } from "@shared/protocol";
import { DagCanvas } from "./DagCanvas";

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
  expect(css).not.toContain(".run-progress .dag-viewport { max-height: 40vh; }");
  expect(css).not.toMatch(/\.dag-node-rect\.kind-(router|join|gate|approval|deliver|parallel)[^{]*\{[^}]*grey/);
});
