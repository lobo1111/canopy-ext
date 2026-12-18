import { selectedQueue, isDoneSpec, isStatusRefusal, isTerminalSpec, type ProjectOverviewSnapshot, queueRemovalBlockReason, type QueueChange, type QueueRemove, type QueueRequest } from "@shared/protocol";
import type { CanopyClient } from "./canopyClient";

/** Add once; on status-based refusal reopen to pending and retry enqueue exactly once. */
export async function queueAddSpecAllowingStatusReopen(
  client: Pick<CanopyClient, "reopenSkippedSpec" | "queueAddSpec">,
  queueId: string,
  specId: string,
  committed: () => void,
): Promise<void> {
  try {
    await client.queueAddSpec(queueId, specId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!isStatusRefusal(message)) throw err;
    await client.reopenSkippedSpec(specId);
    committed();
    await client.queueAddSpec(queueId, specId);
  }
  committed();
}

// An accepted add can still be absent or terminal in the first membership read.
export async function confirmActiveMember(
  client: Pick<CanopyClient, "listQueueMembers">, queueId: string, specId: string,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const members = await client.listQueueMembers(queueId);
    const member = members.find(m => m.id === specId);
    if (member?.status === "pending" || member?.status === "running") return members;
  }
  throw new Error("Queue accepted the spec but it is still missing or terminal, or has not reached Waiting or Working. Refresh the Queue.");
}

const busy = new Map<string, Promise<void>>();

// Background cleanup waits for the current writer. Interactive writes still fail fast.
export async function afterQueueWrites(id: string, current: () => boolean, work: () => Promise<void>) {
  // Always yield once so a refresh inside a writer can finish before the next pass.
  do {
    await busy.get(id);
  } while (busy.has(id) && current());
  if (current()) await withQueueLock(id, work);
}

export async function withQueueLock<T>(id: string, work: () => Promise<T>): Promise<T> {
  if (busy.has(id)) throw new Error("Queue update already in progress");
  let release!: () => void;
  busy.set(id, new Promise(resolve => { release = resolve; }));
  try {
    return await work();
  } finally {
    busy.delete(id);
    release();
  }
}

function validId(id: unknown): id is string {
  return typeof id === "string" && Boolean(id.trim());
}

export function validChange(change: QueueRequest, project: string): boolean {
  if (change?.action === "start" || change?.action === "stop") {
    return change.projectHash === project && validId(change.queueId) && validId(change.requestId) &&
      validId(change.graphId) && (change.preferredId === undefined || validId(change.preferredId));
  }
  // Backlog Add may omit queueId when graphId is set; host resolve-or-creates the same-named queue.
  if (change?.action === "add" && validId(change.graphId)) {
    return change.projectHash === project && validId(change.specId) && validId(change.requestId) &&
      (change.queueId === undefined || change.queueId === "" || validId(change.queueId)) &&
      (change.beforeSpecId === null || validId(change.beforeSpecId)) &&
      Array.isArray(change.expected) && change.expected.every(validId);
  }
  return change?.projectHash === project && validId(change.queueId) &&
    validId(change.specId) && validId(change.requestId) &&
    (change.action === "remove" || ((change.action === "add" || change.action === "move") &&
      (change.beforeSpecId === null || validId(change.beforeSpecId)))) &&
    Array.isArray(change.expected) && change.expected.every(validId);
}

