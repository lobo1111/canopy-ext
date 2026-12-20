import { buildGraphTopology } from "../../src/services/projectWorkspaceService";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  computeDAGLayout,
  pointsToPath,
} from "../../webview-ui/src/components/workspace/dagLayout";

function featureToVsixGraph(prefix = "") {
  const ranks = [
    ["Start", "Fix Package 1", "Fix Package 2"],
    ["Design 1", "Design 2", "Fix Package"],
    ["Design"],
    ["UX 1", "UX 2"],
    ["UX"],
    ["Implement 1", "Implement 2"],
    ["Implement"],
    ["Test"],
    ["Land"],
    ["Package"],
    ["Install"],
  ].map(row => row.map(id => prefix + id));
  const ids = [prefix + "Test", ...ranks.flat().filter(id => id !== prefix + "Test")];
  const link = (from: string, to: string, condition = "always") => ({
    id: prefix + from + to, from_node: prefix + from, to_node: prefix + to, condition,
  });
  const edges = [
    link("Start", "Design 1", "pass"),
    link("Start", "Design 2", "pass"),
    link("Design 1", "Design"),
    link("Design 2", "Design"),
    link("Design", "UX 1", "pass"),
    link("Design", "UX 2", "pass"),
    link("UX 1", "UX"),
    link("UX 2", "UX"),
    link("UX", "Implement 1", "pass"),
    link("UX", "Implement 2", "pass"),
    link("Implement 1", "Implement"),
    link("Implement 2", "Implement"),
    link("Implement", "Test", "pass"),
    link("Test", "Land", "pass"),
    link("Land", "Package", "pass"),
    link("Package", "Install", "pass"),
    link("Fix Package 1", "Fix Package"),
    link("Fix Package 2", "Fix Package"),
    link("Fix Package", "Package", "pass"),
    link("Test", "Implement 1", "fail"),
    link("Test", "Implement 2", "fail"),
    link("Package", "Fix Package 1", "fail"),
    link("Package", "Fix Package 2", "fail"),
  ];
  return buildGraphTopology("project", {
    id: "g", name: "Feature to VSIX", status: "running", created_at: "", queue: { name: "q" },
    nodes: ids.map((id, position) => ({ id, name: id, position, kind: "agent", config: {} })),
    edges,
  }, [], 0);
}

it("lays out Feature to VSIX in at most 100ms", () => {
  const graph = featureToVsixGraph();
  const nodes = graph.nodes.map(node => ({ id: node.id, label: node.label }));
  const edges = graph.edges.map(edge => ({ ...edge }));
  const started = performance.now();
  computeDAGLayout(nodes, edges);
  const ms = performance.now() - started;
  console.info("Feature to VSIX layout ms", ms);
  expect(ms).toBeLessThanOrEqual(100);

  const live = featureToVsixGraph("n-");
  const liveNodes = live.nodes.map(node => ({ id: node.id, label: node.label }));
  const liveEdges = live.edges.map(edge => ({ ...edge }));
  const liveStarted = performance.now();
  computeDAGLayout(liveNodes, liveEdges);
  const liveMs = performance.now() - liveStarted;
  console.info("Feature to VSIX n- layout ms", liveMs);
  expect(liveMs).toBeLessThanOrEqual(100);
});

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

function ninetyDegreeTurns(points: Array<{ x: number; y: number }>) {
  let turns = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    const incomingHorizontal = prev.y === cur.y;
    const outgoingHorizontal = cur.y === next.y;
    if (incomingHorizontal !== outgoingHorizontal) turns += 1;
  }
  return turns;
}

function onSideFace(node: { x: number; y: number; width: number; height: number }, point: { x: number; y: number }) {
  const onLeft = point.x === node.x;
  const onRight = point.x === node.x + node.width;
  return (onLeft || onRight) && point.y >= node.y && point.y <= node.y + node.height;
}

function insideBox(node: { x: number; y: number; width: number; height: number }, point: { x: number; y: number }) {
  return point.x >= node.x && point.x <= node.x + node.width
    && point.y >= node.y && point.y <= node.y + node.height;
}

