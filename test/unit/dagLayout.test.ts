import { buildGraphTopology } from "../../src/services/projectWorkspaceService";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  classifyGroupEdge,
  computeDAGLayout,
  dagLayoutMemoKey,
  groupPaintId,
  pointsToPath,
} from "../../webview-ui/src/components/workspace/dagLayout";

function featureToVsixGraph(prefix = "") {
  const id = (name: string) => prefix + name;
  const nodes = [
    ["Start", "agent"],
    ["Design [1]", "agent"],
    ["Design [2]", "agent"],
    ["Design (quorum)", "quorum"],
    ["UX UI [1]", "agent"],
    ["UX UI [2]", "agent"],
    ["UX UI (quorum)", "quorum"],
    ["Implement [1]", "agent"],
    ["Implement [2]", "agent"],
    ["Implement (quorum)", "quorum"],
    ["Test", "check"],
    ["Land", "agent"],
    ["Package", "check"],
    ["Install", "agent"],
    ["Fix Package [1]", "agent"],
    ["Fix Package [2]", "agent"],
    ["Fix Package (quorum)", "quorum"],
  ] as const;
  const link = (from: string, to: string, condition = "always") => ({
    id: prefix + from + "->" + to, from_node: id(from), to_node: id(to), condition,
  });
  const ensemble = (name: string) => ({
    id: prefix + name,
    name,
    kind: "cascade",
    join_node_id: id(name + " (quorum)"),
    members: [
      { node_id: id(name + " [1]"), position: 0 },
      { node_id: id(name + " [2]"), position: 1 },
    ],
  });
  return buildGraphTopology("project", {
    id: "g", name: "Feature to VSIX", status: "running", created_at: "", queue: { name: "q" },
    nodes: nodes.map(([name, kind], position) => ({
      id: id(name), name: id(name), position, kind, config: {},
    })),
    edges: [
      link("Start", "Design [1]", "pass"),
      link("Start", "Design [2]", "pass"),
      link("Design [1]", "Design (quorum)"),
      link("Design [2]", "Design (quorum)"),
      link("Design (quorum)", "UX UI [1]", "pass"),
      link("Design (quorum)", "UX UI [2]", "pass"),
      link("UX UI [1]", "UX UI (quorum)"),
      link("UX UI [2]", "UX UI (quorum)"),
      link("UX UI (quorum)", "Implement [1]", "pass"),
      link("UX UI (quorum)", "Implement [2]", "pass"),
      link("Implement [1]", "Implement (quorum)"),
      link("Implement [2]", "Implement (quorum)"),
      link("Implement (quorum)", "Test", "pass"),
      link("Test", "Land", "pass"),
      link("Land", "Package", "pass"),
      link("Package", "Install", "pass"),
      link("Fix Package [1]", "Fix Package (quorum)"),
      link("Fix Package [2]", "Fix Package (quorum)"),
      link("Fix Package (quorum)", "Package", "pass"),
      link("Test", "Implement [1]", "fail"),
      link("Test", "Implement [2]", "fail"),
      link("Package", "Fix Package [1]", "fail"),
      link("Package", "Fix Package [2]", "fail"),
    ],
    ensembles: ["Design", "UX UI", "Implement", "Fix Package"].map(ensemble),
  }, [], 0);
}

function layoutGraph(graph: ReturnType<typeof featureToVsixGraph> | ReturnType<typeof homelabSpecLoopGraph>) {
  return computeDAGLayout(graph.nodes, graph.edges, "groups" in graph ? graph.groups ?? [] : []);
}

