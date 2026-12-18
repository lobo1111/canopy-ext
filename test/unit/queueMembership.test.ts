import { expect, it } from "vitest";
import { findHoldingQueue, membershipComplete, queueLabel } from "../../shared/queueMembership";
import type { ProjectOverviewSnapshot } from "../../shared/protocol";

function overview(
  patch: Partial<ProjectOverviewSnapshot> = {},
): Pick<ProjectOverviewSnapshot, "queues" | "members" | "otherQueueMemberIds" | "selectedQueueId"> {
  return {
    queues: [{ id: "build", name: "Build" }, { id: "beta", name: "Beta" }],
    selectedQueueId: "build",
    members: [{ id: "First", name: "First", status: "pending" }],
    otherQueueMemberIds: { beta: ["z"] },
    ...patch,
  };
}

it("findHoldingQueue prefers the selected queue then other known membership", () => {
  expect(findHoldingQueue(overview(), "First")).toEqual({ queueId: "build", label: "Build" });
  expect(findHoldingQueue(overview(), "z")).toEqual({ queueId: "beta", label: "Beta" });
  expect(findHoldingQueue(overview(), "free")).toBeUndefined();
  expect(findHoldingQueue(overview({ otherQueueMemberIds: {} }), "z")).toBeUndefined();
});

it("membershipComplete requires every visible queue to have known expected ids", () => {
  expect(membershipComplete(overview())).toBe(true);
  expect(membershipComplete(overview({ members: undefined }))).toBe(false);
  expect(membershipComplete(overview({ otherQueueMemberIds: {} }))).toBe(false);
  expect(membershipComplete(overview({ otherQueueMemberIds: { beta: [] } }))).toBe(true);
});

it("queueLabel disambiguates same-named queues", () => {
  const queues = [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Same" },
    { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Same" }];
  expect(queueLabel(queues, queues[0])).toBe("Same · aaaaaaaa");
  expect(queueLabel([{ id: "only", name: "Build" }], { id: "only", name: "Build" })).toBe("Build");
});