function expectOrthogonal(layout: ReturnType<typeof computeDAGLayout>) {
  for (const edge of layout.edges) {
    expect(edge.points.length).toBeGreaterThanOrEqual(2);
    for (const [i, a] of edge.points.slice(0, -1).entries()) {
      const b = edge.points[i + 1];
      expect(a.x === b.x || a.y === b.y, edge.id).toBe(true);
    }
    const first = edge.points[1];
    const start = edge.points[0];
    const last = edge.points[edge.points.length - 1];
    const prev = edge.points[edge.points.length - 2];
    expect(Math.hypot(first.x - start.x, first.y - start.y), edge.id).toBeGreaterThanOrEqual(16);
    expect(Math.hypot(last.x - prev.x, last.y - prev.y), edge.id).toBeGreaterThanOrEqual(16);
    if (!edge.isBackEdge) {
      expect(prev.x).toBe(last.x);
      expect(last.y - prev.y).toBeGreaterThanOrEqual(16);
    }
  }
}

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
  it.each(fixtures)("%s has orthogonal adjacent forward edges", (_, pairs) => {
    const edges = pairs.map(([from, to, isBackEdge], i) => ({ id: String(i), from, to, isBackEdge }));
    const ids = new Set(edges.flatMap(e => [e.from, e.to]));
    const layout = computeDAGLayout([...ids].map(id => ({ id, label: id })), edges);
    const layer = new Map(layout.nodes.map(n => [n.id, n.layer]));
    const forward = layout.edges.filter(e => !e.isBackEdge && layer.get(e.to)! === layer.get(e.from)! + 1);
    expect(forward.length).toBe(edges.filter(e => !e.isBackEdge).length);
    expectOrthogonal(layout);
    expectClear(layout);
    if (_ === "linear chain" || _ === "Feature to VSIX") {
      for (const edge of forward) {
        expect(edge.points).toHaveLength(2);
        expect(edge.points[0].x).toBe(edge.points[1].x);
      }
    }
  });
});

it("routes diamond siblings as orthogonal doglegs that do not cross", () => {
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
  const fromA = layout.edges.filter(edge => edge.from === "a");
  expect(fromA).toHaveLength(2);
  for (const edge of fromA) {
    expect(edge.points).toHaveLength(4);
    expectOrthogonal({ ...layout, edges: [edge] });
  }
  expectClear(layout);
  const [ab, ac] = fromA;
  for (const [i, a] of ab.points.slice(0, -1).entries()) {
    for (const [j, c] of ac.points.slice(0, -1).entries()) {
      expect(intersects(a, ab.points[i + 1], c, ac.points[j + 1])).toBe(false);
    }
  }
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
  const graph = featureToVsixGraph();
  const layout = computeDAGLayout(graph.nodes, graph.edges);
  const ranks = [
    ["Start", "Fix Package 1", "Fix Package 2"],
    ["Design 1", "Design 2", "Fix Package"],
    ["Design"],
    ["UX 1", "UX 2"],
    ["UX"],
    ["Implement 1", "Implement 2"],
    ["Implement"],
    ["Test"],
    ["Land"],
    ["Package"],
    ["Install"],
  ];
  expect(layout.edges.filter(e => !e.isBackEdge)).toHaveLength(19);
  expect(layout.edges.filter(e => e.isBackEdge)).toHaveLength(4);
  expect(layout.nodes.map(n => n.layer)).toEqual(ranks.flatMap((row, i) => row.map(() => i)));
  const byId = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
  expect(byId.Test.y).toBeGreaterThan(byId.Implement.y);
  expect(byId.Land.y).toBeGreaterThan(byId.Test.y);
  expectOrthogonal(layout);
  expectClear(layout, { allowExpandedFeatureCrossings: true });
  expect(layout.edges.every(edge => edge.points.every((point, i, points) =>
    i === 0 || point.x === points[i - 1].x || point.y === points[i - 1].y))).toBe(true);
  const skip = layout.edges.find(edge => edge.from === "Fix Package" && edge.to === "Package")!;
  expect(skip.points.length).toBeLessThanOrEqual(6);
  expect(ninetyDegreeTurns(skip.points)).toBeLessThanOrEqual(4);
  expect(computeDAGLayout(graph.nodes.reverse(), graph.edges.reverse())).toEqual(layout);

  const live = featureToVsixGraph("n-");
  const liveLayout = computeDAGLayout(live.nodes, live.edges);
  expectOrthogonal(liveLayout);
  expectClear(liveLayout, { allowExpandedFeatureCrossings: true });
  expect(computeDAGLayout(live.nodes.reverse(), live.edges.reverse())).toEqual(liveLayout);
});

