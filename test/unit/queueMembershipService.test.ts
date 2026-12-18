import { expect, it, vi } from "vitest";
import type { ProjectOverviewSnapshot, QueueChange } from "@shared/protocol";
import { applyQueueChange, validChange, withQueueLock } from "../../src/services/queueMembershipService";
import { dropIntent } from "@shared/queueDrop";

function pending(id: string) {
  return { id, name: id, status: "pending" };
}

function setup(ids = ["external", "a", "b"]) {
  const members = ids.map(pending);
  const snapshot = {
    projectHash: "p", queues: [{ id: "q", name: "primary" }], members,
    graphs: [{ id: "selected", name: "Build", status: "idle", blocked: false, queueId: "q" }],
    specs: [{ id: "new", name: "New", status: "pending" }],
  } as ProjectOverviewSnapshot;
  const client = {
    reopenSkippedSpec: vi.fn(),
    queueAddSpec: vi.fn(),
    queueRemoveSpec: vi.fn(),
    reorderQueue: vi.fn(),
    listQueueMembers: vi.fn().mockResolvedValue([...members, pending("new")]),
  };
  function drop(specId: string, gap: number): QueueChange {
    const action = specId === "new" ? "add" : "move";
    const intent = dropIntent(ids.map(pending), { action, specId }, gap);
    if (!intent) throw new Error("Unexpected no-op");
    return { ...intent, projectHash: "p", queueId: "q", requestId: "request" };
  }
  const committed = vi.fn();
  return { client, snapshot, drop, committed, apply: (change: QueueChange) => applyQueueChange(client, snapshot, change, committed) };
}

it.each([
  ["new", 0, ["new", "external", "a", "b"]],
  ["new", 2, ["external", "a", "new", "b"]],
  ["b", 1, ["external", "b", "a"]],
  ["external", 3, ["a", "b", "external"]],
] as const)("drops %s at gap %i with the full permutation", async (id, gap, order) => {
  const { drop, apply, client } = setup();
  await apply(drop(id, gap));
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
  expect(client.queueAddSpec).toHaveBeenCalledTimes(id === "new" ? 1 : 0);
  expect(client.reorderQueue).toHaveBeenCalledTimes(1);
  expect(client.reorderQueue).toHaveBeenCalledWith("q", order);
});

it("appends to empty and nonempty queues without reordering", async () => {
  for (const ids of [[], ["a"]]) {
    const { drop, apply, client } = setup(ids);
    await apply(drop("new", ids.length));
    expect(client.queueAddSpec).toHaveBeenCalledWith("q", "new");
    expect(client.listQueueMembers).toHaveBeenCalledWith("q");
    expect(client.reorderQueue).not.toHaveBeenCalled();
  }
});

it("ignores both adjacent gaps, foreign moves and duplicates", () => {
  for (const gap of [0, 1]) {
    expect(dropIntent([pending("a")], { action: "move", specId: "a" }, gap)).toBeUndefined();
    expect(dropIntent([pending("a")], { action: "add", specId: "a" }, gap)).toBeUndefined();
    expect(dropIntent([pending("a")], { action: "move", specId: "b" }, gap)).toBeUndefined();
  }
});

it("rejects malformed, stale, unrelated and unbound writes", async () => {
  const { drop, apply, client } = setup();
  const change = drop("new", 0);
  expect(validChange({ ...change, expected: [null] } as unknown as QueueChange, "p")).toBe(false);
  for (const overrides of [{ projectHash: "other" }, { queueId: "other" }, { expected: ["b", "a", "external"] },
    { specId: "unknown" }, { beforeSpecId: "unknown" }, { specId: "a" }]) {
    await expect(apply({ ...change, ...overrides })).rejects.toThrow();
  }
  expect(client.queueAddSpec).not.toHaveBeenCalled();
  expect(client.reorderQueue).not.toHaveBeenCalled();
});