it("lays out Feature to VSIX in at most 100ms", () => {
  const graph = featureToVsixGraph();
  const started = performance.now();
  layoutGraph(graph);
  const ms = performance.now() - started;
  console.info("Feature to VSIX layout ms", ms);
  expect(ms).toBeLessThanOrEqual(100);

  const live = featureToVsixGraph("n-");
  const liveStarted = performance.now();
  layoutGraph(live);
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
    if (!edge.isBackEdge && prev.x === last.x) {
      expect(last.y - prev.y).toBeGreaterThanOrEqual(16);
    } else if (!edge.isBackEdge) {
      expect(prev.y).toBe(last.y);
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

type Layout = ReturnType<typeof computeDAGLayout>;

function lengthOf({ points }: Layout["edges"][number]) {
  return points.slice(1).reduce((sum, p, i) =>
    sum + Math.abs(p.x - points[i].x) + Math.abs(p.y - points[i].y), 0);
}

function layoutBox(layout: Layout, id: string) {
  return layout.nodes.find(node => node.id === id)
    ?? layout.groups.find(group => groupPaintId(group.id) === id || group.id === id);
}

function expectConnected(layout: Layout) {
  const faces = new Map<string, number[]>();
  for (const edge of layout.edges) {
    for (const end of ["from", "to"] as const) {
      const node = layoutBox(layout, edge[end])!;
      const point = edge.points[end === "from" ? 0 : edge.points.length - 1];
      expect(insideBox(node, point), edge.id + end).toBe(true);
      const side = edge.isBackEdge || onSideFace(node, point);
      const key = ("id" in node ? node.id : edge[end]) + ":" + (side ? point.x : end);
      const offsets = faces.get(key) ?? [];
      offsets.push(side ? point.y - node.y - node.height / 2 : point.x - node.x - node.width / 2);
      faces.set(key, offsets);
      expect(side ? onSideFace(node, point)
        : point.y === node.y + (end === "from" ? node.height : 0), edge.id + end).toBe(true);
    }
  }
  for (const [face, offsets] of faces) {
    if (offsets.length === 1) expect(offsets[0], face).toBe(0);
    else expectFacePitch(offsets.sort((a, b) => a - b), face);
  }
}

function expectShortArrows(layout: Layout, limit: number, prefix = "") {
  const nodes = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
  expect(layout.nodes.filter(n => n.layer === 0).map(n => n.id)).toEqual([prefix + "Start"]);
  expect(layout.edges.reduce((sum, edge) => sum + lengthOf(edge), 0)).toBeLessThan(limit);
  for (const edge of layout.edges) {
    if (edge.internal) continue;
    const source = layoutBox(layout, edge.from)!, target = layoutBox(layout, edge.to)!;
    if (!edge.isBackEdge) {
      expect(source.layer ?? 0, edge.id).toBeLessThanOrEqual(target.layer ?? 0);
      continue;
    }
    for (const point of edge.points) {
      expect(point.y, edge.id).toBeGreaterThanOrEqual(Math.min(source.y, target.y) - 32);
      expect(point.y, edge.id).toBeLessThanOrEqual(Math.max(source.y + source.height, target.y + target.height) + 32);
    }
  }
  return {
    rank: (id: string) => nodes[prefix + id]?.layer
      ?? layout.groups.find(group => group.id === prefix + id || group.name === id)!.layer!,
    length: (from: string, to: string) => lengthOf(layout.edges.find(e =>
      e.from === prefix + from && e.to === prefix + to)!),
  };
}

it("Feature to VSIX short arrows keep Package and Test retries local with either prefix", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = layoutGraph(graph);
    expect(layout.groups.map(group => group.title).sort()).toEqual([
      "Design · cascade", "Fix Package · cascade", "Implement · cascade", "UX UI · cascade",
    ]);
    expectConnected(layout);
    const implement = layout.edges.find(e => e.from === groupPaintId(prefix + "Implement") && e.to === prefix + "Test")!;
    expect(ninetyDegreeTurns(implement.points)).toBeLessThanOrEqual(4);
    const { rank } = expectShortArrows(layout, 5300, prefix);
    expect(rank("Start")).toBe(0);
    expect(rank("Design [1]")).toBeLessThan(rank("Test"));
    expect(layout.groups.find(group => group.id === prefix + "Fix Package")!.layer)
      .toBe(layout.nodes.find(node => node.id === prefix + "Package")!.layer);
    const retry = layout.edges.find(e => e.from === prefix + "Package" && e.to === groupPaintId(prefix + "Fix Package"))!;
    expect(lengthOf(retry)).toBeLessThanOrEqual(320);
    const leave = layout.edges.find(e => e.from === groupPaintId(prefix + "Fix Package") && e.to === prefix + "Package")!;
    expect(lengthOf(leave)).toBeLessThanOrEqual(320);
    const fail = layout.edges.find(e => e.from === prefix + "Test" && e.to === groupPaintId(prefix + "Implement"))!;
    expect(lengthOf(fail)).toBeLessThanOrEqual(320);
    for (const edge of layout.edges.filter(e => e.isBackEdge)) {
      expect(ninetyDegreeTurns(edge.points)).toBeLessThanOrEqual(4);
    }
    expect(computeDAGLayout(graph.nodes.reverse(), graph.edges.reverse(), graph.groups)).toEqual(layout);
  }
});

it("Homelab Spec Loop short arrows keep resilience and relay feeds adjacent", () => {
  const graph = homelabSpecLoopGraph();
  const layout = layoutGraph(graph);
  const { rank } = expectShortArrows(layout, 8650);
  expect(rank("Designer resilience")).toBe(rank("Designer [1]") - 1);
  expect(layout.edges.filter(edge => edge.from === "Plan check" && edge.to === groupPaintId("Designer"))).toHaveLength(1);
  expect(layout.nodes.some(node => node.id === "Designer resilience")).toBe(true);
  for (const from of ["Implementer resilience", "Review relay"]) {
    expect(rank(from)).toBe(rank("Implementer [1]") - 1);
    const feed = layout.edges.find(edge => edge.from === from && edge.to === groupPaintId("Implementer"))!;
    expect(lengthOf(feed)).toBeLessThanOrEqual(200);
  }
  const relay = layout.edges.find(edge => edge.from === groupPaintId("Reviewer") && edge.to === "Review relay")!;
  expect(lengthOf(relay)).toBeLessThan(700);
});

it("Homelab Spec Loop connected endpoints include all four formerly truncated retries", () => {
  const graph = homelabSpecLoopGraph();
  const layout = layoutGraph(graph);
  expect(layout.nodes.map(node => node.id).sort()).toEqual(graph.nodes.map(node => node.id).sort());
  expectConnected(layout);
});

it("keeps Test to Implement group retry inside the Implement-to-Test span", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = layoutGraph(graph);
    const implement = layout.groups.find(group => group.id === prefix + "Implement")!;
    const test = layout.nodes.find(node => node.id === prefix + "Test")!;
    const retry = layout.edges.find(edge => edge.from === prefix + "Test" && edge.to === groupPaintId(prefix + "Implement"))!;
    const yMin = implement.y - 32;
    const yMax = test.y + test.height + 32;
    expect(retry.points.every(point => point.y >= yMin && point.y <= yMax), prefix + "Test->Implement group span").toBe(true);
    expect(ninetyDegreeTurns(retry.points), prefix + "Test->Implement group turns").toBeLessThanOrEqual(4);
    expect(retry.points.some(point => point.y === 114), prefix + "Test->Implement group climb").toBe(false);
    expect(layout.edges.filter(edge => edge.from === prefix + "Test" && edge.to === prefix + "Implement [1]")).toHaveLength(0);
    expect(layout.edges.filter(edge => edge.from === prefix + "Test" && edge.to === prefix + "Implement [2]")).toHaveLength(0);
  }
});

