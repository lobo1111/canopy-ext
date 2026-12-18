import { describe, expect, it } from "vitest";
import {
  createEmptyPrior,
  detectItemLifecycleTransitions,
  featureLabelForSpec,
  lifecycleDedupKey,
  type LifecycleGraph,
  type LifecycleMember,
  type LifecycleSnapshot,
  type LifecycleSpec,
} from "../../src/services/itemLifecycleNotify";

function member(
  partial: Partial<LifecycleMember> & Pick<LifecycleMember, "id">,
): LifecycleMember {
  return {
    name: partial.name ?? partial.id,
    status: partial.status ?? "pending",
    ...partial,
  };
}

function graph(
  partial: Partial<LifecycleGraph> & Pick<LifecycleGraph, "id">,
): LifecycleGraph {
  return {
    name: partial.name ?? partial.id,
    status: partial.status ?? "idle",
    blocked: partial.blocked ?? false,
    queueId: partial.queueId,
    currentSpec: partial.currentSpec,
    ...partial,
  };
}

function spec(
  partial: Partial<LifecycleSpec> & Pick<LifecycleSpec, "id" | "name">,
): LifecycleSpec {
  return {
    status: partial.status ?? "pending",
    code: partial.code,
    ...partial,
  };
}

function snapshot(partial: {
  graphs?: LifecycleGraph[];
  specs?: LifecycleSpec[];
  membersByQueue?: Record<string, LifecycleMember[]>;
}): LifecycleSnapshot {
  const membersByQueue = new Map<string, LifecycleMember[]>();
  for (const [id, rows] of Object.entries(partial.membersByQueue ?? {})) {
    membersByQueue.set(id, rows);
  }
  return {
    graphs: partial.graphs ?? [],
    specs: partial.specs ?? [],
    membersByQueue,
  };
}

describe("lifecycleDedupKey", () => {
  it("includes projectHash, specId, and kind", () => {
    expect(lifecycleDedupKey("p", "s", "working")).toBe("p\0s\0working");
  });
});

describe("featureLabelForSpec", () => {
  it("uses code + name when code present", () => {
    expect(
      featureLabelForSpec(
        "s1",
        [spec({ id: "s1", code: "FEAT-69", name: "Lifecycle" })],
        [],
      ),
    ).toBe("FEAT-69 Lifecycle");
  });

  it("uses name only when code absent; never invents a code", () => {
    expect(
      featureLabelForSpec("s1", [spec({ id: "s1", name: "Lifecycle" })], []),
    ).toBe("Lifecycle");
  });

  it("falls back to member name then specId", () => {
    expect(
      featureLabelForSpec("s1", [], [member({ id: "s1", name: "From member" })]),
    ).toBe("From member");
    expect(featureLabelForSpec("s1", [], [])).toBe("s1");
  });
});