function same(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// Called under the queue lock with a newly fetched project snapshot.
export async function applyQueueChange(
  client: Pick<CanopyClient, "listQueueMembers" | "reopenSkippedSpec" | "queueAddSpec" | "queueRemoveSpec" | "reorderQueue">,
  snapshot: ProjectOverviewSnapshot,
  change: QueueChange | QueueRemove,
  committed: () => void,
): Promise<void> {
  const { queueId, specId, action } = change;
  const ids = snapshot.members?.map(m => m.id);
  if (!validId(queueId) || !validChange(change, snapshot.projectHash) ||
      selectedQueue(snapshot)?.id !== queueId ||
      !snapshot.queues.some(queue => queue.id === queueId) ||
      snapshot.queueError || !ids) {
    throw new Error("Queue changed or unavailable. Refresh and try again.");
  }
  const spec = snapshot.specs.find(s => s.id === specId);
  const member = snapshot.members?.find(m => m.id === specId);
  // Add: already-member on any known project queue is a soft guard (no double-add).
  // Completed stays blocked; failed may add. Skipped still proactive-reopens. Remove uses all terminals.
  if (action === "add") {
    if (member) throw new Error("Spec already queued");
    for (const queue of snapshot.queues) {
      if (queue.id === queueId) continue;
      let other = snapshot.otherQueueMemberIds?.[queue.id];
      if (other === undefined) {
        other = (await client.listQueueMembers(queue.id)).map(row => row.id);
      }
      if (other.includes(specId)) throw new Error("Spec already queued");
    }
  }
  if (!same(ids, change.expected)) throw new Error("Queue changed or unavailable. Refresh and try again.");
  const invalidStatus = action === "add" ? isDoneSpec : isTerminalSpec;
  if (snapshot.status === "offline" || (spec && invalidStatus(spec.status)) ||
      (member && isTerminalSpec(member.status)) ||
      (action === "add" ? !spec : !member)) {
    throw new Error("Invalid queue source");
  }
  if (action === "remove") {
    const reason = queueRemovalBlockReason(snapshot, specId);
    if (reason) throw new Error(reason);
    await client.queueRemoveSpec(queueId, specId);
    committed();
    return;
  }
  const { beforeSpecId } = change;
  const next = ids.filter(id => id !== specId);
  const index = beforeSpecId === null ? next.length : next.indexOf(beforeSpecId);
  if (index < 0) throw new Error("Invalid destination");
  next.splice(index, 0, specId);
  if (action === "move") {
    if (same(ids, next)) return;
    await client.reorderQueue(queueId, next);
    committed();
    return;
  }
  if (change.graphId !== undefined && (snapshot.graphsUnavailable ||
      !snapshot.graphs.some(g => g.id === change.graphId && g.queueId === queueId))) {
    throw new Error("Graph no longer bound to the project Queue");
  }
  if (spec?.status === "skipped") {
    await client.reopenSkippedSpec(specId);
    committed();
  }
  await queueAddSpecAllowingStatusReopen(client, queueId, specId, committed);
  const actual = (await confirmActiveMember(client, queueId, specId)).map(m => m.id);
  try {
    if (same(actual, next)) return;
    if (!same(actual, [...ids, specId])) throw new Error("Queue changed during add");
    await client.reorderQueue(queueId, next);
  } catch (error) {
    throw new Error("Added, but could not confirm placement. Use Up or Down to reposition. " + String(error));
  }
}

export async function applyMembershipChange(
  client: Pick<CanopyClient, "listQueueMembers" | "queueAddSpec" | "queueRemoveSpec" | "reorderQueue">,
  queueId: string,
  change: import("@shared/protocol").MembershipChange,
  eligible: () => Promise<boolean>,
  confirm: (name: string) => Promise<boolean>,
): Promise<boolean> {
  const { action, specId, expected } = change;
  if (!validId(specId) || !Array.isArray(expected)) throw new Error("Invalid queue change");

  async function currentMembers() {
    const members = await client.listQueueMembers(queueId);
    if (!same(members.map(member => member.id), expected)) {
      throw new Error("Queue order changed. Refresh before editing.");
    }
    return members;
  }

  const index = expected.indexOf(specId);
  if (action === "add") {
    if (index >= 0 || !await eligible()) throw new Error("Spec is no longer eligible");
    await currentMembers();
    await client.queueAddSpec(queueId, specId);
  } else if (index < 0) {
    throw new Error("Unknown queue member");
  } else if (action === "remove") {
    const members = await currentMembers();
    if (!await confirm(members[index].name)) return false;
    await currentMembers();
    await client.queueRemoveSpec(queueId, specId);
  } else {
    const next = index + (action === "up" ? -1 : action === "down" ? 1 : 0);
    if (next === index || next < 0 || next >= expected.length) throw new Error("Invalid move");
    const ids = (await currentMembers()).map(member => member.id);
    [ids[index], ids[next]] = [ids[next], ids[index]];
    await client.reorderQueue(queueId, ids);
  }
  return true;
}