it("places Feature to VSIX rank-0 retry targets on the exteriors", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    const rank = (layer: number) => layout.nodes
      .filter(node => node.layer === layer)
      .sort((a, b) => a.x - b.x)
      .map(node => node.label);
    expect(rank(0), prefix + "rank 0").toEqual([
      prefix + "Fix Package 1", prefix + "Start", prefix + "Fix Package 2",
    ]);
    expect(rank(1), prefix + "rank 1").toEqual([
      prefix + "Fix Package", prefix + "Design 1", prefix + "Design 2",
    ]);
    expect(computeDAGLayout(graph.nodes.reverse(), graph.edges.reverse())).toEqual(layout);
  }
});

it("keeps Test to Implement 1 inside the Implement-to-Test span", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    const byId = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
    const implement1 = byId[prefix + "Implement 1"];
    const test = byId[prefix + "Test"];
    const retry = layout.edges.find(edge => edge.from === prefix + "Test" && edge.to === prefix + "Implement 1")!;
    const yMin = implement1.y - 32;
    const yMax = test.y + test.height + 32;
    expect(retry.points.every(point => point.y >= yMin && point.y <= yMax), prefix + "Test->Implement 1 span").toBe(true);
    expect(ninetyDegreeTurns(retry.points), prefix + "Test->Implement 1 turns").toBeLessThanOrEqual(4);
    expect(retry.points.some(point => point.y === 114), prefix + "Test->Implement 1 climb").toBe(false);
    const retry2 = layout.edges.find(edge => edge.from === prefix + "Test" && edge.to === prefix + "Implement 2")!;
    const implement2 = byId[prefix + "Implement 2"];
    const yMin2 = implement2.y - 32;
    expect(retry2.points.every(point => point.y >= yMin2 && point.y <= yMax), prefix + "Test->Implement 2 span").toBe(true);
  }
});

it("keeps Package to Fix Package 2 on the top rank with at most 4 turns", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    const minY = Math.min(...layout.nodes.map(node => node.y));
    for (const target of ["Fix Package 1", "Fix Package 2"]) {
      const retry = layout.edges.find(edge => edge.from === prefix + "Package" && edge.to === prefix + target)!;
      expect(ninetyDegreeTurns(retry.points), prefix + "Package->" + target + " turns").toBeLessThanOrEqual(4);
      expect(retry.points.every(point => point.y >= minY), prefix + "Package->" + target + " top rank").toBe(true);
    }
    const retry2 = layout.edges.find(edge => edge.from === prefix + "Package" && edge.to === prefix + "Fix Package 2")!;
    const target = layout.nodes.find(node => node.id === prefix + "Fix Package 2")!;
    expect(retry2.points).toHaveLength(4);
    expect(retry2.points[0].y).toBe(retry2.points[1].y);
    expect(retry2.points[2].y).toBe(retry2.points[3].y);
    expect(retry2.points[3].x).toBe(target.x + target.width);
    expect(retry2.points[1].x).toBeGreaterThan(target.x + target.width);
  }
});

it("allows only the named Feature to VSIX rank-0/1 gutter crossings", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    expectClear(layout, { allowExpandedFeatureCrossings: true });
    const crossings: string[] = [];
    const segments: [Point, Point, string][] = [];
    for (const { id, points } of layout.edges) {
      for (const [i, a] of points.slice(0, -1).entries()) {
        const b = points[i + 1];
        for (const [c, d, other] of segments) {
          if (other === id || !intersects(a, b, c, d)) continue;
          const y = crossingY(a, b, c, d);
          expect(isNamedGutterPair(layout, id, other), prefix + id + " vs " + other).toBe(true);
          expect(y !== undefined && inRank01Gutter(layout, y), prefix + id + " vs " + other + " gutter").toBe(true);
          const ends = [edgeEnds(layout, id), edgeEnds(layout, other)]
            .map(edge => edge.from + "->" + edge.to)
            .sort()
            .join(" | ");
          if (!crossings.includes(ends)) crossings.push(ends);
        }
        segments.push([a, b, id]);
      }
    }
    expect(crossings.sort(), prefix + "crossings").toEqual([
      "Fix Package 2->Fix Package | Start->Design 1",
      "Fix Package 2->Fix Package | Start->Design 2",
    ]);
  }
});

