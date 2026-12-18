import { useEffect, useMemo, useReducer } from "react";
import {
  selectedQueue, type QueueRequest, buildSpecActionRequest,
  type ExtToWebviewMessage, type ProjectOverviewSnapshot, type QueueUpdate, type SpecRunGraphOption,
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
        (message.queueId && entry.queueId !== message.queueId)) return;
    entry.reader?.(message);
    this.entries.set(message.specId, { ...entry, reader: undefined, result: message, members: message.ok ? other?.[entry.queueId] ?? members : undefined });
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

export function dashboardQueue(overview: ProjectOverviewSnapshot, update?: QueueUpdate, change?: (request: QueueRequest) => void) {
  const queue = selectedQueue(overview);
  const pending = update?.pending && update.projectHash === overview.projectHash && update.queueId === queue?.id;
  const ids = new Set(overview.members?.map(member => member.id));
  const reason = overview.status === "offline" ? "Canopy daemon unreachable. Use Refresh to retry."
    : !queue ? "No queue available."
    : overview.graphsUnavailable ? "Queue bindings unavailable. Refresh to retry."
    : !overview.members || overview.queueError ? "Queue membership unavailable. Refresh to retry."
    : pending || overview.clearingId ? "Updating queue…" : undefined;

  return (id: string, actions: SpecActions) => {
    const entry = actions.get(id);
    const adding = update?.action === "add" && update.queueId === queue?.id &&
      update.projectHash === overview.projectHash && update.specId === id;
    const waiting = entry && !entry.result;
    const confirmed = entry?.result?.ok && entry.action === "queue" && entry.queueId === queue?.id
      && entry.members === overview.members;
    const queued = ids.has(id) || confirmed;
    const disabled = reason ?? (waiting ? "Spec action in progress." : queued ? "Already queued." : undefined);
    return {
      error: adding ? update.error : undefined,
      pending: !!(adding && pending),
      label: (adding && pending) || waiting && entry.action === "queue" ? "Queueing…" : queued ? "Queued" : "Add",
      destination: queue?.name,
      hint: disabled ?? `Add to ${queue?.name || "Queue"}`,
      disabled: !!disabled,
      result: entry?.fromReader || (entry?.result?.ok && !confirmed) ? undefined : entry?.result,
      add() {
        if (disabled || !queue) return;
        const request: QueueRequest = { action: "add", specId: id, projectHash: overview.projectHash,
          queueId: queue.id, requestId: crypto.randomUUID(), beforeSpecId: null, expected: overview.members!.map(m => m.id) };
        if (change) change(request);
        else postMessage({ type: "changeQueue", change: request });
      },
    };
  };
}

// The reader and drag target the selected tab. Only the embedded Add targets a graph.
export function graphQueue(overview: ProjectOverviewSnapshot, update?: QueueUpdate) {
  const tab = selectedQueue(overview);
  const memberships = new Map(Object.entries(overview.otherQueueMemberIds ?? {})
    .map(([id, ids]) => [id, new Set(ids)] as const));
  if (tab && overview.members && !overview.queueError) {
    memberships.set(tab.id, new Set(overview.members.map(member => member.id)));
  }
  return (id: string, actions: SpecActions, graph?: SpecRunGraphOption) => {
    const queueId = graph?.queueId;
    const destination = graph?.queueName || overview.queues.find(q => q.id === queueId)?.name;
    const ids = queueId ? memberships.get(queueId) : undefined;
    const entry = actions.get(id);
    const waiting = entry && !entry.result;
    const matching = entry && entry.queueId === queueId;
    const members = queueId === tab?.id ? overview.members : queueId && overview.otherQueueMemberIds?.[queueId];
    const confirmed = matching && entry.action === "queue" && entry.result?.ok && entry.members === members;
    const queued = ids?.has(id) || confirmed;
    const updating = update?.projectHash === overview.projectHash && update.pending &&
      (update.queueId === queueId || update.specId === id);
    const reason = overview.status === "offline" ? "Canopy daemon unreachable. Use Refresh to retry."
      : overview.graphsUnavailable ? "Queue bindings unavailable. Refresh to retry."
      : !graph ? "No graphs available."
      : !queueId ? "No queue bound to this graph."
      : !ids ? "Queue membership unavailable. Refresh to retry."
      : updating || overview.clearingId ? "Updating queue…"
      : waiting ? "Spec action in progress."
      : queued ? "Already queued." : undefined;
    return {
      destination,
      error: update?.projectHash === overview.projectHash && update.action === "add" &&
        update.specId === id && update.queueId === queueId ? update.error : undefined,
      hint: reason ?? `Add to ${destination || "Queue"}`,
      disabled: !!reason,
      label: waiting && matching && entry.action === "queue" ? "Queueing…" : queued ? "Queued" : "Add",
      result: matching && entry.graphId === graph?.id && !entry.fromReader && (!entry.result?.ok || confirmed)
        ? entry.result : undefined,
      add() {
        if (!reason) actions.submit(id, "queue", graph);
      },
    };
  };
}
