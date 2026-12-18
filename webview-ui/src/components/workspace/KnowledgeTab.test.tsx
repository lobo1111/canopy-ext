import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProjectKnowledgeSnapshot, ProjectOverviewSnapshot } from "@shared/protocol";
import { knowledgeState } from "../../App";
import { KnowledgeTab } from "./KnowledgeTab";

const rule = "Project conventions";
const open = (projectHash: string) => ({
  type: "projectOverview" as const,
  overview: { projectHash } as ProjectOverviewSnapshot,
});
const load = (projectHash: string, title?: string, error?: string) => ({
  type: "projectKnowledge" as const,
  knowledge: {
    projectHash, updatedAt: 1, error,
    entries: title ? [{ id: "1", title, body: "Saved body", tags: [], kind: "fact" }] : [],
  },
});
const render = (knowledge?: ProjectKnowledgeSnapshot) =>
  renderToStaticMarkup(<KnowledgeTab knowledge={knowledge} />);

describe("project knowledge", () => {
  it("renders saved entries and replaces them on refresh", () => {
    let state = knowledgeState({}, open("A"));
    expect(render(state.knowledge)).toContain("Loading knowledge…");
    state = knowledgeState(state, load("A", rule));
    expect(render(state.knowledge)).toContain(`<h3>${rule}</h3>`);
    expect(render(state.knowledge)).toContain("Saved body");
    state = knowledgeState(state, open("A"));
    expect(render(state.knowledge)).toContain(rule);
    state = knowledgeState(state, load("A", "Replacement"));
    expect(render(state.knowledge)).not.toContain(rule);
    expect(render(state.knowledge)).toContain("Replacement");
  });

  it("clears A on switch and ignores late replies from A", () => {
    let state = knowledgeState(knowledgeState({}, open("A")), load("A", rule));
    state = knowledgeState(state, open("B"));
    expect(state.knowledge).toBeUndefined();
    state = knowledgeState(state, load("B", "Only B"));
    state = knowledgeState(state, load("A", rule));
    expect(render(state.knowledge)).toContain("Only B");
    expect(render(state.knowledge)).not.toContain(rule);
  });

  it("shows a single alert without empty copy or count, then clears it on retry", () => {
    let state = knowledgeState(knowledgeState({}, open("A")), load("A", undefined, "Offline"));
    const html = render(state.knowledge);
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toContain("Failed to load knowledge: Offline");
    expect(html).not.toMatch(/0 entries|No project knowledge|No knowledge entries match/);
    expect(html).not.toMatch(/>Retry</);
    const withRetry = renderToStaticMarkup(
      <KnowledgeTab knowledge={state.knowledge} onRefresh={() => {}} />,
    );
    expect(withRetry.match(/role="alert"/g)).toHaveLength(1);
    expect(withRetry).toMatch(/Failed to load knowledge: Offline\s*<button[^>]*>Retry<\/button>/);
    state = knowledgeState(state, load("A"));
    expect(render(state.knowledge)).toContain("No project knowledge yet.");
    expect(render(state.knowledge)).not.toMatch(/role="alert"|No knowledge entries match/);
  });
});

it("keeps removal busy until the matching result and preserves the card on failure", () => {
  const request = { type: "removeKnowledgeEntry" as const, projectHash: "A", entryId: "1", requestId: "1" };
  const result = { ...request, type: "knowledgeRemovalResult" as const, status: "failed" as const };
  const loaded = knowledgeState(knowledgeState({}, open("A")), load("A", rule));
  const pending = knowledgeState(loaded, request);
  const html = renderToStaticMarkup(<KnowledgeTab knowledge={pending.knowledge} removals={pending.removals} />);
  expect(html).toContain(`aria-label="Remove ${rule}" aria-disabled="true"`);
  expect(knowledgeState(pending, { ...result, requestId: "old" })).toBe(pending);
  const switched = knowledgeState(pending, open("B"));
  expect(knowledgeState(switched, result)).toBe(switched);
  const failed = knowledgeState(pending, result);
  expect(failed.removals?.size).toBe(0);
  expect(render(failed.knowledge)).toContain(`aria-label="Remove ${rule}" aria-disabled="false"`);
  for (const snapshot of [undefined, load("A").knowledge, load("A", rule, "Offline").knowledge]) {
    expect(render(snapshot)).not.toContain("knowledge-remove");
  }
});
