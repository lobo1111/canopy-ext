import { useEffect, useMemo, useReducer } from "react";
import {
  orderedGraphs, selectedQueue, enqueueRefuseReason, type QueueRequest, buildSpecActionRequest,
  type ExtToWebviewMessage, type ProjectOverviewSnapshot, type QueueUpdate, type SpecRunGraphOption,
  PROJECT_HIDDEN_QUEUE_REASON,
} from "@shared/protocol";
import { postMessage } from "../../vscodeApi";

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

export function queueLabel(queues: ProjectOverviewSnapshot["queues"], queue: ProjectOverviewSnapshot["queues"][number]) {
  const name = queue.name || "Queue";
  return queues.some(other => other.id !== queue.id && (other.name || "Queue") === name)
    ? name + " · " + queue.id.slice(0, 8) : name;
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

/** Same-named visible queue for a graph, if present in the overview. */
export function sameNamedQueue(
  overview: Pick<ProjectOverviewSnapshot, "queues" | "hiddenQueues" | "graphs">,
  graphId: string | undefined,
) {
  const graph = overview.graphs.find(item => item.id === graphId);
  if (!graph) return undefined;
  const hidden = overview.hiddenQueues.find(queue => queue.name === graph.name);
  if (hidden) return { queue: undefined, hidden: true as const, graph, label: graph.name };
  const queue = overview.queues.find(item => item.name === graph.name);
  return {
    queue,
    hidden: false as const,
    graph,
    label: queue ? queueLabel(overview.queues, queue) : graph.name,
  };
}

/** Queue-id enqueue used by Queue strip tab DnD (unchanged FEAT-62 surface). */
export function queueDestination(overview: ProjectOverviewSnapshot, update?: QueueUpdate, change?: (request: QueueRequest) => void) {
  const tab = selectedQueue(overview);
  const pending = update?.pending && update.projectHash === overview.projectHash;
  const destinations = new Map(overview.queues.map(queue => {
    const active = queue.id === tab?.id;
    const members = active ? overview.members : overview.otherQueueMemberIds?.[queue.id];
    const expected = active ? overview.members?.map(member => member.id) : overview.otherQueueMemberIds?.[queue.id];
    return [queue.id, { members, expected, ids: new Set(expected), label: queueLabel(overview.queues, queue) }];
  }));

  return (id: string, actions: SpecActions, queueId = tab?.id) => {
    const queue = queueId ? destinations.get(queueId) : undefined;
    const hiddenReason = queueId && !queue ? enqueueRefuseReason(overview, queueId) : undefined;
    const reason = overview.status === "offline" ? "Canopy daemon unreachable. Use Refresh to retry."
      : !queue ? (hiddenReason ?? "No visible queues. Create a queue to add specs.")
      : overview.graphsUnavailable ? "Queue bindings unavailable. Refresh to retry."
      : !queue.expected || overview.queueError ? "Queue membership unavailable. Refresh to retry."
      : pending || overview.clearingId ? "Updating queue…" : undefined;
    const entry = actions.get(id);
    const adding = update?.action === "add" && update.queueId === queueId &&
      update.projectHash === overview.projectHash && update.specId === id;
    const waiting = entry && !entry.result;
    const confirmed = entry?.result?.ok && entry.action === "queue" && entry.queueId === queueId
      && entry.members === queue?.members;
    const queued = queue?.ids.has(id) || confirmed;
    const disabled = reason ?? (waiting ? "Spec action in progress." : queued ? `Already queued in ${queue?.label}` : undefined);
    return {
      queued: !!queued,
      draggable: !reason && !waiting,
      error: adding && update.error ? queue?.label + " — " + update.error : undefined,
      success: adding && !pending && !update.error ? "Added to " + queue?.label : undefined,
      adding: adding && pending,
      pending: !!(pending && update.specId === id),
      label: (adding && pending) || waiting && entry.action === "queue" ? "Queueing…" : queued ? "Queued" : "Add",
      destination: queue?.label,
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

/** Graph-targeted Backlog Add (FEAT-62): resolve same-named queue on the host. */
export function dashboardQueue(overview: ProjectOverviewSnapshot, update?: QueueUpdate, change?: (request: QueueRequest) => void) {
  const graphs = orderedGraphs(overview.graphs);
  const tab = selectedQueue(overview);
  const pending = update?.pending && update.projectHash === overview.projectHash;
  const destinations = new Map(overview.queues.map(queue => {
    const active = queue.id === tab?.id;
    const members = active ? overview.members : overview.otherQueueMemberIds?.[queue.id];
    const expected = active ? overview.members?.map(member => member.id) : overview.otherQueueMemberIds?.[queue.id];
    return [queue.id, { members, expected, ids: new Set(expected), label: queueLabel(overview.queues, queue) }];
  }));

  return (id: string, actions: SpecActions, graphId = graphs[0]?.id) => {
    const match = sameNamedQueue(overview, graphId);
    const graph = match?.graph;
    const queue = match?.queue;
    const destination = destinations.get(queue?.id ?? "");
    const hiddenReason = match?.hidden ? PROJECT_HIDDEN_QUEUE_REASON
      : (queue?.id && !destination ? enqueueRefuseReason(overview, queue.id) : undefined);
    const reason = overview.status === "offline" ? "Canopy daemon unreachable. Use Refresh to retry."
      : graphs.length === 0 ? "No graphs. Create a graph to add specs."
      : !graph ? "Graph unavailable. Refresh and try again."
      : hiddenReason ? hiddenReason
      : overview.graphsUnavailable ? "Queue bindings unavailable. Refresh to retry."
      : queue && (!destination?.expected || overview.queueError) ? "Queue membership unavailable. Refresh to retry."
      : pending || overview.clearingId ? "Updating queue…" : undefined;
    const entry = actions.get(id);
    const adding = update?.action === "add" && update.projectHash === overview.projectHash && update.specId === id &&
      (update.graphId ? update.graphId === graphId : update.queueId === queue?.id);
    const waiting = entry && !entry.result;
    const confirmed = entry?.result?.ok && entry.action === "queue" &&
      (entry.graphId === graphId || (queue && entry.queueId === queue.id)) &&
      entry.members === (destination?.members ?? overview.members);
    const queued = !!(queue && (destination?.ids.has(id) || confirmed));
    const disabled = reason ?? (waiting ? "Spec action in progress." : queued ? `Already queued in ${match?.label}` : undefined);
    const label = match?.label || graph?.name || "Graph";
    return {
      queued,
      draggable: !reason && !waiting && !!queue,
      error: adding && update.error ? label + " — " + update.error : undefined,
      success: adding && !pending && !update.error ? "Added to " + label : undefined,
      adding: adding && pending,
      pending: !!(pending && update.specId === id),
      label: (adding && pending) || waiting && entry.action === "queue" ? "Queueing…" : queued ? "Queued" : "Add",
      destination: label,
      hint: disabled ?? `Add to ${label}`,
      disabled: !!disabled,
      result: (entry?.graphId !== graphId && entry?.queueId !== queue?.id) || entry?.fromReader ||
        (entry?.result?.ok && !confirmed) ? undefined : entry?.result,
      add() {
        if (disabled || !graph) return;
        if (queue && !destination?.expected) return;
        const request: QueueRequest = {
          action: "add",
          specId: id,
          projectHash: overview.projectHash,
          graphId: graph.id,
          queueId: queue?.id,
          requestId: crypto.randomUUID(),
          beforeSpecId: null,
          expected: destination?.expected ?? [],
        };
        if (change) change(request);
        else postMessage({ type: "changeQueue", change: request });
        return request.requestId;
      },
    };
  };
}