it("refuses add when queueId is absent from visible overview queues", async () => {
  const { drop, client, committed } = setup();
  const change = { ...drop("new", 0), queueId: "hidden" };
  const snapshot = {
    projectHash: "p",
    queues: [],
    hiddenQueues: [{ id: "hidden", name: "Hidden" }],
    selectedQueueId: "hidden",
    members: [{ id: "a", name: "a", status: "pending" }],
    graphs: [{ id: "g", name: "Build", status: "idle", blocked: false, queueId: "hidden" }],
    specs: [{ id: "new", name: "New", status: "pending" }],
  } as unknown as ProjectOverviewSnapshot;
  await expect(applyQueueChange(client, snapshot, change, committed)).rejects.toThrow(/unavailable/i);
  expect(client.queueAddSpec).not.toHaveBeenCalled();
});

it("preserves confirmed rows on refusal and reports partial add success", async () => {
  const { drop, apply, client, snapshot } = setup();
  client.reorderQueue.mockRejectedValue(new Error("refused"));
  await expect(apply(drop("a", 0))).rejects.toThrow("refused");
  expect(snapshot.members?.map(m => m.id)).toEqual(["external", "a", "b"]);
  await expect(apply(drop("new", 1))).rejects.toThrow(/Added.*refused/);
  expect(client.queueAddSpec).toHaveBeenCalledTimes(1);
});

it("never retries a lost reply or reorders after external edits", async () => {
  const { drop, apply, client } = setup();
  client.queueAddSpec.mockRejectedValueOnce(new Error("timeout"));
  await expect(apply(drop("new", 1))).rejects.toThrow("timeout");
  expect(client.queueAddSpec).toHaveBeenCalledTimes(1);
  client.listQueueMembers.mockResolvedValueOnce([pending("new")]);
  await expect(apply(drop("new", 1))).rejects.toThrow("Queue changed");
  expect(client.reorderQueue).not.toHaveBeenCalled();
});

it("locks by queue and releases even on failure", async () => {
  const work = vi.fn();
  await expect(withQueueLock("q", async () => {
    await expect(withQueueLock("q", work)).rejects.toThrow("in progress");
    await withQueueLock("other", work);
    throw new Error("failed");
  })).rejects.toThrow("failed");
  await withQueueLock("q", work);
  expect(work).toHaveBeenCalledTimes(2);
});

it("maps visible gaps across refused removals and rejects terminal sources", async () => {
  const raw = ["a", "finished", "b"];
  const { snapshot, apply, client, drop } = setup(raw);
  snapshot.members![1].status = "failed";
  snapshot.specs[0].status = "completed";
  await expect(apply(drop("finished", 0))).rejects.toThrow("Invalid queue source");
  await expect(apply(drop("new", 0))).rejects.toThrow("Invalid queue source");
  expect(client.queueAddSpec).not.toHaveBeenCalled();
  expect(dropIntent([pending("a"), pending("b")], { action: "add", specId: "finished" }, 1, raw)).toBeUndefined();
  const intent = dropIntent([pending("a"), pending("b")], { action: "move", specId: "b" }, 0, raw);
  expect(intent?.expected).toEqual(raw);
  await apply({ ...drop("b", 0), ...intent });
  expect(client.reorderQueue).toHaveBeenCalledWith("q", ["b", "a", "finished"]);
});

it("keeps the selected processor out of membership RPCs and validates control identities", async () => {
  const { drop, apply, client } = setup();
  await apply({ ...drop("new", 0), graphId: "selected" });
  expect(client.queueAddSpec.mock.calls).toEqual([["q", "new"]]);
  expect(client.reorderQueue.mock.calls).toEqual([["q", ["new", "external", "a", "b"]]]);
  const control = { action: "start", graphId: "g", projectHash: "p", queueId: "q", requestId: "r" } as const;
  expect(validChange(control, "p")).toBe(true);
  expect(validChange(control, "other")).toBe(false);
  expect(validChange({ ...control, graphId: " " }, "p")).toBe(false);
  expect(validChange({ ...control, action: "stop", preferredId: "" }, "p")).toBe(false);
});

