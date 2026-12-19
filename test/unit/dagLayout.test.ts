import { buildGraphTopology } from "../../src/services/projectWorkspaceService";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  computeDAGLayout,
  pointsToPath,
} from "../../webview-ui/src/components/workspace/dagLayout";

describe("computeDAGLayout", () => {
  it("assigns increasing layers for a linear graph", () => {
    const layout = computeDAGLayout(
      [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
        { id: "c", label: "C" },
      ],
      [
        { id: "1", from: "a", to: "b" },
        { id: "2", from: "b", to: "c" },
      ],
    );

    const byId = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
    expect(byId.a.layer).toBe(0);
    expect(byId.b.layer).toBe(1);
    expect(byId.c.layer).toBe(2);
    expect(byId.b.y).toBeGreaterThan(byId.a.y);
    expect(byId.c.y).toBeGreaterThan(byId.b.y);
    const center = (n: { x: number; width: number }) => n.x + n.width / 2;
    expect(Math.abs(center(byId.a) - center(byId.b))).toBeLessThanOrEqual(1);
    expect(Math.abs(center(byId.b) - center(byId.c))).toBeLessThanOrEqual(1);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
    expect(computeDAGLayout(
      [
        { id: "c", label: "C" },
        { id: "b", label: "B" },
        { id: "a", label: "A" },
      ],
      [
        { id: "2", from: "b", to: "c" },
        { id: "1", from: "a", to: "b" },
      ],
    )).toEqual(layout);
  });

  it("places diamond siblings on one row below the source", () => {
    const layout = computeDAGLayout(
      [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
        { id: "c", label: "C" },
        { id: "d", label: "D" },
      ],
      [
        { id: "1", from: "a", to: "b" },
        { id: "2", from: "a", to: "c" },
        { id: "3", from: "b", to: "d" },
        { id: "4", from: "c", to: "d" },
      ],
    );
    const byId = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
    expect(byId.b.y).toBe(byId.c.y);
    expect(byId.b.x).not.toBe(byId.c.x);
    expect(byId.b.y).toBeGreaterThan(byId.a.y);
    expect(byId.d.y).toBeGreaterThan(byId.b.y);
  });

  it("keeps coordinates non-overlapping for cyclic retry graphs", () => {
    const layout = computeDAGLayout(
      [
        { id: "dev", label: "Dev" },
        { id: "unit", label: "Unit" },
        { id: "review", label: "Review" },
      ],
      [
        { id: "1", from: "dev", to: "unit" },
        { id: "2", from: "unit", to: "review" },
        { id: "3", from: "unit", to: "dev", isBackEdge: true },
        { id: "4", from: "review", to: "dev", isBackEdge: true },
      ],
    );

    const boxes = layout.nodes.map((n) => ({
      id: n.id,
      x1: n.x,
      y1: n.y,
      x2: n.x + n.width,
      y2: n.y + n.height,
    }));

    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        const overlap =
          a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
        expect(overlap).toBe(false);
      }
    }

    const back = layout.edges.filter((e) => e.isBackEdge);
    expect(back.length).toBe(2);
    expect(back.every((e) => e.points.length >= 2)).toBe(true);
  });
});

describe("pointsToPath", () => {
  it("builds an SVG path", () => {
    expect(pointsToPath([])).toBe("");
    expect(pointsToPath([{ x: 1, y: 2 }])).toBe("M 1 2");
    expect(
      pointsToPath([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 5 },
      ]),
    ).toBe("M 0 0 L 10 0 L 10 5");
  });
});

describe("adjacent forward segments", () => {
  const feature = JSON.parse(readFileSync("graphs/feature-to-vsix.json", "utf8"));
  const fixtures: [string, [string, string, boolean?][]][] = [
    ["linear chain", [["A", "B"], ["B", "C"]]],
    ["diamond fork-join", [["A", "B"], ["A", "C"], ["B", "D"], ["C", "D"]]],
    ["Feature to VSIX", feature.edges.map((e: { from_node: string; to_node: string; condition: string }) =>
      [e.from_node, e.to_node, e.condition === "fail"])],
    ["reversed cascade/ensemble join", [["Design", "A"], ["Design", "B"], ["A", "Y"], ["B", "X"],
      ["X", "Join"], ["Y", "Join"], ["X", "B", true]]],
  ];
  it.each(fixtures)("%s has zero crossings", (_, pairs) => {
    const edges = pairs.map(([from, to, isBackEdge], i) => ({ id: String(i), from, to, isBackEdge }));
    const ids = new Set(edges.flatMap(e => [e.from, e.to]));
    const layout = computeDAGLayout([...ids].map(id => ({ id, label: id })), edges);
    const layer = new Map(layout.nodes.map(n => [n.id, n.layer]));
    const forward = layout.edges.filter(e => !e.isBackEdge && layer.get(e.to)! === layer.get(e.from)! + 1);
    expect(forward.length).toBe(edges.filter(e => !e.isBackEdge).length);
    for (const a of forward) {
      expect(a.points).toHaveLength(2);
      for (const b of forward) {
        if (layer.get(a.from) !== layer.get(b.from) || a.from === b.from || a.to === b.to) continue;
        // Same-layer-to-next-layer forward segments span the same y interval;
        // a crossing is a reversal of endpoint x order.
        expect(a.points[0].y).toBe(b.points[0].y);
        expect(a.points[1].y).toBe(b.points[1].y);
        expect((a.points[0].x - b.points[0].x) * (a.points[1].x - b.points[1].x)).toBeGreaterThan(0);
      }
    }
    for (const edge of layout.edges.filter(e => e.isBackEdge)) {
      for (const [i, a] of edge.points.slice(0, -1).entries()) {
        const b = edge.points[i + 1];
        expect(a.x === b.x || a.y === b.y).toBe(true);
        for (const n of layout.nodes) {
          expect(Math.max(a.x, b.x) > n.x && Math.min(a.x, b.x) < n.x + n.width &&
            Math.max(a.y, b.y) > n.y && Math.min(a.y, b.y) < n.y + n.height).toBe(false);
        }
      }
    }
  });
});


