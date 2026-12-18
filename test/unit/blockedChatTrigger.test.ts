import { describe, expect, it } from "vitest";
import {
  blockedDedupKey,
  blockedTabTitle,
  BLOCKED_TAB_TITLE_MAX,
  buildInvestigatePrompt,
  detectBlockedTransitions,
  type BlockedGraphInput,
} from "../../src/services/blockedChatTrigger";

function graph(partial: Partial<BlockedGraphInput> & Pick<BlockedGraphInput, "id">): BlockedGraphInput {
  return {
    name: partial.name ?? partial.id,
    blocked: partial.blocked ?? false,
    blocker: partial.blocker,
    currentNode: partial.currentNode,
    currentSpec: partial.currentSpec,
    queueId: partial.queueId,
    queueName: partial.queueName,
    ...partial,
  };
}

describe("blockedDedupKey", () => {
  it("includes projectHash, graphId, and blockerText", () => {
    expect(blockedDedupKey("p", "g", "oops")).toBe("p\0g\0oops");
    expect(blockedDedupKey("p", "g", "")).toBe("p\0g\0");
  });

  it("different blockerText yields a new key while still blocked", () => {
    const a = blockedDedupKey("p", "g", "one");
    const b = blockedDedupKey("p", "g", "two");
    expect(a).not.toBe(b);
  });
});

describe("blockedTabTitle", () => {
  it("formats Blocked: {graphName}", () => {
    expect(blockedTabTitle("Feature to VSIX")).toBe("Blocked: Feature to VSIX");
  });

  it("truncates safely with ellipsis at ~48 chars", () => {
    const long = "A".repeat(80);
    const title = blockedTabTitle(long);
    expect(title.startsWith("Blocked: ")).toBe(true);
    expect(title.endsWith("…")).toBe(true);
    expect(title.length).toBe(BLOCKED_TAB_TITLE_MAX);
  });
});

describe("buildInvestigatePrompt", () => {
  it("interpolates all fields", () => {
    const prompt = buildInvestigatePrompt({
      graphName: "Feature to VSIX",
      graphId: "graph-1",
      workdir: "/home/tomas/code/canopy-ext",
      queueName: "Main",
      queueId: "queue-1",
      currentSpec: "FEAT-59",
      currentNode: "Implement [1]",
      blocker: "missing file",
    });
    expect(prompt).toContain("Graph `Feature to VSIX` (`graph-1`) is blocked.");
    expect(prompt).toContain("Workdir: /home/tomas/code/canopy-ext");
    expect(prompt).toContain("Queue: Main (queue-1)");
    expect(prompt).toContain("Current spec: FEAT-59");
    expect(prompt).toContain("Current node: Implement [1]");
    expect(prompt).toContain("Blocker: missing file");
    expect(prompt).toContain("Investigate this blocker using live Canopy graph/queue/spec state.");
    expect(prompt).toContain("graph_control continue");
    expect(prompt).toContain("Do not invent run IDs.");
  });

  it("omits empty Queue / Current spec / Current node / Blocker lines", () => {
    const prompt = buildInvestigatePrompt({
      graphName: "G",
      graphId: "id",
      workdir: "/w",
      queueName: "",
      queueId: null,
      currentSpec: "  ",
      currentNode: undefined,
      blocker: null,
    });
    expect(prompt).not.toMatch(/^Queue:/m);
    expect(prompt).not.toContain("Current spec:");
    expect(prompt).not.toContain("Current node:");
    expect(prompt).not.toContain("Blocker:");
    expect(prompt).toContain("Workdir: /w");
  });
});

describe("detectBlockedTransitions", () => {
  it("fires once on not-blocked → blocked", () => {
    const prev = new Map<string, boolean>([["g1", false]]);
    const fired = new Set<string>();
    const first = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", name: "G", blocked: true, blocker: "x" })],
      prev,
      fired,
    );
    expect(first).toHaveLength(1);
    expect(first[0].dedupKey).toBe(blockedDedupKey("ph", "g1", "x"));
    expect(fired.has(first[0].dedupKey)).toBe(true);

    const second = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", name: "G", blocked: true, blocker: "x" })],
      prev,
      fired,
    );
    expect(second).toHaveLength(0);
  });

  it("does not fire on steady blocked polls", () => {
    const prev = new Map<string, boolean>([["g1", true]]);
    const key = blockedDedupKey("ph", "g1", "x");
    const fired = new Set([key]);
    const edges = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", blocked: true, blocker: "x" })],
      prev,
      fired,
    );
    expect(edges).toHaveLength(0);
  });

  it("clears on unblock then fires again on re-block", () => {
    const prev = new Map<string, boolean>([["g1", true]]);
    const key = blockedDedupKey("ph", "g1", "x");
    const fired = new Set([key]);

    expect(
      detectBlockedTransitions(
        "ph",
        [graph({ id: "g1", blocked: false, blocker: "x" })],
        prev,
        fired,
      ),
    ).toHaveLength(0);
    expect(fired.has(key)).toBe(false);
    expect(prev.get("g1")).toBe(false);

    const again = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", blocked: true, blocker: "x" })],
      prev,
      fired,
    );
    expect(again).toHaveLength(1);
  });

  it("first-seen already blocked fires once then records", () => {
    const prev = new Map<string, boolean>();
    const fired = new Set<string>();
    const first = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", blocked: true, blocker: "offline" })],
      prev,
      fired,
    );
    expect(first).toHaveLength(1);
    expect(prev.get("g1")).toBe(true);

    const steady = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", blocked: true, blocker: "offline" })],
      prev,
      fired,
    );
    expect(steady).toHaveLength(0);
  });

  it("updates prev even when caller will suppress side effects", () => {
    const prev = new Map<string, boolean>();
    const fired = new Set<string>();
    const edges = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", blocked: true, blocker: "x" })],
      prev,
      fired,
    );
    expect(edges).toHaveLength(1);
    expect(prev.get("g1")).toBe(true);
    // Caller skips chat/toast when setting false; enabling later must not backfill.
    const afterEnable = detectBlockedTransitions(
      "ph",
      [graph({ id: "g1", blocked: true, blocker: "x" })],
      prev,
      fired,
    );
    expect(afterEnable).toHaveLength(0);
  });
});