it.each(["running", "paused"])("rejects drag moves from or across a %s row", status => {
  const active = ["a", "b", "fixed", "c"].map(pending);
  active[2].status = status;
  const move = (specId: string, gap: number) => dropIntent(active, { action: "move", specId }, gap);
  expect(move("fixed", 0)).toBeUndefined();
  expect(move("fixed", 4)).toBeUndefined();
  expect(move("a", 4)).toBeUndefined();
  expect(move("c", 0)).toBeUndefined();
  expect(move("a", -1)).toBeUndefined();
  expect(move("a", 1.5)).toBeUndefined();
  expect(move("c", 5)).toBeUndefined();
  expect(move("a", 2)?.beforeSpecId).toBe("fixed");
  expect(dropIntent(active, { action: "add", specId: "new" }, 2)?.beforeSpecId).toBe("fixed");
});

it("swaps pending members below a running head in one reorder", async () => {
  const { snapshot, apply, client } = setup();
  const active = snapshot.members!;
  active[0].status = "running";
  expect(dropIntent(active, { action: "move", specId: "a" }, 0)).toBeUndefined();
  const intent = dropIntent(active, { action: "move", specId: "a" }, 3);
  if (!intent) throw new Error("Expected pending move");
  await apply({ ...intent, projectHash: "p", queueId: "q", requestId: "request" });
  expect(client.reorderQueue).toHaveBeenCalledTimes(1);
  expect(client.reorderQueue).toHaveBeenCalledWith("q", ["external", "b", "a"]);
});

it.each([0, 1])("reopens skipped work after cleanup before adding at gap %i", async gap => {
  const { snapshot, drop, apply, client } = setup(["a"]);
  snapshot.specs[0].status = "skipped";
  const change = drop("new", gap);
  snapshot.members!.push(snapshot.specs[0]);
  await expect(apply({ ...change, expected: ["a", "new"] })).rejects.toThrow(/already queued/i);
  snapshot.members!.pop();
  await expect(apply({ ...change, expected: [] })).rejects.toThrow("Queue changed");
  await expect(apply({ ...change, beforeSpecId: "gone" })).rejects.toThrow("Invalid destination");
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
  expect(client.queueAddSpec).not.toHaveBeenCalled();

  await apply(change);
  expect(client.reopenSkippedSpec.mock.calls).toEqual([["new"]]);
  expect(client.reopenSkippedSpec.mock.invocationCallOrder[0]).toBeLessThan(client.queueAddSpec.mock.invocationCallOrder[0]);
  expect(client.queueAddSpec.mock.calls).toEqual([["q", "new"]]);
  expect(client.reorderQueue.mock.calls).toEqual(gap === 0 ? [["q", ["new", "a"]]] : []);
});

it("rejects completed without reopening", async () => {
  const { snapshot, drop, apply, client } = setup();
  snapshot.specs[0].status = "completed";
  await expect(apply(drop("new", 0))).rejects.toThrow("Invalid queue source");
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
  expect(client.queueAddSpec).not.toHaveBeenCalled();
});

it("enqueues failed without proactive reopen when daemon accepts", async () => {
  const { snapshot, drop, apply, client } = setup(["a"]);
  snapshot.specs[0].status = "failed";
  await apply(drop("new", 1));
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
  expect(client.queueAddSpec).toHaveBeenCalledTimes(1);
  expect(client.queueAddSpec).toHaveBeenCalledWith("q", "new");
});

it("reports already queued without double-add", async () => {
  const { snapshot, apply, client } = setup(["a", "new"]);
  snapshot.specs.push({ id: "failed", name: "Broken", status: "failed" });
  await expect(apply({
    action: "add",
    specId: "new",
    beforeSpecId: null,
    expected: ["a", "new"],
    projectHash: "p",
    queueId: "q",
    requestId: "request",
  })).rejects.toThrow(/already queued/i);
  expect(client.queueAddSpec).not.toHaveBeenCalled();
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
});