it("draws one Start arrow into the Design group", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = layoutGraph(graph);
    const starts = layout.edges.filter(edge => edge.from === prefix + "Start");
    expect(starts).toHaveLength(1);
    expect(starts[0].to).toBe(groupPaintId(prefix + "Design"));
    expect(layout.edges.filter(edge => edge.from === prefix + "Start" && edge.to === prefix + "Design [1]")).toHaveLength(0);
    expect(layout.edges.filter(edge => edge.from === prefix + "Start" && edge.to === prefix + "Design [2]")).toHaveLength(0);
    expect(starts[0].points).toHaveLength(2);
    expect(starts[0].points[0].x).toBe(starts[0].points[1].x);
  }
});

it("centers side ports on the expanded Feature to VSIX fixture", () => {
  const graph = featureToVsixGraph();
  const layout = layoutGraph(graph);
  const backs = layout.edges.filter(edge => edge.isBackEdge);
  expect(backs).toHaveLength(2);
  const sideEdges = layout.edges.filter(edge => {
    const start = edge.points[0];
    const end = edge.points[edge.points.length - 1];
    const source = layoutBox(layout, edge.from)!;
    const target = layoutBox(layout, edge.to)!;
    return onSideFace(source, start) && onSideFace(target, end);
  });
  expect(sideEdges.length).toBeGreaterThanOrEqual(2);
  const faceCount = new Map<string, number>();
  const faceOffsets = new Map<string, number[]>();
  for (const edge of sideEdges) {
    const start = edge.points[0];
    const end = edge.points[edge.points.length - 1];
    const source = layoutBox(layout, edge.from)!;
    const target = layoutBox(layout, edge.to)!;
    expect(onSideFace(source, start), edge.id + " start").toBe(true);
    expect(onSideFace(target, end), edge.id + " end").toBe(true);
    expect(start.y).toBeGreaterThanOrEqual(source.y + 4);
    expect(start.y).toBeLessThanOrEqual(source.y + source.height - 4);
    expect(end.y).toBeGreaterThanOrEqual(target.y + 4);
    expect(end.y).toBeLessThanOrEqual(target.y + target.height - 4);
    const startSide = start.x === source.x ? "L" : "R";
    const endSide = end.x === target.x ? "L" : "R";
    const startKey = source.id + startSide;
    const endKey = target.id + endSide;
    faceCount.set(startKey, (faceCount.get(startKey) ?? 0) + 1);
    faceCount.set(endKey, (faceCount.get(endKey) ?? 0) + 1);
    const startOffsets = faceOffsets.get(startKey) ?? [];
    startOffsets.push(start.y - source.y - source.height / 2);
    faceOffsets.set(startKey, startOffsets);
    const endOffsets = faceOffsets.get(endKey) ?? [];
    endOffsets.push(end.y - target.y - target.height / 2);
    faceOffsets.set(endKey, endOffsets);
  }
  for (const edge of sideEdges) {
    const start = edge.points[0];
    const end = edge.points[edge.points.length - 1];
    const source = layoutBox(layout, edge.from)!;
    const target = layoutBox(layout, edge.to)!;
    const startSide = start.x === source.x ? "L" : "R";
    const endSide = end.x === target.x ? "L" : "R";
    if (faceCount.get(source.id + startSide) === 1) {
      expect(Math.abs(start.y - (source.y + source.height / 2)), edge.id + " start center").toBeLessThanOrEqual(1);
    }
    if (faceCount.get(target.id + endSide) === 1) {
      expect(Math.abs(end.y - (target.y + target.height / 2)), edge.id + " end center").toBeLessThanOrEqual(1);
    }
  }
  for (const [face, offsets] of faceOffsets) {
    if (offsets.length > 1) expectFacePitch(offsets.sort((a, b) => a - b), face);
  }
});