it("removes 4px forward stubs on Start to Design 1 and Fix Package 1 to Fix Package", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    for (const [from, to] of [["Start", "Design 1"], ["Fix Package 1", "Fix Package"]] as const) {
      const edge = layout.edges.find(item => item.from === prefix + from && item.to === prefix + to)!;
      for (const [i, a] of edge.points.slice(0, -1).entries()) {
        const b = edge.points[i + 1];
        if (a.y === b.y) expect(Math.abs(a.x - b.x), prefix + from + "->" + to).not.toBe(4);
      }
      if (from === "Start") {
        expect(edge.points, prefix + from + "->" + to).toHaveLength(2);
        expect(edge.points[0].x).toBe(edge.points[1].x);
      } else {
        expect(edge.points.length, prefix + from + "->" + to).toBeGreaterThanOrEqual(2);
        expectOrthogonal({ ...layout, edges: [edge] });
      }
    }
  }
});

it("keeps the current Feature to VSIX return and skip-rank polylines", () => {
  const expected = {
    "Package->Fix Package 1": [{ x: 340, y: 721 }, { x: 88, y: 721 }, { x: 88, y: 75 }, { x: 152, y: 75 }],
    "Package->Fix Package 2": [{ x: 472, y: 721 }, { x: 724, y: 721 }, { x: 724, y: 75 }, { x: 660, y: 75 }],
    "Test->Implement 1": [{ x: 434, y: 581 }, { x: 324, y: 581 }, { x: 324, y: 441 }, { x: 340, y: 441 }],
    "Test->Implement 2": [{ x: 566, y: 581 }, { x: 676, y: 581 }, { x: 676, y: 441 }, { x: 660, y: 441 }],
    "Fix Package->Package": [{ x: 218, y: 180 }, { x: 218, y: 686 }, { x: 398, y: 686 }, { x: 398, y: 702 }],
  };
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    for (const [key, points] of Object.entries(expected)) {
      const [from, to] = key.split("->");
      const edge = layout.edges.find(item => item.from === prefix + from && item.to === prefix + to);
      expect(edge?.points, prefix + key).toEqual(points);
    }
  }
});

it("centers side ports on the expanded Feature to VSIX fixture", () => {
  const graph = featureToVsixGraph();
  const layout = computeDAGLayout(graph.nodes, graph.edges);
  const byId = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
  const backs = layout.edges.filter(edge => edge.isBackEdge);
  expect(backs).toHaveLength(4);
  const faceCount = new Map<string, number>();
  for (const edge of backs) {
    const start = edge.points[0];
    const end = edge.points[edge.points.length - 1];
    const source = byId[edge.from];
    const target = byId[edge.to];
    expect(onSideFace(source, start), edge.id + " start").toBe(true);
    expect(onSideFace(target, end), edge.id + " end").toBe(true);
    expect(start.y).toBeGreaterThanOrEqual(source.y + 4);
    expect(start.y).toBeLessThanOrEqual(source.y + source.height - 4);
    expect(end.y).toBeGreaterThanOrEqual(target.y + 4);
    expect(end.y).toBeLessThanOrEqual(target.y + target.height - 4);
    const startSide = start.x === source.x ? "L" : "R";
    const endSide = end.x === target.x ? "L" : "R";
    faceCount.set(source.id + startSide, (faceCount.get(source.id + startSide) ?? 0) + 1);
    faceCount.set(target.id + endSide, (faceCount.get(target.id + endSide) ?? 0) + 1);
  }
  for (const edge of backs) {
    const start = edge.points[0];
    const end = edge.points[edge.points.length - 1];
    const source = byId[edge.from];
    const target = byId[edge.to];
    const startSide = start.x === source.x ? "L" : "R";
    const endSide = end.x === target.x ? "L" : "R";
    if (faceCount.get(source.id + startSide) === 1) {
      expect(Math.abs(start.y - (source.y + source.height / 2)), edge.id + " start center").toBeLessThanOrEqual(1);
    }
    if (faceCount.get(target.id + endSide) === 1) {
      expect(Math.abs(end.y - (target.y + target.height / 2)), edge.id + " end center").toBeLessThanOrEqual(1);
    }
  }
});