it("carries a non-empty route onto the layout edge in top-to-bottom order", () => {
  const layout = computeDAGLayout(
    [
      { id: "router", label: "Choose" },
      { id: "join", label: "Wait" },
    ],
    [{ id: "e-design", from: "router", to: "join", route: "design" }],
  );
  const byId = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
  expect(byId.join.y).toBeGreaterThan(byId.router.y);
  expect(layout.edges.find((e) => e.id === "e-design")?.route).toBe("design");
});

it("keeps Test after Implement in the expanded Feature to VSIX run", () => {
  const ranks = [["Start"], ["Design 1", "Design 2"], ["Design"], ["UX 1", "UX 2"],
    ["UX"], ["Implement 1", "Implement 2"], ["Implement"], ["Test"], ["Package"], ["Install"]];
  const ids = ["Test", ...ranks.flat().filter(id => id !== "Test")];
  const edges = ranks.slice(1).flatMap((targets, i) => ranks[i].flatMap(from_node =>
    targets.map(to_node => ({ id: from_node + to_node, from_node, to_node, condition: "always" }))));
  for (const to_node of ranks[5]) {
    edges.push({ id: "retry" + to_node, from_node: "Test", to_node, condition: "fail" });
  }
  const graph = buildGraphTopology("project", {
    id: "g", name: "Feature to VSIX", status: "running", created_at: "", queue: { name: "q" },
    nodes: ids.map((id, position) => ({ id, name: id, position, kind: "agent", config: {} })),
    edges,
  }, [], 0);
  const layout = computeDAGLayout(graph.nodes, graph.edges);
  expect(layout.edges.filter(e => !e.isBackEdge)).toHaveLength(15);
  expect(layout.edges.filter(e => e.isBackEdge)).toHaveLength(2);
  expect(layout.nodes.map(n => n.layer)).toEqual(ranks.flatMap((row, i) => row.map(() => i)));
  expectClear(layout);
  expect(computeDAGLayout(graph.nodes.reverse(), graph.edges.reverse())).toEqual(layout);
});

type Point = { x: number; y: number };
function intersects(a: Point, b: Point, c: Point, d: Point) {
  function turn(p: Point, q: Point, r: Point) {
    return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  }
  return (["x", "y"] as const).every(k =>
    Math.max(a[k], b[k]) >= Math.min(c[k], d[k]) && Math.max(c[k], d[k]) >= Math.min(a[k], b[k]))
    && turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
}

function expectClear(layout: ReturnType<typeof computeDAGLayout>) {
  const segments: [Point, Point, string][] = [];
  for (const { id, points } of layout.edges) {
    for (const point of points) {
      expect(Math.min(point.x, point.y, layout.width - point.x, layout.height - point.y)).toBeGreaterThan(5);
    }
    for (const [i, a] of points.slice(0, -1).entries()) {
      const b = points[i + 1];
      for (const [c, d, other] of segments) {
        if (other !== id) expect(intersects(a, b, c, d), id + " vs " + other).toBe(false);
      }
      segments.push([a, b, id]);
      for (const { x, y, width, height } of layout.nodes) {
        const corners = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }];
        expect(corners.some((p, j) => intersects(a, b, p, corners[(j + 1) % 4])), id).toBe(false);
      }
    }
  }
}

it("separates duplicate arrows and skipped ranks while dropping dangling links", () => {
  const nodes = ["a", "b", "c", "isolated"].map(id => ({ id, label: id }));
  const edges = ["ab", "ab", "bc", "ac", "ac", "az"].map(([from, to], i) => ({ id: String(i), from, to }));
  const layout = computeDAGLayout(nodes, edges);
  expect(layout.nodes).toHaveLength(4);
  expect(layout.edges).toHaveLength(5);
  expectClear(layout);
});

it("retains every arrow deterministically when a complete bipartite layer must cross", () => {
  const nodes = [..."abcdef"].map(id => ({ id, label: "same" }));
  const edges = [..."abc"].flatMap(from => [..."def"].map(to => ({ id: from + to, from, to })));
  const layout = computeDAGLayout(nodes, edges);
  expect(layout.edges).toHaveLength(9);
  expect(computeDAGLayout(nodes.reverse(), edges.reverse())).toEqual(layout);
});

it("returns an empty layout for empty nodes and edges", () => {
  const layout = computeDAGLayout([], []);
  expect(layout.nodes).toEqual([]);
  expect(layout.edges).toEqual([]);
  expect(layout.width).toBeGreaterThan(0);
  expect(layout.height).toBeGreaterThan(0);
});