it("keeps Package to Fix Package group endpoints on both boxes", () => {
  const graph = featureToVsixGraph();
  const layout = layoutGraph(graph);
  const pack = layout.nodes.find(node => node.id === "Package")!;
  const group = layout.groups.find(item => item.id === "Fix Package")!;
  const retry = layout.edges.find(edge => edge.from === "Package" && edge.to === groupPaintId("Fix Package"))!;
  const start = retry.points[0];
  const end = retry.points[retry.points.length - 1];
  expect(insideBox(pack, start)).toBe(true);
  expect(insideBox(group, end)).toBe(true);
  expect(onSideFace(pack, start)).toBe(true);
  expect(onSideFace(group, end)).toBe(true);
});

it("caps skip-rank turns through the Designer resilience rank", () => {
  const graph = homelabSpecLoopGraph();
  const layout = layoutGraph(graph);
  const skipped = layout.nodes.find(n => n.id === "Designer resilience")!;
  const skips = layout.edges.filter(e => e.from === "Start");
  expect(skips).toHaveLength(1);
  expect(skips[0].to).toBe(groupPaintId("Designer"));
  for (const edge of skips) {
    expect(edge.points.length).toBeLessThanOrEqual(6);
    expect(ninetyDegreeTurns(edge.points)).toBeLessThanOrEqual(4);
    const corridors = edge.points.slice(1).filter((p, i) =>
      p.x === edge.points[i].x && edge.points[i].y < skipped.y && p.y > skipped.y + skipped.height);
    expect(corridors.length).toBeLessThanOrEqual(1);
  }
});

it("connects a retry-only sink directly across the gap beside its source", () => {
  const nodes = ["Start", "Check", "Repair"].map(id => ({ id, label: id }));
  const edges = [
    { id: "run", from: "Start", to: "Check" },
    { id: "retry", from: "Check", to: "Repair", isBackEdge: true },
  ];
  const layout = computeDAGLayout(nodes, edges);
  expect(layout.nodes.filter(n => n.layer === 1)).toHaveLength(2);
  expect(layout.edges.find(e => e.id === "retry")!.points).toHaveLength(2);
  expectConnected(layout);
  expectOrthogonal(layout);
  expectClear(layout);
});

