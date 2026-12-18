import type { ProjectOverviewSnapshot } from "./protocol";

type OverviewMembership = Pick<
  ProjectOverviewSnapshot, "queues" | "members" | "otherQueueMemberIds" | "selectedQueueId"
>;

function selectedTab(overview: OverviewMembership) {
  return overview.selectedQueueId === undefined ? overview.queues[0]
    : overview.queues.find(queue => queue.id === overview.selectedQueueId);
}

export function queueLabel(
  queues: ProjectOverviewSnapshot["queues"],
  queue: ProjectOverviewSnapshot["queues"][number],
) {
  const name = queue.name || "Queue";
  return queues.some(other => other.id !== queue.id && (other.name || "Queue") === name)
    ? name + " · " + queue.id.slice(0, 8) : name;
}

/** Queue that already holds `specId` among known membership sets. Missing other-queue keys are skipped (≠ empty). */
export function findHoldingQueue(
  overview: OverviewMembership,
  specId: string,
): { queueId: string; label: string } | undefined {
  const tab = selectedTab(overview);
  if (tab && overview.members?.some(member => member.id === specId)) {
    return { queueId: tab.id, label: queueLabel(overview.queues, tab) };
  }
  for (const queue of overview.queues) {
    if (queue.id === tab?.id) continue;
    const ids = overview.otherQueueMemberIds?.[queue.id];
    if (ids?.includes(specId)) {
      return { queueId: queue.id, label: queueLabel(overview.queues, queue) };
    }
  }
}

/** Every visible queue has a known membership set (selected `members` or a defined `otherQueueMemberIds` entry). */
export function membershipComplete(overview: OverviewMembership): boolean {
  const selectedId = selectedTab(overview)?.id;
  for (const queue of overview.queues) {
    if (queue.id === selectedId) {
      if (!overview.members) return false;
    } else if (overview.otherQueueMemberIds?.[queue.id] === undefined) {
      return false;
    }
  }
  return true;
}
