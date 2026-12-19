import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GraphDagNode } from "@shared/protocol";
import { SelectedStepConfig } from "./RunProgress";

function render(node: GraphDagNode) {
  return renderToStaticMarkup(<SelectedStepConfig node={node} />);
}

it("shows join policy fields and omits missing rows", () => {
  const html = render({
    id: "join",
    label: "Wait",
    kind: "join",
    policy: "all",
    failFast: true,
    joinOutput: "collect",
  });
  expect(html).toContain("Policy");
  expect(html).toContain("all");
  expect(html).toContain("Fail fast");
  expect(html).toContain("true");
  expect(html).toContain("Output");
  expect(html).toContain("collect");
  expect(html).not.toContain("Min pass");
  expect(html).not.toContain("Approve");
  expect(html).not.toContain("Reject");
});

it("renders min pass 0 and fail fast false as present values", () => {
  const html = render({
    id: "join",
    label: "Wait",
    kind: "join",
    minPass: 0,
    failFast: false,
  });
  expect(html).toContain("Min pass");
  expect(html).toContain(">0<");
  expect(html).toContain("Fail fast");
  expect(html).toContain("false");
  expect(html).not.toContain("Policy");
});

it("lists router routes in daemon order and marks fallback", () => {
  const html = render({
    id: "router",
    label: "Choose",
    kind: "router",
    fanout: "one",
    decider: "agent",
    routes: [
      { label: "design" },
      { label: "ux", fallback: true },
    ],
  });
  expect(html).toContain("Fanout");
  expect(html).toContain("one");
  expect(html).toContain("Decider");
  expect(html).toContain("agent");
  expect(html).toContain("Routes");
  expect(html).toContain("design, ux (fallback)");
});

it("omits the list for quorum, agent, and empty router config", () => {
  expect(render({ id: "q", label: "Design (quorum)", kind: "quorum", policy: "all" })).toBe("");
  expect(render({ id: "a", label: "Start", kind: "agent" })).toBe("");
  expect(render({ id: "r", label: "Choose", kind: "router", routes: [] })).toBe("");
});