it("keeps Package to Fix Package 1 endpoints inside both node boxes", () => {
  const graph = featureToVsixGraph();
  const layout = computeDAGLayout(graph.nodes, graph.edges);
  const byId = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
  const retry = layout.edges.find(edge => edge.from === "Package" && edge.to === "Fix Package 1")!;
  const start = retry.points[0];
  const end = retry.points[retry.points.length - 1];
  expect(insideBox(byId.Package, start)).toBe(true);
  expect(insideBox(byId["Fix Package 1"], end)).toBe(true);
  expect(onSideFace(byId.Package, start)).toBe(true);
  expect(onSideFace(byId["Fix Package 1"], end)).toBe(true);
});

it("caps skip-rank turns on Fix Package to Package", () => {
  const graph = featureToVsixGraph();
  const layout = computeDAGLayout(graph.nodes, graph.edges);
  const byId = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
  const skip = layout.edges.find(edge => edge.from === "Fix Package" && edge.to === "Package")!;
  expect(skip.points.length).toBeLessThanOrEqual(6);
  expect(ninetyDegreeTurns(skip.points)).toBeLessThanOrEqual(4);
  expectOrthogonal({ ...layout, edges: [skip] });
  const source = byId["Fix Package"];
  const target = byId.Package;
  const skipped = layout.nodes.filter(node => node.layer > source.layer && node.layer < target.layer);
  const yMin = Math.min(...skipped.map(node => node.y));
  const yMax = Math.max(...skipped.map(node => node.y + node.height));
  const corridorXs = new Set<number>();
  for (const [i, a] of skip.points.slice(0, -1).entries()) {
    const b = skip.points[i + 1];
    if (a.x === b.x && Math.min(a.y, b.y) < yMax && Math.max(a.y, b.y) > yMin) corridorXs.add(a.x);
  }
  expect(corridorXs.size).toBe(1);
  expectClear(layout, { allowExpandedFeatureCrossings: true });
});

