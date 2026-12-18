import { useEffect, useMemo, useReducer } from "react";
import {
  selectedQueue, enqueueRefuseReason, type QueueRequest, buildSpecActionRequest,
  type ExtToWebviewMessage, type ProjectOverviewSnapshot, type QueueUpdate, type SpecRunGraphOption,
} from "@shared/protocol";
import { findHoldingQueue, membershipComplete, queueLabel } from "@shared/queueMembership";
import { postMessage } from "../../vscodeApi";

export { queueLabel };

type Result = Extract<ExtToWebviewMessage, { type: "specActionResult" }>;
type OtherMembers = ProjectOverviewSnapshot["otherQueueMemberIds"];
type Entry = {
  action: Result["action"];
  graphId: string;
  queueId: string;
  reader?: (result: Result) => void;
  fromReader: boolean;
  result?: Result;
  members?: ProjectOverviewSnapshot["members"] | string[];
};

// The host serializes actions per spec and doesn't reply to duplicate submissions.
export class SpecActions {
  private entries = new Map<string, Entry>();
  constructor(private projectHash: string, private changed: () => void) {}

  get(id: string) { return this.entries.get(id); }

  // Once membership refreshes, the snapshot owns the queued state again.
  refresh(members: ProjectOverviewSnapshot["members"], other?: OtherMembers) {
    for (const [id, entry] of this.entries) {
      if (entry.result?.ok && entry.members !== (other?.[entry.queueId] ?? members)) this.entries.delete(id);
    }
  }

  submit(id: string, action: Result["action"], graph?: SpecRunGraphOption, reader?: Entry["reader"]) {
    const current = this.get(id);
    if (current && !current.result) return;
    const request = buildSpecActionRequest(action, this.projectHash, id, graph);
    if (!request) return;
    this.entries.set(id, { action, graphId: request.graphId, queueId: request.queueId, reader, fromReader: !!reader });
    this.changed();
    postMessage(request);
  }

  receive(message: ExtToWebviewMessage, members?: ProjectOverviewSnapshot["members"], other?: OtherMembers) {
    if (message?.type !== "specActionResult" || message.projectHash !== this.projectHash) return;
    const entry = this.get(message.specId);
    if (!entry || entry.result || entry.action !== message.action ||
        (message.graphId && entry.graphId !== message.graphId) ||
        (message.queueId && entry.queueId && entry.queueId !== message.queueId)) return;
    entry.reader?.(message);
    this.entries.set(message.specId, {
      ...entry,
      reader: undefined,
      queueId: message.queueId || entry.queueId,
      result: message,
      members: message.ok ? other?.[message.queueId || entry.queueId] ?? members : undefined,
    });
    this.changed();
  }
}

export function useSpecActions(
  projectHash: string, members?: ProjectOverviewSnapshot["members"], shared?: SpecActions, other?: OtherMembers,
) {
  const [, changed] = useReducer((n: number) => n + 1, 0);
  const actions = useMemo(() => shared ?? new SpecActions(projectHash, changed), [shared, projectHash]);
  useEffect(() => {
    if (shared) return;
    actions.refresh(members, other);
    const receive = (event: MessageEvent<ExtToWebviewMessage>) => actions.receive(event.data, members, other);
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [actions, members, shared, other]);
  return actions;
}

/** Graph-scoped enqueue eligibility: destination must appear in overview.queues when known. */
export function graphQueue(
  overview: Pick<ProjectOverviewSnapshot, "queues" | "hiddenQueues">,
  graph?: SpecRunGraphOption,
) {
  const queueId = graph?.queueId;
  if (!queueId) return { disabled: false as const, reason: undefined };
  const reason = enqueueRefuseReason(overview, queueId);
  return reason ? { disabled: true as const, reason } : { disabled: false as const, reason: undefined };
}

/** Queue-id enqueue used by Queue strip tab DnD and Dashboard Backlog (FEAT-66 / FIX-30). */
export function queueDestination(overview: ProjectOverviewSnapshot, update?: QueueUpdate, change?: (request: QueueRequest) => void) {
  const tab = selectedQueue(overview);
  const pending = update?.pending && update.projectHash === overview.projectHash;
  const knownMembership = membershipComplete(overview);
  const destinations = new Map(overview.queues.map(queue => {
    const active = queue.id === tab?.id;
    const members = active ? overview.members : overview.otherQueueMemberIds?.[queue.id];
    const expected = active ? overview.members?.map(member => member.id) : overview.otherQueueMemberIds?.[queue.id];
    return [queue.id, { members, expected, ids: new Set(expected), label: queueLabel(overview.queues, queue) }];
  }));

  return (id: string, actions: SpecActions, queueId = tab?.id) => {
    const queue = queueId ? destinations.get(queueId) : undefined;
    const holding = findHoldingQueue(overview, id);
    const hiddenReason = queueId && !queue ? enqueueRefuseReason(overview, queueId) : undefined;
    const reason = overview.status === "offline" ? "Canopy daemon unreachable. Use Retry to retry."
      : !queue ? (hiddenReason ?? "No visible queues. Create a queue to add specs.")
      : overview.graphsUnavailable ? "Queue bindings unavailable. Use Retry to retry."
      : !queue.expected || overview.queueError || (!holding && !knownMembership)
        ? "Queue membership unavailable. Use Retry to retry."
      : pending || overview.clearingId ? "Updating queue…" : undefined;
    const entry = actions.get(id);
    const adding = update?.action === "add" && update.queueId === queueId &&
      update.projectHash === overview.projectHash && update.specId === id;
    const waiting = entry && !entry.result;
    const confirmed = entry?.result?.ok && entry.action === "queue" && entry.queueId === queueId
      && entry.members === queue?.members;
    const queued = !!holding || confirmed;
    const holdingLabel = holding?.label ?? queue?.label;
    const disabled = reason ?? (waiting ? "Spec action in progress."
      : queued ? `Already queued in ${holdingLabel}` : undefined);
    return {
      queued: !!queued,
      draggable: !reason && !waiting && !queued,
      error: adding && update.error ? queue?.label + " — " + update.error : undefined,
      success: adding && !pending && !update.error ? "Added to " + queue?.label : undefined,
      adding: adding && pending,
      pending: !!(pending && update.specId === id),
      label: (adding && pending) || waiting && entry.action === "queue" ? "Queueing…" : queued ? "Queued" : "Add",
      destination: queued ? holdingLabel : queue?.label,
      hint: disabled ?? `Add to ${queue?.label || "Queue"}`,
      disabled: !!disabled,
      result: entry?.queueId !== queueId || entry?.fromReader || (entry?.result?.ok && !confirmed) ? undefined : entry?.result,
      add() {
        if (disabled || !queue?.expected || !queueId) return;
        const request: QueueRequest = { action: "add", specId: id, projectHash: overview.projectHash,
          queueId, requestId: crypto.randomUUID(), beforeSpecId: null, expected: queue.expected };
        if (change) change(request);
        else postMessage({ type: "changeQueue", change: request });
        return request.requestId;
      },
    };
  };
}

/** Selected-queue Dashboard Backlog enqueue (FEAT-66). Same contract as strip/tab DnD. */
export function dashboardQueue(
  overview: ProjectOverviewSnapshot,
  update?: QueueUpdate,
  change?: (request: QueueRequest) => void,
) {
  return queueDestination(overview, update, change);
}
