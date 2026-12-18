import { expect, it } from "vitest";
import type { ProjectOverviewSnapshot } from "@shared/protocol";
import { queueDragFingerprint } from "@shared/queueDrop";

function overview(patch: Partial<ProjectOverviewSnapshot> = {}): ProjectOverviewSnapshot {
  return {
    projectHash: "p", name: "Test", path: "/test", status: "active", daemonLabel: "ok", updatedAt: 1,
    specs: [], members: [{ id: "a", name: "A", status: "pending" }, { id: "b", name: "B", status: "pending" }],
    hiddenQueues: [], queues: [{ id: "q", name: "Build" }], selectedQueueId: "q",
    counts: { total: 0, done: 0, failed: 0, active: 0, queued: 0, skipped: 0 },
    graphs: [], activity: [], signals: [], specsByScope: [],
    otherQueueMemberIds: { x: ["z"], y: [] },
    ...patch,
  };
}

it("keeps fingerprint across identity-only overview refresh", () => {
  const a = overview({ updatedAt: 1, name: "One", activity: [{ id: "1" } as never] });
  const b = overview({ updatedAt: 99, name: "Two", activity: [], graphs: [{ id: "g" } as never] });
  expect(queueDragFingerprint(a)).toBe(queueDragFingerprint(b));
});

it("diverges when membership, selected queue, or writable signals change", () => {
  const base = queueDragFingerprint(overview());
  expect(queueDragFingerprint(overview({ members: [{ id: "b", name: "B", status: "pending" },
    { id: "a", name: "A", status: "pending" }] }))).not.toBe(base);
  expect(queueDragFingerprint(overview({
    members: [{ id: "a", name: "A", status: "running" }, { id: "b", name: "B", status: "pending" }],
  }))).not.toBe(base);
  expect(queueDragFingerprint(overview({ selectedQueueId: undefined, queues: [{ id: "other", name: "O" }] })))
    .not.toBe(base);
  expect(queueDragFingerprint(overview({ status: "offline" }))).not.toBe(base);
  expect(queueDragFingerprint(overview({ queueError: "boom" }))).not.toBe(base);
  expect(queueDragFingerprint(overview({ clearingId: "a" }))).not.toBe(base);
  expect(queueDragFingerprint(overview({ otherQueueMemberIds: { y: [], x: ["z"] } }))).toBe(base);
  expect(queueDragFingerprint(overview({ otherQueueMemberIds: { x: ["z", "w"], y: [] } }))).not.toBe(base);
});
