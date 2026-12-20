import { buildGraphTopology } from "../../src/services/projectWorkspaceService";
import { it } from "vitest";
import { computeDAGLayout } from "../../webview-ui/src/components/workspace/dagLayout";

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

function manhattan(points: Array<{ x: number; y: number }>) {
  let n = 0;
  for (let i = 1; i < points.length; i++) n += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
  return n;
}

function onBox(node: { x: number; y: number; width: number; height: number }, p: { x: number; y: number }) {
  const onLeft = p.x === node.x && p.y >= node.y && p.y <= node.y + node.height;
  const onRight = p.x === node.x + node.width && p.y >= node.y && p.y <= node.y + node.height;
  const onTop = p.y === node.y && p.x >= node.x && p.x <= node.x + node.width;
  const onBottom = p.y === node.y + node.height && p.x >= node.x && p.x <= node.x + node.width;
  return onLeft || onRight || onTop || onBottom;
}

function report(name: string, graph: { nodes: Array<{ id: string; label: string }>; edges: Array<{ id: string; from: string; to: string; isBackEdge?: boolean }> }) {
  const started = performance.now();
  const layout = computeDAGLayout(graph.nodes, graph.edges);
  const ms = performance.now() - started;
  const byId = Object.fromEntries(layout.nodes.map(n => [n.id, n]));
  const ranks = new Map<number, string[]>();
  for (const n of layout.nodes.slice().sort((a, b) => a.layer - b.layer || a.x - b.x)) {
    const row = ranks.get(n.layer) ?? [];
    row.push(`${n.label}@${n.x},${n.y}`);
    ranks.set(n.layer, row);
  }
  const edges = layout.edges.map(e => ({
    id: `${e.from}->${e.to}`,
    back: e.isBackEdge,
    len: manhattan(e.points),
    pts: e.points.map(p => `[${p.x},${p.y}]`).join(" "),
    startOn: onBox(byId[e.from], e.points[0]),
    endOn: onBox(byId[e.to], e.points[e.points.length - 1]),
    n: e.points.length,
  })).sort((a, b) => b.len - a.len);
  const total = edges.reduce((s, e) => s + e.len, 0);
  console.log(`\n=== ${name} ${layout.width}x${layout.height} nodes=${layout.nodes.length} edges=${layout.edges.length} total=${total} ms=${ms.toFixed(1)}`);
  for (const n of layout.nodes) console.log(`  box ${n.label} ${n.x},${n.y} ${n.width}x${n.height} L${n.layer}`);
  for (const [layer, row] of [...ranks.entries()].sort((a, b) => a[0] - b[0])) {
    console.log(`  rank ${layer}: ${row.join(" | ")}`);
  }
  console.log("  longest:");
  for (const e of edges.slice(0, 14)) {
    console.log(`    ${e.len} ${e.back ? "R" : "F"} ${e.id} n=${e.n} startOn=${e.startOn} endOn=${e.endOn} ${e.pts}`);
  }
  const disconnected = edges.filter(e => !e.startOn || !e.endOn || e.n < 2);
  console.log("  disconnected:", disconnected.map(e => e.id + " " + e.pts).join(" ; ") || "none");
  const crosses: string[] = [];
  const overlaps: string[] = [];
  for (let i = 0; i < layout.edges.length; i++) {
    for (let j = i + 1; j < layout.edges.length; j++) {
      const left = layout.edges[i];
      const right = layout.edges[j];
      for (const [li, a] of left.points.slice(0, -1).entries()) {
        const b = left.points[li + 1];
        for (const [ri, c] of right.points.slice(0, -1).entries()) {
          const d = right.points[ri + 1];
          const hit = (["x", "y"] as const).every(k =>
            Math.max(a[k], b[k]) >= Math.min(c[k], d[k]) && Math.max(c[k], d[k]) >= Math.min(a[k], b[k]))
            && ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * ((b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x)) <= 0
            && ((d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x)) * ((d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x)) <= 0;
          if (hit) crosses.push(`${left.from}->${left.to} vs ${right.from}->${right.to}`);
          if (a.x === b.x && c.x === d.x && a.x === c.x) {
            const span = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
            if (span > 0.5) overlaps.push(`${left.from}->${left.to} vs ${right.from}->${right.to} ${span}`);
          }
          if (a.y === b.y && c.y === d.y && a.y === c.y) {
            const span = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
            if (span > 0.5) overlaps.push(`${left.from}->${left.to} vs ${right.from}->${right.to} ${span}`);
          }
        }
      }
    }
  }
  console.log("  crosses:", [...new Set(crosses)].join(" | ") || "none");
  console.log("  overlaps:", [...new Set(overlaps)].join(" | ") || "none");
  const bad = layout.edges.filter(e => e.points.some((p, i) => i > 0 && p.x !== e.points[i - 1].x && p.y !== e.points[i - 1].y));
  console.log("  nonortho:", bad.map(e => e.from + "->" + e.to + " " + e.points.map(p => `[${p.x},${p.y}]`).join(" ")).join(" ; ") || "none");
  for (const e of layout.edges.filter(edge => edge.isBackEdge)) {
    console.log(`  RET ${e.from}->${e.to} ${manhattan(e.points)} ${e.points.map(p => `[${p.x},${p.y}]`).join(" ")}`);
  }
  for (const e of layout.edges) {
    const id = e.from + "->" + e.to;
    if (/Fix Package|Implementer resilience|Review relay|Test->Land|Plan check->Implementer|Land->Package|Designer \(quorum\)|Plan check->Designer|Homelab gates->Implementer|Operator approval|Implementer \(quorum\)->Implementer resilience|Start->Designer/.test(id)) {
      console.log(`  KEY ${manhattan(e.points)} ${e.isBackEdge ? "R" : "F"} ${id} ${e.points.map(p => `[${p.x},${p.y}]`).join(" ")}`);
    }
  }
}

it("measure", () => {
  report("Feature", featureToVsixGraph());
  report("Homelab", homelabSpecLoopGraph());
  const cyclic = computeDAGLayout(
    [{ id: "dev", label: "Dev" }, { id: "unit", label: "Unit" }, { id: "review", label: "Review" }],
    [
      { id: "1", from: "dev", to: "unit" },
      { id: "2", from: "unit", to: "review" },
      { id: "3", from: "unit", to: "dev", isBackEdge: true },
      { id: "4", from: "review", to: "dev", isBackEdge: true },
    ],
  );
  console.log("\n=== cyclic", cyclic.nodes.map(n => `${n.id}:${n.layer}@${n.x},${n.y}`).join(" "));
  for (const e of cyclic.edges) console.log(" ", e.from, "->", e.to, e.points.map(p => `[${p.x},${p.y}]`).join(" "));
});