it("refuses add when the spec is only in another visible queue", async () => {
  const { snapshot, drop, apply, client } = setup(["a"]);
  snapshot.queues.push({ id: "other", name: "Beta" });
  snapshot.otherQueueMemberIds = { other: ["new"] };
  await expect(apply(drop("new", 1))).rejects.toThrow(/already queued/i);
  expect(client.queueAddSpec).not.toHaveBeenCalled();
  expect(client.listQueueMembers).not.toHaveBeenCalled();
});

it("refetches missing other-queue membership before refusing or allowing add", async () => {
  const { snapshot, drop, apply, client } = setup(["a"]);
  snapshot.queues.push({ id: "other", name: "Beta" });
  snapshot.otherQueueMemberIds = {};
  client.listQueueMembers
    .mockResolvedValueOnce([pending("new")])
    .mockResolvedValueOnce([...snapshot.members!, pending("new")]);
  await expect(apply(drop("new", 1))).rejects.toThrow(/already queued/i);
  expect(client.listQueueMembers).toHaveBeenCalledWith("other");
  expect(client.queueAddSpec).not.toHaveBeenCalled();

  client.listQueueMembers.mockReset();
  client.listQueueMembers
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([...snapshot.members!, pending("new")]);
  await apply(drop("new", 1));
  expect(client.listQueueMembers).toHaveBeenCalledWith("other");
  expect(client.queueAddSpec).toHaveBeenCalledWith("q", "new");
});

it("reopens once after status refusal then adds failed", async () => {
  const { snapshot, drop, apply, client } = setup(["a"]);
  snapshot.specs[0].status = "failed";
  client.queueAddSpec
    .mockRejectedValueOnce(new Error("cannot add: status is failed"))
    .mockResolvedValueOnce(undefined);
  await apply(drop("new", 1));
  expect(client.queueAddSpec).toHaveBeenCalledTimes(2);
  expect(client.reopenSkippedSpec).toHaveBeenCalledTimes(1);
  expect(client.reopenSkippedSpec.mock.invocationCallOrder[0])
    .toBeGreaterThan(client.queueAddSpec.mock.invocationCallOrder[0]);
  expect(client.reopenSkippedSpec.mock.invocationCallOrder[0])
    .toBeLessThan(client.queueAddSpec.mock.invocationCallOrder[1]);
});

it("surfaces error when status reopen retry still fails", async () => {
  const { snapshot, drop, apply, client } = setup(["a"]);
  snapshot.specs[0].status = "failed";
  client.queueAddSpec
    .mockRejectedValueOnce(new Error("refused: status failed"))
    .mockRejectedValueOnce(new Error("still refused"));
  await expect(apply(drop("new", 1))).rejects.toThrow("still refused");
  expect(client.reopenSkippedSpec).toHaveBeenCalledTimes(1);
  expect(client.queueAddSpec).toHaveBeenCalledTimes(2);
});

it("does not reopen on non-status add errors", async () => {
  const { snapshot, drop, apply, client } = setup(["a"]);
  snapshot.specs[0].status = "failed";
  client.queueAddSpec.mockRejectedValueOnce(new Error("timeout"));
  await expect(apply(drop("new", 1))).rejects.toThrow("timeout");
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
  expect(client.queueAddSpec).toHaveBeenCalledTimes(1);
});

it.each(["reopenSkippedSpec", "queueAddSpec"] as const)("stops re-queueing on %s failure", async method => {
  const { snapshot, drop, apply, client } = setup();
  snapshot.specs[0].status = "skipped";
  client[method].mockRejectedValueOnce(new Error("refused"));
  await expect(apply(drop("new", 0))).rejects.toThrow("refused");
  expect(client.reopenSkippedSpec).toHaveBeenCalledTimes(1);
  expect(client.queueAddSpec).toHaveBeenCalledTimes(method === "queueAddSpec" ? 1 : 0);
  expect(client.listQueueMembers).not.toHaveBeenCalled();
  expect(client.reorderQueue).not.toHaveBeenCalled();
});