it("propagates a late retry rank through a recovery chain without a forward join", () => {
  const nodes = ["Start", "Build", "Check", "Repair", "Exit"].map(id => ({ id, label: id }));
  const edges = [
    { id: "build", from: "Start", to: "Build" },
    { id: "check", from: "Build", to: "Check" },
    { id: "retry", from: "Check", to: "Repair", isBackEdge: true },
    { id: "exit", from: "Repair", to: "Exit" },
  ];
  const layout = computeDAGLayout(nodes, edges);
  expect(layout.nodes.find(n => n.id === "Repair")!.layer).toBe(2);
  expect(layout.nodes.find(n => n.id === "Exit")!.layer).toBe(3);
  expectConnected(layout);
  expectOrthogonal(layout);
  expectClear(layout);
});

it("keeps a rootless retry component ranked alongside an unrelated true root", () => {
  const nodes = ["Start", "Work", "Check"].map(id => ({ id, label: id }));
  const layout = computeDAGLayout(nodes, [
    { id: "run", from: "Work", to: "Check" },
    { id: "retry", from: "Check", to: "Work", isBackEdge: true },
  ]);
  expect(layout.nodes.find(n => n.id === "Work")!.layer).toBe(0);
  expect(layout.nodes.find(n => n.id === "Check")!.layer).toBe(1);
  expectConnected(layout);
  expectOrthogonal(layout);
  expectClear(layout);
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
  const bare = id.startsWith("n-") ? id.slice(2) : id;
  return bare.startsWith("ensemble:") ? bare.slice("ensemble:".length) : bare;
}

function edgeEnds(layout: ReturnType<typeof computeDAGLayout>, id: string) {
  const edge = layout.edges.find(item => item.id === id)!;
  return { from: nodeKey(edge.from), to: nodeKey(edge.to) };
}

// Interleaved loop endpoints and the complete three-parent/two-child
// fan-out require perpendicular crossings on separate pitched tracks.
const pitchedPairs = new Set([
  "Land->Package | Package->Fix Package",
  "Designer->Designer resilience | Plan check->Designer",
  "Designer->Designer resilience | Start->Designer",
  "Start->Designer | Designer->Designer resilience",
  "Operator approval->Implementer | Reviewer->Review relay",
  "Fix Package->Package | Land->Package",
  "Homelab gates->Implementer [1] | Implementer (quorum)->Implementer resilience",
  "Implementer (quorum)->Implementer resilience | Operator approval->Implementer [1]",
  "Implementer resilience->Implementer [2] | Plan check->Implementer [1]",
  "Implementer resilience->Implementer [2] | Review relay->Implementer [1]",
  "Operator approval->Implementer [2] | Reviewer (quorum)->Review relay",
  "Plan check->Implementer [2] | Review relay->Implementer [1]",
]);

function expectClear(
  layout: ReturnType<typeof computeDAGLayout>,
  options?: { pitched?: boolean },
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
        expect(a.x === b.x, id + " vs " + other).not.toBe(c.x === d.x);
        const pair = [edgeEnds(layout, id), edgeEnds(layout, other)]
          .map(e => e.from + "->" + e.to).sort().join(" | ");
        expect(options?.pitched && pitchedPairs.has(pair), pair).toBe(true);
      }
      segments.push([a, b, id]);
      const edge = layout.edges.find(item => item.id === id)!;
      for (const node of layout.nodes) {
        if (node.id === edge.from || node.id === edge.to) continue;
        const inEndpointGroup = layout.groups.some(group =>
          (groupPaintId(group.id) === edge.from || groupPaintId(group.id) === edge.to)
          && node.x >= group.x && node.x + node.width <= group.x + group.width
          && node.y >= group.y && node.y + node.height <= group.y + group.height);
        if (inEndpointGroup) continue;
        const { x, y, width, height } = node;
        const through = a.x === b.x
          ? a.x >= x && a.x <= x + width && projectionOverlap(a.y, b.y, y, y + height) > 0
          : a.y >= y && a.y <= y + height && projectionOverlap(a.x, b.x, x, x + width) > 0;
        expect(through, id + " crosses or follows " + node.id).toBe(false);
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

it("documents the short-arrow sentence and local retry arrows under Inspect a step", () => {
  const docs = readFileSync("doc/graph.md", "utf8");
  const inspect = docs.split("## Inspect a step")[1]?.split("## ")[0] ?? "";
  expect(inspect).toContain("Graph DAG connectors leave and enter nodes at the face center");
  expect(inspect).toContain("Retry arrows stay beside the steps they connect");
  expect(inspect).toContain("Visualization always scales the DAG to fit the canvas");
  expect(inspect).toContain("Visualization places nodes to keep arrows short");
  expect(inspect).not.toContain("retry targets sit on the outside of a multi-step rank");
  expect(inspect).toContain("retries do not wrap around unrelated ranks");
  expect(inspect).toContain("Distinct arrows stay visually separate");
  expect(inspect).toContain("neighboring connectors keep a 16px pitch");
  expect(inspect).toContain("arrowheads on the same face do not overlap");
  expect(inspect).toContain("Visualization draws each ensemble as one bordered group");
  expect(inspect).toContain("keeps members and the quorum selectable inside the group");
  expect(inspect).toContain("draws arrows that enter or leave the ensemble to that group");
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
  const ensemble = (name: string) => ({
    id: name,
    name,
    kind: "round_robin",
    joinNodeId: name + " (quorum)",
    memberNodeIds: [name + " [1]", name + " [2]"],
  });
  return {
    nodes: names.map(id => ({ id, label: id })),
    edges: pairs.map(([from, to, condition]) => ({
      id: from + "->" + to,
      from,
      to,
      isBackEdge: condition === "fail",
      condition,
    })),
    groups: ["Designer", "Implementer", "Reviewer", "Auditor"].map(ensemble),
  };
}

it("Homelab Spec Loop no-overlap/16px-gap", () => {
  const graph = homelabSpecLoopGraph();
  const started = performance.now();
  const layout = layoutGraph(graph);
  const ms = performance.now() - started;
  console.info("Homelab Spec Loop layout ms", ms);
  expect(ms).toBeLessThan(1000);
  expect(layout.nodes.every(node => node.width === 132)).toBe(true);
  expectOrthogonal(layout);
  expectClear(layout, { pitched: true });
  expectSeparatedConnectors(layout);
  expect(computeDAGLayout(graph.nodes.slice().reverse(), graph.edges.slice().reverse(), graph.groups)).toEqual(layout);

  const designerResilience = layout.edges.find(edge => edge.from === "Designer resilience" && edge.to === groupPaintId("Designer"))!;
  const startDesigner = layout.edges.find(edge => edge.from === "Start" && edge.to === groupPaintId("Designer"))!;
  expect(layout.edges.filter(edge => edge.from === "Start" && edge.to === "Designer [1]")).toHaveLength(0);
  for (const [li, a] of designerResilience.points.slice(0, -1).entries()) {
    const b = designerResilience.points[li + 1];
    for (const [ri, c] of startDesigner.points.slice(0, -1).entries()) {
      const d = startDesigner.points[ri + 1];
      if (a.x === b.x && c.x === d.x && a.x === c.x) {
        expect(collinearOverlapSpan(a, b, c, d), "Designer resilience->Designer group vs Start->Designer group").toBeLessThanOrEqual(0.5);
      }
    }
  }

  for (const name of [
    "Designer (quorum)", "Implementer (quorum)", "Reviewer (quorum)", "Auditor (quorum)",
    "Start", "Plan check", "Homelab gates",
  ]) {
    expectFacePitch(forwardFacePorts(layout, name, "in"), name + " incoming");
    expectFacePitch(forwardFacePorts(layout, name, "out"), name + " outgoing");
  }
});

it("Feature to VSIX no-overlap/16px-gap", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = layoutGraph(graph);
    expectOrthogonal(layout);
    expectClear(layout, { pitched: true });
    expectSeparatedConnectors(layout);
    const startDesign = layout.edges.find(edge => edge.from === prefix + "Start" && edge.to === groupPaintId(prefix + "Design"))!;
    const fixPackage = layout.edges.find(edge => edge.from === prefix + "Fix Package [2]" && edge.to === prefix + "Fix Package (quorum)")!;
    for (const [si, a] of startDesign.points.slice(0, -1).entries()) {
      const b = startDesign.points[si + 1];
      for (const [fi, c] of fixPackage.points.slice(0, -1).entries()) {
        const d = fixPackage.points[fi + 1];
        expect(collinearOverlapSpan(a, b, c, d), prefix + "Start->Design group vs Fix Package [2]->quorum").toBeLessThanOrEqual(0.5);
      }
    }
  }
});

it("Fix Package quorum port-gap", () => {
  for (const prefix of ["", "n-"]) {
    const graph = featureToVsixGraph(prefix);
    const layout = layoutGraph(graph);
    const quorum = forwardFacePorts(layout, prefix + "Fix Package (quorum)", "in");
    expect(quorum, prefix + "Fix Package quorum incoming").toHaveLength(2);
    expectFacePitch(quorum, prefix + "Fix Package quorum incoming");
  }
});

it("keeps a shared endpoint from counting as a collinear overlap", () => {
  expect(collinearOverlapSpan({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 })).toBe(0);
  expect(collinearOverlapSpan({ x: 4, y: 0 }, { x: 4, y: 10 }, { x: 4, y: 6 }, { x: 4, y: 20 })).toBe(4);
});

it("classifies Feature ensemble edges and collapses enter/leave arrows", () => {
  const graph = featureToVsixGraph();
  const groups = graph.groups ?? [];
  expect(classifyGroupEdge({ from: "Design [1]", to: "Design (quorum)" }, groups)).toBe("internal");
  expect(classifyGroupEdge({ from: "Start", to: "Design [1]" }, groups)).toBe("external-enter");
  expect(classifyGroupEdge({ from: "Implement (quorum)", to: "Test" }, groups)).toBe("external-leave");
  expect(classifyGroupEdge({ from: "Design (quorum)", to: "UX UI [1]" }, groups)).toBe("group-to-group");
  expect(classifyGroupEdge({ from: "Test", to: "Land" }, groups)).toBe("ungrouped");
  const layout = layoutGraph(graph);
  expect(layout.edges.filter(edge => edge.from === "Start" && edge.to === groupPaintId("Design") && !edge.isBackEdge)).toHaveLength(1);
  expect(layout.edges.filter(edge => edge.from === groupPaintId("Design") && edge.to === groupPaintId("UX UI"))).toHaveLength(1);
  expect(layout.edges.filter(edge => edge.from === "Test" && edge.to === groupPaintId("Implement") && edge.isBackEdge)).toHaveLength(1);
  expect(layout.edges.filter(edge => edge.from === "Package" && edge.to === groupPaintId("Fix Package") && edge.isBackEdge)).toHaveLength(1);
  expect(layout.edges.filter(edge => edge.internal && edge.from === "Design [1]" && edge.to === "Design (quorum)")).toHaveLength(1);
  expect(layout.edges.filter(edge => edge.internal && edge.from === "Design [2]" && edge.to === "Design (quorum)")).toHaveLength(1);
  for (const group of layout.groups) {
    const inner = layout.nodes.filter(node =>
      node.x >= group.x && node.x + node.width <= group.x + group.width
      && node.y >= group.y && node.y + node.height <= group.y + group.height);
    expect(inner.length).toBeGreaterThan(0);
    for (const node of inner) {
      expect(node.x - group.x).toBeGreaterThanOrEqual(16);
      expect(group.x + group.width - (node.x + node.width)).toBeGreaterThanOrEqual(16);
      expect(group.y + group.height - (node.y + node.height)).toBeGreaterThanOrEqual(16);
      expect(node.y - group.y).toBeGreaterThanOrEqual(36);
      expect(node.width).toBe(132);
      expect(node.height).toBe(38);
    }
  }
});

it("keeps dagLayoutMemoKey stable for status and changes it for membership", () => {
  const graph = featureToVsixGraph();
  const base = dagLayoutMemoKey(graph);
  expect(dagLayoutMemoKey({
    ...graph,
    nodes: graph.nodes.map(node => ({ ...node, lastStatus: "passed" })),
  })).toBe(base);
  expect(dagLayoutMemoKey({
    ...graph,
    groups: (graph.groups ?? []).map(group => group.id === "Design"
      ? { ...group, memberNodeIds: [...group.memberNodeIds, "extra"] }
      : group),
  })).not.toBe(base);
  expect(dagLayoutMemoKey({
    ...graph,
    groups: (graph.groups ?? []).map(group => group.id === "Design"
      ? { ...group, joinNodeId: "other" }
      : group),
  })).not.toBe(base);
});

it("paints a 3.2-shaped payload as a flat DAG", () => {
  const layout = computeDAGLayout(
    [
      { id: "start", label: "Start" },
      { id: "check", label: "Check" },
      { id: "join", label: "Design (quorum)" },
    ],
    [
      { id: "e1", from: "start", to: "check" },
      { id: "e2", from: "check", to: "join" },
    ],
  );
  expect(layout.groups).toEqual([]);
  expect(layout.nodes).toHaveLength(3);
  expect(layout.edges).toHaveLength(2);
});
