import { it } from "vitest";
import { computeDAGLayout } from "../../webview-ui/src/components/workspace/dagLayout";

it("debug", () => {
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
  const layout = computeDAGLayout(
    names.map(id => ({ id, label: id })),
    pairs.map(([from, to, condition]) => ({ id: from + "->" + to, from, to, isBackEdge: condition === "fail" })),
  );
  const segs: Array<{a:{x:number;y:number};b:{x:number;y:number};id:string}> = [];
  for (const e of layout.edges) {
    for (let i = 0; i < e.points.length - 1; i++) segs.push({ a: e.points[i], b: e.points[i+1], id: e.id });
  }
  function overlap(a1:number,a2:number,b1:number,b2:number){return Math.min(Math.max(a1,a2),Math.max(b1,b2))-Math.max(Math.min(a1,a2),Math.min(b1,b2));}
  for (let i = 0; i < segs.length; i++) {
    for (let j = i+1; j < segs.length; j++) {
      const A = segs[i], B = segs[j];
      if (A.id === B.id) continue;
      if (A.a.x === A.b.x && B.a.x === B.b.x && A.a.x === B.a.x) {
        const span = overlap(A.a.y, A.b.y, B.a.y, B.b.y);
        if (span > 0.5) console.log("V", A.id, `[${A.a.x},${A.a.y}]-[${A.b.x},${A.b.y}]`, B.id, `[${B.a.x},${B.a.y}]-[${B.b.x},${B.b.y}]`, span);
      }
    }
  }
  for (const e of layout.edges.filter(x => x.isBackEdge)) {
    console.log(e.id, e.points.map(p => p.x+","+p.y).join(" "));
  }
});