it("drops dangling back-edges whose nodes are missing", () => {
  const layout = computeDAGLayout(
    [{ id: "a", label: "A" }, { id: "b", label: "B" }],
    [
      { id: "ab", from: "a", to: "b" },
      { id: "ghost", from: "b", to: "missing", isBackEdge: true },
    ],
  );
  expect(layout.edges.map(edge => edge.id)).toEqual(["ab"]);
  expect(layout.edges[0].isBackEdge).toBe(false);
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

function nodeKey(id: string) {
  return id.startsWith("n-") ? id.slice(2) : id;
}

function edgeEnds(layout: ReturnType<typeof computeDAGLayout>, id: string) {
  const edge = layout.edges.find(item => item.id === id)!;
  return { from: nodeKey(edge.from), to: nodeKey(edge.to) };
}

function isNamedGutterPair(layout: ReturnType<typeof computeDAGLayout>, idA: string, idB: string) {
  const a = edgeEnds(layout, idA);
  const b = edgeEnds(layout, idB);
  const startDesign1 = (edge: { from: string; to: string }) => edge.from === "Start" && edge.to === "Design 1";
  const startDesign2 = (edge: { from: string; to: string }) => edge.from === "Start" && edge.to === "Design 2";
  const fixPackage = (edge: { from: string; to: string }) => edge.from === "Fix Package 2" && edge.to === "Fix Package";
  return (fixPackage(a) && (startDesign1(b) || startDesign2(b)))
    || (fixPackage(b) && (startDesign1(a) || startDesign2(a)));
}

function crossingY(a: Point, b: Point, c: Point, d: Point) {
  if (a.x === b.x && c.y === d.y) return c.y;
  if (a.y === b.y && c.x === d.x) return a.y;
  return undefined;
}

function inRank01Gutter(layout: ReturnType<typeof computeDAGLayout>, y: number) {
  const rank0 = layout.nodes.filter(node => node.layer === 0);
  const rank1 = layout.nodes.filter(node => node.layer === 1);
  if (!rank0.length || !rank1.length) return false;
  const bottom = Math.max(...rank0.map(node => node.y + node.height));
  const top = Math.min(...rank1.map(node => node.y));
  return y > bottom && y < top;
}

function expectClear(
  layout: ReturnType<typeof computeDAGLayout>,
  options?: { allowExpandedFeatureCrossings?: boolean; allowCrossings?: boolean },
) {
  const segments: [Point, Point, string][] = [];
  for (const { id, points } of layout.edges) {
    for (const point of points) {
      expect(Math.min(point.x, point.y, layout.width - point.x, layout.height - point.y)).toBeGreaterThan(5);
    }
    for (const [i, a] of points.slice(0, -1).entries()) {
      const b = points[i + 1];
      for (const [c, d, other] of segments) {
        if (other === id) continue;
        if (!intersects(a, b, c, d)) continue;
        if (options?.allowCrossings) continue;
        const y = crossingY(a, b, c, d);
        const allowed = options?.allowExpandedFeatureCrossings
          && isNamedGutterPair(layout, id, other)
          && y !== undefined
          && inRank01Gutter(layout, y);
        expect(allowed, id + " vs " + other).toBe(true);
      }
      segments.push([a, b, id]);
      for (const node of layout.nodes) {
        const { x, y, width, height } = node;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        expect(mx > x && mx < x + width && my > y && my < y + height, id).toBe(false);
        const alongTop = a.y === b.y && a.y === y && Math.min(Math.max(a.x, b.x), x + width) > Math.max(Math.min(a.x, b.x), x);
        const alongBottom = a.y === b.y && a.y === y + height && Math.min(Math.max(a.x, b.x), x + width) > Math.max(Math.min(a.x, b.x), x);
        const alongLeft = a.x === b.x && a.x === x && Math.min(Math.max(a.y, b.y), y + height) > Math.max(Math.min(a.y, b.y), y);
        const alongRight = a.x === b.x && a.x === x + width && Math.min(Math.max(a.y, b.y), y + height) > Math.max(Math.min(a.y, b.y), y);
        expect(alongTop || alongBottom || alongLeft || alongRight, id).toBe(false);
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

it("documents local retry arrows under Inspect a step", () => {
  const docs = readFileSync("doc/graph.md", "utf8");
  const inspect = docs.split("## Inspect a step")[1]?.split("## ")[0] ?? "";
  expect(inspect).toContain("Graph DAG connectors leave and enter nodes at the face center");
  expect(inspect).toContain("Retry arrows stay beside the steps they connect");
  expect(inspect).toContain("retry targets sit on the outside of a multi-step rank");
  expect(inspect).toContain("retries do not wrap around unrelated ranks");
  expect(inspect).toContain("Distinct arrows stay visually separate");
  expect(inspect).toContain("neighboring connectors keep a 16px pitch");
  expect(inspect).toContain("arrowheads on the same face do not overlap");
});

function projectionOverlap(a1: number, a2: number, b1: number, b2: number) {
  return Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2));
}

function collinearOverlapSpan(a: Point, b: Point, c: Point, d: Point) {
  if (a.x === b.x && c.x === d.x && a.x === c.x) return Math.max(0, projectionOverlap(a.y, b.y, c.y, d.y));
  if (a.y === b.y && c.y === d.y && a.y === c.y) return Math.max(0, projectionOverlap(a.x, b.x, c.x, d.x));
  return 0;
}

function parallelGap(a: Point, b: Point, c: Point, d: Point) {
  if (a.x === b.x && c.x === d.x) {
    const overlap = projectionOverlap(a.y, b.y, c.y, d.y);
    if (overlap > 0.5) return Math.abs(a.x - c.x);
  }
  if (a.y === b.y && c.y === d.y) {
    const overlap = projectionOverlap(a.x, b.x, c.x, d.x);
    if (overlap > 0.5) return Math.abs(a.y - c.y);
  }
  return undefined;
}

function expectSeparatedConnectors(layout: ReturnType<typeof computeDAGLayout>) {
  for (let i = 0; i < layout.edges.length; i += 1) {
    for (let j = i + 1; j < layout.edges.length; j += 1) {
      const left = layout.edges[i];
      const right = layout.edges[j];
      for (const [li, a] of left.points.slice(0, -1).entries()) {
        const b = left.points[li + 1];
        for (const [ri, c] of right.points.slice(0, -1).entries()) {
          const d = right.points[ri + 1];
          expect(collinearOverlapSpan(a, b, c, d), left.id + " vs " + right.id).toBeLessThanOrEqual(0.5);
          const gap = parallelGap(a, b, c, d);
          if (gap !== undefined) expect(gap, left.id + " vs " + right.id).toBeGreaterThanOrEqual(16);
        }
      }
    }
  }
}

function forwardFacePorts(
  layout: ReturnType<typeof computeDAGLayout>,
  nodeId: string,
  face: "in" | "out",
) {
  return layout.edges
    .filter(edge => !edge.isBackEdge && (face === "in" ? edge.to === nodeId : edge.from === nodeId))
    .map(edge => face === "in" ? edge.points[edge.points.length - 1].x : edge.points[0].x)
    .sort((a, b) => a - b);
}

function expectFacePitch(ports: number[], label: string) {
  for (let i = 1; i < ports.length; i += 1) {
    expect(ports[i] - ports[i - 1], label).toBeGreaterThanOrEqual(16);
  }
}

function homelabSpecLoopGraph() {
  const names = [
    "Start", "Designer resilience", "Designer [1]", "Designer [2]", "Designer (quorum)",
    "Plan check", "Implementer resilience", "Implementer [1]", "Implementer [2]", "Implementer (quorum)",
    "Homelab gates", "Reviewer [1]", "Reviewer [2]", "Reviewer (quorum)", "Review relay",
    "Auditor [1]", "Auditor [2]", "Auditor (quorum)", "Homelab gates after auditor", "Operator approval",
  ];
  const pairs: [string, string, string][] = [
    ["Homelab gates after auditor", "Operator approval", "pass"],
    ["Designer (quorum)", "Plan check", "pass"],
    ["Designer (quorum)", "Designer resilience", "fail"],
    ["Implementer (quorum)", "Homelab gates", "pass"],
    ["Implementer (quorum)", "Implementer resilience", "fail"],
    ["Reviewer (quorum)", "Review relay", "fail"],
    ["Auditor (quorum)", "Homelab gates after auditor", "pass"],
    ["Designer [1]", "Designer (quorum)", "always"],
    ["Designer [2]", "Designer (quorum)", "always"],
    ["Designer resilience", "Designer [1]", "pass"],
    ["Designer resilience", "Designer [2]", "pass"],
    ["Start", "Designer [1]", "pass"],
    ["Start", "Designer [2]", "pass"],
    ["Plan check", "Designer [1]", "fail"],
    ["Plan check", "Designer [2]", "fail"],
    ["Implementer [1]", "Implementer (quorum)", "always"],
    ["Implementer [2]", "Implementer (quorum)", "always"],
    ["Implementer resilience", "Implementer [1]", "pass"],
    ["Implementer resilience", "Implementer [2]", "pass"],
    ["Operator approval", "Implementer [1]", "fail"],
    ["Operator approval", "Implementer [2]", "fail"],
    ["Plan check", "Implementer [1]", "pass"],
    ["Plan check", "Implementer [2]", "pass"],
    ["Review relay", "Implementer [1]", "pass"],
    ["Review relay", "Implementer [2]", "pass"],
    ["Homelab gates", "Implementer [1]", "fail"],
    ["Homelab gates", "Implementer [2]", "fail"],
    ["Reviewer [1]", "Reviewer (quorum)", "always"],
    ["Reviewer [2]", "Reviewer (quorum)", "always"],
    ["Homelab gates", "Reviewer [1]", "pass"],
    ["Homelab gates", "Reviewer [2]", "pass"],
    ["Auditor [1]", "Auditor (quorum)", "always"],
    ["Auditor [2]", "Auditor (quorum)", "always"],
    ["Homelab gates after auditor", "Auditor [1]", "fail"],
    ["Homelab gates after auditor", "Auditor [2]", "fail"],
    ["Reviewer (quorum)", "Auditor [1]", "pass"],
    ["Reviewer (quorum)", "Auditor [2]", "pass"],
  ];
  return {
    nodes: names.map(id => ({ id, label: id })),
    edges: pairs.map(([from, to, condition]) => ({
      id: from + "->" + to,
      from,
      to,
      isBackEdge: condition === "fail",
    })),
  };
}

it("Homelab Spec Loop no-overlap/16px-gap", () => {
  const graph = homelabSpecLoopGraph();
  const started = performance.now();
  const layout = computeDAGLayout(graph.nodes, graph.edges);
  const ms = performance.now() - started;
  expect(ms).toBeLessThan(1000);
  expect(layout.nodes.every(node => node.width === 132)).toBe(true);
  expectOrthogonal(layout);
  expectClear(layout, { allowCrossings: true });
  expectSeparatedConnectors(layout);
  expect(computeDAGLayout(graph.nodes.slice().reverse(), graph.edges.slice().reverse())).toEqual(layout);

  const designerResilience = layout.edges.find(edge => edge.from === "Designer resilience" && edge.to === "Designer [2]")!;
  const startDesigner = layout.edges.find(edge => edge.from === "Start" && edge.to === "Designer [1]")!;
  for (const [li, a] of designerResilience.points.slice(0, -1).entries()) {
    const b = designerResilience.points[li + 1];
    for (const [ri, c] of startDesigner.points.slice(0, -1).entries()) {
      const d = startDesigner.points[ri + 1];
      if (a.x === b.x && c.x === d.x && a.x === c.x) {
        expect(collinearOverlapSpan(a, b, c, d), "Designer resilience->Designer [2] vs Start->Designer [1]").toBeLessThanOrEqual(0.5);
      }
    }
  }

  for (const name of [
    "Designer (quorum)", "Implementer (quorum)", "Reviewer (quorum)", "Auditor (quorum)",
    "Start", "Plan check", "Homelab gates", "Implementer [1]", "Implementer [2]",
  ]) {
    expectFacePitch(forwardFacePorts(layout, name, "in"), name + " incoming");
    expectFacePitch(forwardFacePorts(layout, name, "out"), name + " outgoing");
  }
});

it("Feature to VSIX no-overlap/16px-gap", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    expectOrthogonal(layout);
    expectClear(layout, { allowExpandedFeatureCrossings: true });
    expectSeparatedConnectors(layout);
    const startDesign = layout.edges.find(edge => edge.from === prefix + "Start" && edge.to === prefix + "Design 2")!;
    const fixPackage = layout.edges.find(edge => edge.from === prefix + "Fix Package 2" && edge.to === prefix + "Fix Package")!;
    for (const [si, a] of startDesign.points.slice(0, -1).entries()) {
      const b = startDesign.points[si + 1];
      for (const [fi, c] of fixPackage.points.slice(0, -1).entries()) {
        const d = fixPackage.points[fi + 1];
        expect(collinearOverlapSpan(a, b, c, d), prefix + "Start->Design 2 vs Fix Package 2->Fix Package").toBeLessThanOrEqual(0.5);
      }
    }
  }
});

it("Fix Package quorum port-gap", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = computeDAGLayout(graph.nodes, graph.edges);
    const quorum = forwardFacePorts(layout, prefix + "Fix Package", "in");
    expect(quorum, prefix + "Fix Package quorum incoming").toHaveLength(2);
    expectFacePitch(quorum, prefix + "Fix Package quorum incoming");
  }
});

it("keeps a shared endpoint from counting as a collinear overlap", () => {
  expect(collinearOverlapSpan({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 })).toBe(0);
  expect(collinearOverlapSpan({ x: 4, y: 0 }, { x: 4, y: 10 }, { x: 4, y: 6 }, { x: 4, y: 20 })).toBe(4);
});