describe("detectItemLifecycleTransitions", () => {
  it("cold start / first observe seeds and returns no edges", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    const next = snapshot({
      graphs: [
        graph({ id: "g1", queueId: "q1", blocked: true, status: "blocked" }),
      ],
      specs: [
        spec({ id: "run", name: "R", code: "FEAT-1", status: "running" }),
        spec({ id: "done", name: "D", status: "completed" }),
      ],
      membersByQueue: {
        q1: [
          member({ id: "run", status: "running", name: "R" }),
          member({ id: "done", status: "completed", name: "D" }),
        ],
      },
    });
    const edges = detectItemLifecycleTransitions("ph", next, prior, fired, {
      autoInvestigateEnabled: false,
    });
    expect(edges).toEqual([]);
    expect(prior.seeded).toBe(true);
    expect(prior.memberStatusBySpecId.get("run")).toBe("running");
    expect(prior.blockedHeadByQueueId.get("q1")).toBe("run");
    expect(prior.graphBlockedById.get("g1")).toBe(true);
    expect(fired.size).toBe(0);
  });

  it("Working rising: pending→running with coded and uncoded labels", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        specs: [
          spec({ id: "coded", name: "Coded", code: "FEAT-69", status: "pending" }),
          spec({ id: "plain", name: "Plain", status: "pending" }),
        ],
        membersByQueue: {
          q1: [
            member({ id: "coded", status: "pending" }),
            member({ id: "plain", status: "pending" }),
          ],
        },
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );

    const edges = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        specs: [
          spec({ id: "coded", name: "Coded", code: "FEAT-69", status: "running" }),
          spec({ id: "plain", name: "Plain", status: "running" }),
        ],
        membersByQueue: {
          q1: [
            member({ id: "coded", status: "running" }),
            member({ id: "plain", status: "running" }),
          ],
        },
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(edges).toHaveLength(2);
    expect(edges.find((e) => e.specId === "coded")).toMatchObject({
      kind: "working",
      featureLabel: "FEAT-69 Coded",
    });
    expect(edges.find((e) => e.specId === "plain")).toMatchObject({
      kind: "working",
      featureLabel: "Plain",
    });
  });

  it("Working steady / pause-only graph change → no new Working", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [graph({ id: "g1", queueId: "q1", status: "running" })],
        membersByQueue: { q1: [member({ id: "s1", status: "running" })] },
        specs: [spec({ id: "s1", name: "S", status: "running" })],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    const edges = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [graph({ id: "g1", queueId: "q1", status: "paused" })],
        membersByQueue: { q1: [member({ id: "s1", status: "running" })] },
        specs: [spec({ id: "s1", name: "S", status: "running" })],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(edges.filter((e) => e.kind === "working")).toHaveLength(0);
  });

  it("Done rising: running→completed; failed/skipped → none", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        membersByQueue: {
          q1: [
            member({ id: "ok", status: "running" }),
            member({ id: "fail", status: "running" }),
            member({ id: "skip", status: "running" }),
          ],
        },
        specs: [
          spec({ id: "ok", name: "Ok", status: "running" }),
          spec({ id: "fail", name: "Fail", status: "running" }),
          spec({ id: "skip", name: "Skip", status: "running" }),
        ],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );

    const edges = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        membersByQueue: {
          q1: [
            member({ id: "ok", status: "completed" }),
            member({ id: "fail", status: "failed" }),
            member({ id: "skip", status: "skipped" }),
          ],
        },
        specs: [
          spec({ id: "ok", name: "Ok", status: "completed" }),
          spec({ id: "fail", name: "Fail", status: "failed" }),
          spec({ id: "skip", name: "Skip", status: "skipped" }),
        ],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(edges.filter((e) => e.kind === "done")).toEqual([
      expect.objectContaining({ specId: "ok", kind: "done", featureLabel: "Ok" }),
    ]);
  });

  it("Blocked rising: processor becomes blocked while head running", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({ id: "g1", queueId: "q1", status: "running", blocked: false }),
        ],
        membersByQueue: {
          q1: [member({ id: "head", status: "running", name: "Head" })],
        },
        specs: [spec({ id: "head", name: "Head", code: "FEAT-9", status: "running" })],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );

    const edges = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({ id: "g1", queueId: "q1", status: "running", blocked: true }),
        ],
        membersByQueue: {
          q1: [member({ id: "head", status: "running", name: "Head" })],
        },
        specs: [spec({ id: "head", name: "Head", code: "FEAT-9", status: "running" })],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(edges).toEqual([
      expect.objectContaining({
        kind: "blocked",
        specId: "head",
        featureLabel: "FEAT-9 Head",
      }),
    ]);
  });

  it("Blocked: no head / failed-only → none", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [graph({ id: "g1", queueId: "q1", blocked: false, status: "idle" })],
        membersByQueue: { q1: [member({ id: "s1", status: "pending" })] },
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );

    // Processor failed but not blocked flag / effective blocked — failed-only strip chrome.
    const noHead = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({ id: "g1", queueId: "q1", blocked: false, status: "failed" }),
        ],
        membersByQueue: { q1: [member({ id: "s1", status: "pending" })] },
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(noHead.filter((e) => e.kind === "blocked")).toHaveLength(0);

    // Running head but processor only failed (not blocked) → no lifecycle Blocked.
    const failedOnly = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({ id: "g1", queueId: "q1", blocked: false, status: "failed" }),
        ],
        membersByQueue: { q1: [member({ id: "s1", status: "running" })] },
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(failedOnly.filter((e) => e.kind === "blocked")).toHaveLength(0);
  });

  it("dedup: second tick steady → no re-fire; clear then re-enter → fires again", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    const running = snapshot({
      membersByQueue: { q1: [member({ id: "s1", status: "running", name: "S" })] },
      specs: [spec({ id: "s1", name: "S", status: "running" })],
    });
    detectItemLifecycleTransitions("ph", running, prior, fired, {
      autoInvestigateEnabled: false,
    });
    const first = detectItemLifecycleTransitions(
      "ph",
      running,
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    // After seed, still running — no Working on second seed-equivalent tick after already seeded with running
    expect(first.filter((e) => e.kind === "working")).toHaveLength(0);

    // Leave running then re-enter
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        membersByQueue: { q1: [member({ id: "s1", status: "pending" })] },
        specs: [spec({ id: "s1", name: "S", status: "pending" })],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    const again = detectItemLifecycleTransitions(
      "ph",
      running,
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(again).toEqual([
      expect.objectContaining({ kind: "working", specId: "s1" }),
    ]);

    // Steady running → no re-fire
    expect(
      detectItemLifecycleTransitions("ph", running, prior, fired, {
        autoInvestigateEnabled: false,
      }),
    ).toHaveLength(0);
  });

  it("FEAT-59 skip: autoInvestigate on + graph rising blocked + head matches → Blocked suppressed", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({
            id: "g1",
            queueId: "q1",
            blocked: false,
            status: "running",
            currentSpec: "head",
          }),
        ],
        membersByQueue: {
          q1: [
            member({ id: "head", status: "running" }),
            member({ id: "other", status: "pending" }),
          ],
        },
        specs: [
          spec({ id: "head", name: "Head", status: "running" }),
          spec({ id: "other", name: "Other", status: "pending" }),
        ],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: true },
    );

    const withSkip = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({
            id: "g1",
            queueId: "q1",
            blocked: true,
            status: "running",
            currentSpec: "head",
          }),
        ],
        membersByQueue: {
          q1: [
            member({ id: "head", status: "running" }),
            member({ id: "other", status: "running" }),
          ],
        },
        specs: [
          spec({ id: "head", name: "Head", status: "running" }),
          spec({ id: "other", name: "Other", status: "running" }),
        ],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: true },
    );
    expect(withSkip.filter((e) => e.kind === "blocked")).toHaveLength(0);
    expect(withSkip.filter((e) => e.kind === "working")).toEqual([
      expect.objectContaining({ specId: "other", kind: "working" }),
    ]);
  });

  it("FEAT-59 skip off → lifecycle Blocked still emitted", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({ id: "g1", queueId: "q1", blocked: false, status: "running" }),
        ],
        membersByQueue: { q1: [member({ id: "head", status: "running" })] },
        specs: [spec({ id: "head", name: "Head", status: "running" })],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );

    const edges = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        graphs: [
          graph({ id: "g1", queueId: "q1", blocked: true, status: "running" }),
        ],
        membersByQueue: { q1: [member({ id: "head", status: "running" })] },
        specs: [spec({ id: "head", name: "Head", status: "running" })],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(edges.filter((e) => e.kind === "blocked")).toHaveLength(1);
  });

  it("multi-queue: transition on non-selected queue still detected", () => {
    const prior = createEmptyPrior();
    const fired = new Set<string>();
    detectItemLifecycleTransitions(
      "ph",
      snapshot({
        membersByQueue: {
          selected: [member({ id: "a", status: "pending" })],
          other: [member({ id: "b", status: "pending" })],
        },
        specs: [
          spec({ id: "a", name: "A", status: "pending" }),
          spec({ id: "b", name: "B", status: "pending" }),
        ],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );

    const edges = detectItemLifecycleTransitions(
      "ph",
      snapshot({
        membersByQueue: {
          selected: [member({ id: "a", status: "pending" })],
          other: [member({ id: "b", status: "running" })],
        },
        specs: [
          spec({ id: "a", name: "A", status: "pending" }),
          spec({ id: "b", name: "B", status: "running" }),
        ],
      }),
      prior,
      fired,
      { autoInvestigateEnabled: false },
    );
    expect(edges).toEqual([
      expect.objectContaining({ specId: "b", kind: "working" }),
    ]);
  });
});