it("rechecks raw order, membership, terminal status and graph availability before removal", async () => {
  const { client, snapshot } = setup(["a", "b"]);
  const remove = { projectHash: "p", queueId: "q", requestId: "r", action: "remove" as const,
    specId: "a", expected: ["a", "b"] };
  snapshot.graphsUnavailable = true;
  await expect(applyQueueChange(client, snapshot, remove, vi.fn())).rejects.toThrow("Refresh to check");
  await expect(applyQueueChange(client, snapshot, { ...remove, expected: ["b", "a"] }, vi.fn())).rejects.toThrow("Queue changed");
  await expect(applyQueueChange(client, snapshot, { ...remove, specId: "x" }, vi.fn())).rejects.toThrow("Invalid queue source");
  snapshot.specs = [{ ...pending("a"), status: "completed" }];
  await expect(applyQueueChange(client, snapshot, remove, vi.fn())).rejects.toThrow("Invalid queue source");
  expect(client.queueRemoveSpec).not.toHaveBeenCalled();
  await applyQueueChange(client, snapshot, { ...remove, specId: "b" }, vi.fn());
  expect(client.queueRemoveSpec.mock.calls).toEqual([["q", "b"]]);
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
  expect(client.reorderQueue).not.toHaveBeenCalled();
  expect(client.queueAddSpec).not.toHaveBeenCalled();
});

it.each(["pending", "running"])("rechecks a stale failed member before confirming %s", async status => {
  const { snapshot, client, apply, drop } = setup([]);
  snapshot.specs[0].status = "failed";
  client.listQueueMembers.mockResolvedValueOnce(snapshot.specs)
    .mockResolvedValueOnce([{ ...pending("new"), status }]);
  await apply(drop("new", 0));
  expect(client.listQueueMembers).toHaveBeenCalledTimes(2);
  expect(client.queueAddSpec).toHaveBeenCalledOnce();
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
});

it("reports persistent terminal membership without reopening an accepted add", async () => {
  const { snapshot, client, apply, drop } = setup([]);
  snapshot.specs[0].status = "failed";
  client.listQueueMembers.mockResolvedValue(snapshot.specs);
  await expect(apply(drop("new", 0))).rejects.toThrow(/still missing or terminal/);
  expect(client.queueAddSpec).toHaveBeenCalledOnce();
  expect(client.reopenSkippedSpec).not.toHaveBeenCalled();
});

it("rejects a stale graph binding before adding", async () => {
  const { snapshot, client, apply, drop } = setup([]);
  snapshot.graphs = [{ id: "g", name: "Build", status: "idle", blocked: false, queueId: "other" }];
  await expect(apply({ ...drop("new", 0), graphId: "g" })).rejects.toThrow(/no longer bound/);
  expect(client.queueAddSpec).not.toHaveBeenCalled();
});

it("stops after a refused reopen of a failed spec", async () => {
  const { snapshot, drop, apply, client } = setup([]);
  snapshot.specs[0].status = "failed";
  client.queueAddSpec.mockRejectedValueOnce(new Error("spec must be pending"));
  client.reopenSkippedSpec.mockRejectedValueOnce(new Error("reopen denied"));
  await expect(apply(drop("new", 0))).rejects.toThrow("reopen denied");
  expect(client.reopenSkippedSpec).toHaveBeenCalledOnce();
  expect(client.queueAddSpec).toHaveBeenCalledOnce();
});

it("reorders only the selected non-first queue and rejects stale targets", async () => {
  const { snapshot, drop, apply, client } = setup();
  snapshot.queues.unshift({ id: "first", name: "First" });
  snapshot.selectedQueueId = "q";
  await apply(drop("b", 1));
  await expect(apply({ ...drop("b", 1), queueId: "first" })).rejects.toThrow("changed");
  expect(client.reorderQueue.mock.calls).toEqual([["q", ["external", "b", "a"]]]);
});

it("does not invalidate a move that keeps the order", async () => {
  const { apply, drop, committed, client } = setup(["a", "b"]);
  await apply({ ...drop("a", 2), beforeSpecId: "b" });
  expect(client.reorderQueue).not.toHaveBeenCalled();
  expect(committed).not.toHaveBeenCalled();
});
