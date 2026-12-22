/** Shared contracts between Extension Host and Webview UI. Zero runtime deps. */

export type WebviewKind = "panel" | "chat";

export type ChatScope =
  | { kind: "general"; chatId?: string }
  | { kind: "context"; contextId: string; label: string; chatId?: string }
  | { kind: "item"; itemId: string; label: string; chatId?: string };

export type ToolCallStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "denied";

export interface ToolCallRecord {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  status: ToolCallStatus;
  result?: string;
  error?: string;
}

export type ChatRole = "user" | "assistant" | "system" | "tool" | "think";

/** Persisted / transcript attachment metadata (no raw base64 blobs). */
export interface ChatAttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "image" | "text";
  /** Small data-URL preview for images when under the preview cap. */
  previewDataUrl?: string;
}

/** One-shot payload from webview → host on send (cleared after materialize). */
export interface ChatAttachmentPayload {
  id: string;
  name: string;
  mime: string;
  size: number;
  base64: string;
}

export interface ChatMessage {
  interrupted?: boolean;
  id: string;
  role: ChatRole;
  content: string;
  timestamp: number;
  toolCalls?: ToolCallRecord[];
  /** AI provider that produced this assistant message, when applicable. */
  provider?: string;
  /** User-message attachments (metadata + optional small preview only). */
  attachments?: ChatAttachmentMeta[];
}

export interface ChatThreadSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  busy: boolean;
  /** Parent and chat identity for this thread. */
  scope?: ChatScope;
}

export type AiProviderChoice = string;

export interface AiModelOption {
  id: string;
  label: string;
}

export interface AiProviderOption {
  id: AiProviderChoice;
  label: string;
  available: boolean;
}

export interface AiProviderStatus {
  modelTarget?: string;
  modelRevision?: number;
  enabled: boolean;
  configuredProvider: AiProviderChoice;
  activeProvider?: string;
  notice?: string;
  selectedModel: string;
  providers: AiProviderOption[];
  models: AiModelOption[];
  modelsLoading?: boolean;
  modelsError?: string;
}

export interface CanopyItem {
  id: string;
  label: string;
  description?: string;
  children?: CanopyItem[];
}

export type ProjectOverviewStatus = "active" | "queued" | "idle" | "offline";

export interface ProjectOverviewCounts {
  active: number;
  queued: number;
  done: number;
  failed: number;
  skipped: number;
  total: number;
}

export interface ProjectOverviewSpec {
  id: string;
  code?: string;
  name: string;
  scope?: string;
  status: string;
  graphId?: string;
  graphName?: string;
}

export interface ProjectOverviewScopeCount {
  scope: string;
  count: number;
}

export interface ProjectOverviewGraph {
  /** True when queueId came from a unique name match (including FEAT-62 same-named preference). */
  queueIdInferred?: boolean;
  id: string;
  name: string;
  status: string;
  queueId?: string;
  queueName?: string;
  currentNode?: string;
  /** Null when resolution was attempted but no safe label was found. */
  currentNodeName?: string | null;
  /** Live graph current_spec when the daemon provides it. */
  currentSpec?: string;
  blocked: boolean;
  blocker?: string;
  createdAt?: string;
  /** Present when list/get returned a mapped 3.3 `pending_approval` object. */
  pendingApproval?: GraphPendingApproval;
}

export interface ProjectOverviewQueue {
  hideBlockReason?: string;
  id: string;
  name: string;
  graphName?: string;
  /**
   * Active (non-terminal) membership count for this visible queue.
   * Omitted when membership was not read successfully; `0` when known empty/all-terminal.
   */
  activeCount?: number;
}

export interface ProjectOverviewActivity {
  id: string;
  when: string;
  source: string;
  message: string;
  kind?: string;
}

export interface ProjectOverviewSignal {
  id: string;
  title: string;
  body: string;
}

export interface QueueMember {
  id: string;
  name: string;
  status: string;
}

/** Terminal failure — Backlog Failed band; still leaves the active Queue. */
export function isFailedSpec(status: string): boolean {
  return status === "failed";
}

/** Success-terminal only — Backlog Done band (never includes failed). */
export function isDoneSpec(status: string): boolean {
  return status === "completed";
}

/** Dashboard Backlog hides completed and skipped. Failed stays visible. */
export function isDashboardHiddenSpec(status: string): boolean {
  return isDoneSpec(status) || status === "skipped";
}

// Skipping ends queue membership but leaves the work on the Backlog tab.
// Failed also leaves the Queue and lands in Failed, not Done.
export function isTerminalSpec(status: string): boolean {
  return isDoneSpec(status) || isFailedSpec(status) || status === "skipped";
}

/** Daemon add_spec refusal tied to terminal/non-pending status — reopen then retry once. */
export function isStatusRefusal(message: string): boolean {
  // Transport errors such as "connection failed" and HTTP status codes aren't spec states.
  return /\b(?:status|state)\s*(?:is|=|:)?\s*["']?(?:failed|completed|terminal|skipped)\b/i.test(message) ||
    /\b(?:failed|completed|terminal|skipped) specs?\b/i.test(message) ||
    /\bspec (?:must be pending|is (?:not pending|failed|completed|terminal|skipped))\b|\bonly pending specs?\b/i.test(message);
}

export type CleanupRetry = { projectHash: string; queueId: string; specId: string };

export interface QueueChange {
  projectHash: string;
  /**
   * Required for move. For Dashboard Backlog add with `graphId`, optional until the host
   * resolves or creates the same-named queue (FEAT-62).
   */
  queueId?: string;
  requestId: string;
  graphId?: string;
  action: "add" | "move";
  specId: string;
  expected: string[];
  beforeSpecId: string | null;
}

type QueueIdentity = { projectHash: string; queueId: string; requestId: string };
export type QueueRemove = QueueIdentity & Pick<QueueChange, "specId" | "expected"> & { action: "remove" };
export type QueueRequest = QueueChange | QueueRemove | (QueueIdentity & {
  action: "start" | "stop";
  graphId: string;
  preferredId?: string;
  specId?: never;
});

export function orderedGraphs(graphs: ProjectOverviewGraph[]) {
  const priority = (g: ProjectOverviewGraph) => Number(processorBusy(g));
  return [...graphs].sort((a, b) => priority(b) - priority(a) || a.name.localeCompare(b.name));
}

export type ProjectQueueRequest = { projectHash: string; requestId: string } & (
  | { action: "create"; name: string }
  | { action: "select" | "hide" | "show"; queueId: string }
);

export function selectedQueue(snapshot: ProjectOverviewSnapshot) {
  return snapshot.selectedQueueId === undefined ? snapshot.queues?.[0]
    : snapshot.queues.find(q => q.id === snapshot.selectedQueueId);
}

/** Exact refuse copy when enqueue targets a project-hidden queue. */
export const PROJECT_HIDDEN_QUEUE_REASON = "Queue hidden from this project";

/** Enqueue destination iff the id appears in the project's visible overview queues. */
export function isProjectEnqueueDestination(
  snapshot: Pick<ProjectOverviewSnapshot, "queues">,
  queueId: string,
): boolean {
  return snapshot.queues.some(queue => queue.id === queueId);
}

/**
 * Why `queueId` cannot be an enqueue destination.
 * Hide wording only when the id is in `hiddenQueues`; unknown ids get refresh copy.
 */
export function enqueueRefuseReason(
  snapshot: Pick<ProjectOverviewSnapshot, "queues" | "hiddenQueues">,
  queueId: string,
): string | undefined {
  if (isProjectEnqueueDestination(snapshot, queueId)) return;
  if (snapshot.hiddenQueues.some(queue => queue.id === queueId)) {
    return PROJECT_HIDDEN_QUEUE_REASON;
  }
  return "Queue unavailable. Refresh and try again.";
}

export function hideQueueBlockReason(snapshot: ProjectOverviewSnapshot) {
  const queue = selectedQueue(snapshot);
  if (!queue || snapshot.queueError || snapshot.status === "offline" ||
      snapshot.graphsUnavailable || !snapshot.members) return "Refresh to check queue status";
  if (snapshot.members.some(m => !isTerminalSpec(m.status))) return "Finish or remove active members first";
  if (snapshot.graphs.some(g => g.queueId === queue.id && processorBusy(g))) return "Stop all queue processors first";
}

export function queueProcessor(snapshot: ProjectOverviewSnapshot, preferredId?: string) {
  const id = selectedQueue(snapshot)?.id;
  if (!id || snapshot.graphsUnavailable) return;
  const matches = orderedGraphs(snapshot.graphs.filter(g => g.queueId === id));
  return matches.find(g => g.id === preferredId) ?? matches[0];
}

/** Bound processor for a queue tab — orderedGraphs[0], never preferredId (FEAT-61). */
export function queueBoundProcessor(snapshot: ProjectOverviewSnapshot, queueId: string) {
  if (snapshot.graphsUnavailable) return;
  return orderedGraphs(snapshot.graphs.filter(g => g.queueId === queueId))[0];
}

export type QueueTabProcessorStatus = "blocked" | "paused" | "running" | "awaiting_approval";

/** Tab status icon family: blocked → paused → awaiting_approval → running; idle/completed/failed → none. */
export function queueTabProcessorStatus(
  graph: Pick<ProjectOverviewGraph, "status" | "blocked">,
): QueueTabProcessorStatus | undefined {
  if (effectiveGraphStatus(graph.status, graph.blocked) === "blocked" || graph.blocked === true) {
    return "blocked";
  }
  if (/^(paused|pausing|pause[_ -]pending)$/i.test(graph.status)) return "paused";
  if (isAwaitingApprovalGraphStatus(graph.status)) return "awaiting_approval";
  if (isBusyGraphStatus(graph.status, graph.blocked)) return "running";
}

export function processorBusy(graph: Pick<ProjectOverviewGraph, "status" | "blocked">) {
  return isBusyGraphStatus(graph.status, graph.blocked) ||
    /^(blocked|pausing|pause[_ -]pending)$/i.test(graph.status);
}

/** True when Queue Stop must stay disabled: idle/unoccupied, or a 3.3 park that refuses pause. */
export function queueStopDisabled(graph: Pick<ProjectOverviewGraph, "status" | "blocked">) {
  return !processorBusy(graph) || isAwaitingApprovalGraphStatus(graph.status);
}

export function queueRemovalBlockReason(snapshot: ProjectOverviewSnapshot, specId: string) {
  const head = snapshot.members?.find(member => !isTerminalSpec(member.status));
  if (head?.id !== specId) return;
  if (snapshot.graphsUnavailable) return "Refresh to check queue status";
  if (snapshot.graphs.some(graph => graph.queueId === selectedQueue(snapshot)?.id && processorBusy(graph))) {
    return "Stop the queue before removing the first item";
  }
}

export type QueueUpdate = {
  projectHash: string;
  /** May be empty for graph-targeted add before the host resolves the same-named queue. */
  queueId: string;
  requestId: string;
  graphId?: string;
  action?: QueueRequest["action"];
  specId?: string;
  pending: boolean;
  error?: string;
};

export interface ProjectOverviewSnapshot {
  specsUnavailable?: boolean;
  graphsUnavailable?: boolean;
  queueError?: string;
  members?: QueueMember[];
  /** Other visible queues and explicit graph bindings. Missing entries mean membership is unknown. */
  otherQueueMemberIds?: Record<string, string[]>;
  clearingId?: string;
  removalFailures?: { id: string; error: string; attempt: number }[];
  projectHash: string;
  name: string;
  path: string;
  status: ProjectOverviewStatus;
  daemonLabel: string;
  callout?: string;
  counts: ProjectOverviewCounts;
  specs: ProjectOverviewSpec[];
  specsByScope: ProjectOverviewScopeCount[];
  graphs: ProjectOverviewGraph[];
  selectedQueueId?: string;
  queues: ProjectOverviewQueue[];
  hiddenQueues: { id: string; name: string }[];
  activity: ProjectOverviewActivity[];
  signalsUnavailable?: boolean;
  signals: ProjectOverviewSignal[];
  updatedAt: number;
}

export type WorkspaceTabId =
  | "dashboard"
  | "queues"
  | "backlog"
  | "graph"
  | "knowledge"
  | "events";

export interface SpecNote {
  id: string;
  author: string;
  kind: string;
  when: string;
  summary: string;
  body: string;
}

export interface SpecSection {
  id: string;
  title: string;
  body: string;
}

/** Project graph a spec can run/queue against (FEAT-5 / FEAT-7). */
export interface SpecRunGraphOption {
  id: string;
  name: string;
  status: string;
  queueId?: string;
  queueName?: string;
  blocked: boolean;
  /** True when graph is actively executing another run. */
  busy: boolean;
  /** Reason Run now is disabled; omit when eligible. */
  runDisabledReason?: string;
  /** Reason Add to queue is disabled; omit when eligible. */
  queueDisabledReason?: string;
}

/**
 * One graph-level execution. `id` is daemon-minted only — never synthesize
 * client-side. Missing `id` means legacy / unknown binding.
 */
export interface GraphExecution {
  id?: string;
  graphId: string;
  graphName?: string;
  specId?: string;
  specCode?: string;
  specName?: string;
  status: string;
  startedAt?: string;
  completedAt?: string;
  queueId?: string;
  revision?: string;
  attemptCount: number;
  attemptIds: string[];
}

export interface SpecDetail {
  id: string;
  code?: string;
  name: string;
  status: string;
  scope?: string;
  type?: string;
  workdir?: string;
  graphId?: string;
  graphName?: string;
  commitMessage?: string;
  description: string;
  sections: SpecSection[];
  notes: SpecNote[];
  /** Project-scoped graphs for Run / Queue controls. */
  projectGraphs?: SpecRunGraphOption[];
  /** Executions that ran this spec, newest first. */
  linkedExecutions?: GraphExecution[];
}

export interface KnowledgeEntry {
  linkedFromAnotherProject?: boolean;
  id: string;
  title: string;
  body: string;
  kind: string;
  tags: string[];
  importance?: string;
  updatedAt?: string;
}

export interface NodeRunEntry {
  id: string;
  graphId: string;
  graphName?: string;
  nodeId: string;
  nodeName: string;
  nodeKind?: string;
  specId?: string;
  specCode?: string;
  specName?: string;
  /** Daemon execution id when present; never invent one. */
  executionId?: string;
  status: string;
  iteration: number;
  durationMs?: number;
  startedAt?: string;
  completedAt?: string;
  verdict?: string;
  summary?: string;
  error?: string;
}

export type GraphEventLevel = "info" | "success" | "warning" | "error";

export interface GraphEventEntry {
  id: string;
  graphId: string;
  kind: string;
  level: GraphEventLevel;
  timestamp: string;
  when: string;
  specId?: string;
  specCode?: string;
  nodeName?: string;
  summary: string;
  payloadJson?: string;
}

export interface ProjectEventsSnapshot {
  projectHash: string;
  graphId?: string;
  graphName?: string;
  /** Newest-first; at most the latest 100 durable events for the graph. */
  events: GraphEventEntry[];
  updatedAt: number;
}

export type GraphNodeKind =
  | "agent"
  | "check"
  | "quorum"
  | "parallel"
  | "router"
  | "join"
  | "gate"
  | "approval"
  | "deliver"
  | "other";

export interface GraphDagNode {
  id: string;
  label: string;
  kind: GraphNodeKind;
  position?: number;
  model?: string;
  platform?: string;
  command?: string;
  retries?: number;
  lastStatus?: string;
  lastDurationMs?: number;
  lastDurationLabel?: string;
  routes?: Array<{ label: string; fallback?: boolean; edgeId?: string; toNode?: string }>;
  fanout?: string;
  decider?: string;
  policy?: string;
  minPass?: number;
  failFast?: boolean;
  joinOutput?: string;
}

export interface GraphDagEdge {
  id: string;
  from: string;
  to: string;
  condition: string;
  route?: string;
  isBackEdge?: boolean;
}

export interface GraphEnsembleGroup {
  id: string;
  name: string;
  kind?: string;
  joinNodeId?: string;
  memberNodeIds: string[];
}

export interface GraphTopology {
  projectHash: string;
  graphId: string;
  name: string;
  status: string;
  queueName?: string;
  nodeCount: number;
  edgeCount: number;
  runCount: number;
  createdAt?: string;
  nodes: GraphDagNode[];
  edges: GraphDagEdge[];
  /** Ensemble groups for Visualization. Optional so existing fixtures compile. */
  groups?: GraphEnsembleGroup[];
  updatedAt: number;
}

export interface ProjectKnowledgeSnapshot {
  projectHash: string;
  error?: string;
  entries: KnowledgeEntry[];
  updatedAt: number;
}

export interface MembershipChange {
  action: "add" | "up" | "down" | "remove";
  specId: string;
  expected: string[];
}

export interface QueuesRequest {
  projectHash: string;
  requestId: string;
  queueId?: string;
  change?: MembershipChange;
}

export interface QueuesData {
  queues: { id: string; name: string }[];
  selected?: string;
  members: QueueMember[];
  candidates: { id: string; name: string }[];
  candidateError?: string;
}

export interface QueuesResult extends Omit<QueuesRequest, "change"> {
  data?: QueuesData;
  error?: string;
  cancelled?: boolean;
}

interface KnowledgeRemoval {
  projectHash: string;
  entryId: string;
  requestId: string;
}

export type ExtToWebviewMessage =
  | (KnowledgeRemoval & { type: "knowledgeRemovalResult"; status: "removed" | "cancelled" | "refused" | "failed" })
  | { type: "queuesResult"; result: QueuesResult }
  | (ConversationScope & { type: "conversationPage"; page?: ConversationPage; error?: string; retryDelete?: boolean })
  | (StepScope & { type: "stepSnapshot"; snapshot?: StepSnapshot; error?: string })
  | { type: "init"; view: WebviewKind; scope?: ChatScope; item?: CanopyItem }
  | { type: "stateUpdated"; items: CanopyItem[] }
  | { type: "itemUpdated"; item: CanopyItem }
  | { type: "projectQueueResult"; request: ProjectQueueRequest; error?: string }
  | { type: "queueResult"; update: QueueUpdate }
  | { type: "overviewFailed"; projectHash: string; error: string }
  | { type: "projectOverview"; overview: ProjectOverviewSnapshot }
  | {
      type: "specDetail";
      projectHash: string;
      spec: SpecDetail;
    }
  | {
      type: "projectKnowledge";
      knowledge: ProjectKnowledgeSnapshot;
    }
  | {
      type: "projectEvents";
      events: ProjectEventsSnapshot;
    }
  | {
      type: "workspaceLoading";
      projectHash: string;
      tab: WorkspaceTabId | "specDetail";
      loading: boolean;
    }
  | { type: "chatStorage"; scope: ChatScope; error?: "read" | "write" }
  | {
      type: "chatList";
      scope: ChatScope;
      threads: ChatThreadSummary[];
      activeChatId: string;
    }
  | { type: "chatHistory"; scope: ChatScope; messages: ChatMessage[] }
  | { type: "chatMessage"; scope: ChatScope; message: ChatMessage }
  | { type: "chatChunk"; scope: ChatScope; messageId: string; chunk: string }
  | { type: "chatBusy"; scope: ChatScope; chatId: string; busy: boolean }
  | { type: "toolCallUpdated"; scope: ChatScope; toolCall: ToolCallRecord }
  | { type: "scopeChanged"; scope: ChatScope | null }
  | { type: "aiStatus"; status: AiProviderStatus }
  | {
      type: "sendChatResult";
      scope: ChatScope;
      ok: boolean;
      error?: string;
    }
  | {
      type: "clipboardUrisResolved";
      requestId: string;
      files: ClipboardUriFileResult[];
    }
  | {
      type: "specActionResult";
      projectHash: string;
      specId: string;
      action: "run" | "queue";
      ok: boolean;
      message: string;
      graphId?: string;
      queueId?: string;
      /** Present only when the daemon returns a durable execution id. */
      executionId?: string;
    }
  | {
      type: "graphApprovalResult";
      projectHash: string;
      graphId: string;
      requestId: string;
      error?: string;
    }
  | { type: "error"; message: string };

export type ClipboardUriFileResult =
  | {
      ok: true;
      name: string;
      mime: string;
      size: number;
      base64: string;
    }
  | { ok: false; path: string; error: string };

export type WebviewToExtMessage =
  | (KnowledgeRemoval & { type: "removeKnowledgeEntry" })
  | { type: "manageQueues"; request: QueuesRequest }
  | (ConversationScope & { type: "readConversation" | "deleteConversation"; beforeSeq?: number; afterSeq?: number })
  | (StepScope & { type: "readSteps"; attemptId?: string; historyLimit?: number })

  | { type: "closeSteps"; generation: string }
  | { type: "ready" }
  | { type: "selectItem"; itemId: string }
  | { type: "retryRemoval"; retry: CleanupRetry }
  | { type: "projectQueue"; request: ProjectQueueRequest }
  | { type: "changeQueue"; change: QueueRequest }
  | { type: "refreshOverview"; projectHash: string }
  | {
      type: "requestTabData";
      projectHash: string;
      tab: WorkspaceTabId;
      graphId?: string;
    }
  | {
      type: "requestSpecDetail";
      projectHash: string;
      specId: string;
    }
  | {
      type: "runSpecNow";
      projectHash: string;
      specId: string;
      graphId: string;
      queueId: string;
    }
  | {
      type: "queueSpec";
      projectHash: string;
      specId: string;
      graphId: string;
      queueId: string;
    }
  | { type: "runAction"; action: string; args?: Record<string, unknown> }
  | {
      type: "sendChat";
      scope: ChatScope;
      text: string;
      attachments?: ChatAttachmentPayload[];
    }
  | {
      type: "resolveClipboardUris";
      requestId: string;
      uris: string[];
    }
  | { type: "stopChat"; scope: ChatScope }
  | { type: "createChat"; scope: ChatScope }
  | { type: "retryChats"; scope: ChatScope }
  | { type: "deleteChat"; scope: ChatScope; chatId: string }
  | { type: "closeOtherChats"; scope: ChatScope; keepChatId?: string }
  | { type: "selectChat"; scope: ChatScope; chatId: string }
  | { type: "setAiProvider"; provider: AiProviderChoice }
  | { type: "setAiModel"; model: string; revision: number }
  | { type: "refreshModels" }
  | { type: "approveToolCall"; scope: ChatScope; toolCallId: string }
  | { type: "denyToolCall"; scope: ChatScope; toolCallId: string }
  | { type: "notifyUser"; level: "info" | "warn" | "error"; message: string }
  | { type: "log"; level: "info" | "warn" | "error"; message: string }
  | {
      type: "graphApproval";
      projectHash: string;
      graphId: string;
      decision: "approve" | "reject";
      comment?: string;
      requestId: string;
    };

export function chatParentKey(scope: ChatScope): string {
  switch (scope.kind) {
    case "general":
      return "general";
    case "context":
      return `context:${scope.contextId}`;
    case "item":
      return `item:${scope.itemId}`;
  }
}

export function chatScopeKey(scope: ChatScope): string {
  const parent = chatParentKey(scope);
  return scope.chatId ? `${parent}:${scope.chatId}` : parent;
}

export function withChatId(scope: ChatScope, chatId: string): ChatScope {
  switch (scope.kind) {
    case "general":
      return { kind: "general", chatId };
    case "context":
      return {
        kind: "context",
        contextId: scope.contextId,
        label: scope.label,
        chatId,
      };
    case "item":
      return {
        kind: "item",
        itemId: scope.itemId,
        label: scope.label,
        chatId,
      };
  }
}

export function withoutChatId(scope: ChatScope): ChatScope {
  switch (scope.kind) {
    case "general":
      return { kind: "general" };
    case "context":
      return {
        kind: "context",
        contextId: scope.contextId,
        label: scope.label,
      };
    case "item":
      return { kind: "item", itemId: scope.itemId, label: scope.label };
  }
}

export function isExtToWebviewMessage(value: unknown): value is ExtToWebviewMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof (value as { type: unknown }).type === "string"
  );
}

export function isWebviewToExtMessage(value: unknown): value is WebviewToExtMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof (value as { type: unknown }).type === "string"
  );
}

export interface ConversationEvent {
  seq: number;
  role: "Prompt" | "Assistant" | "Tool" | "Result" | "Progress" | "Error" | "stdout" | "stderr";
  text: string;
}

export interface ConversationPage {
  rows: ConversationEvent[];
  state: string;
  epoch: string;
  first: number;
  last: number;
}

export interface ConversationScope extends StepScope {
  nodeId: string;
  executionId?: string;
  attemptId: string;
}

export interface StepAttempt {
  input?: unknown;
  prompt?: string;
  platform?: string | null;
  node_name?: string;
  id: string;
  node_id: string;
  graph_id?: string;
  execution_id?: string;
  /** Daemon-provided spec binding; never invent. */
  spec_id?: string;
  status: string;
  started_at?: string | null;
  completed_at?: string | null;
  summary?: string | null;
  error?: unknown;
  blocker?: unknown;
  output?: unknown;
  result?: unknown;
  checked?: boolean;
  lookupError?: string;
}

/** Mapped 3.3 `pending_approval` from `graph get`. Missing or invalid payloads stay undefined. */
export interface GraphPendingApproval {
  nodeName: string;
  prompt?: string;
  artifacts?: unknown;
  runId?: string;
  nodeId?: string;
  specId?: string;
  requestedAt?: string;
}

export interface StepSnapshot {
  hasOlder?: boolean;
  activeExecutionId?: string;
  /** Current or last spec for Run progress; daemon-provided, never invent. */
  activeSpecId?: string;
  topology: GraphTopology;
  attempts: StepAttempt[];
  truncated: boolean;
  blocker?: unknown;
  events: { id: string; message: string; attemptId?: string }[];
  eventError?: string;
  live: boolean;
  /** Present when `graph get` returned a mapped `pending_approval` object. */
  pendingApproval?: GraphPendingApproval;
}

export interface StepScope {
  projectHash: string;
  graphId: string;
  generation: string;
  sequence: number;
}

export function runningStep(status: string) {
  return /^(running|in_progress|executing|started)$/i.test(status);
}

export function pendingStep(status: string) {
  return /^(pending|queued|waiting|scheduled|ready)$/i.test(status);
}

/** Live Graph/Queue highlight: running work, an open waiting join, or a blocked step. */
export function liveStep(status: string) {
  return runningStep(status) || /^waiting$/i.test(status) || status === "blocked";
}

export function currentAttempts(attempts: StepAttempt[], activeExecutionId?: string) {
  return activeExecutionId
    ? attempts.filter(a => a.execution_id === activeExecutionId)
    : attempts;
}

/** Graph is busy with an in-flight execution (Run now should queue instead). */
export function isBusyGraphStatus(status: string, blocked?: boolean): boolean {
  if (blocked) {
    return true;
  }
  return /^(running|active|in_progress|executing|started|queued|awaiting_approval)$/i.test(status);
}

/** Canopy 3.3 graph park waiting for Approve or Reject. Independent of `blocked`. */
export function isAwaitingApprovalGraphStatus(status: string): boolean {
  return /^awaiting_approval$/i.test(status);
}

/** Primary status label for display; blocked wins over lifecycle status. Raw status stays unchanged for controls. */
export function effectiveGraphStatus(status: string, blocked?: boolean): string {
  return blocked ? "blocked" : status;
}

/** Resolve Run/Queue button disablement without inventing execution ids. */
export function resolveSpecActionState(
  graph: SpecRunGraphOption | undefined,
  pending?: "run" | "queue",
): { runDisabled: boolean; queueDisabled: boolean; hint?: string } {
  if (!graph) {
    return {
      runDisabled: true,
      queueDisabled: true,
      hint: "No graphs in this project",
    };
  }
  return {
    runDisabled: !!pending || !!graph.runDisabledReason,
    queueDisabled: !!pending || !!graph.queueDisabledReason,
    hint: graph.runDisabledReason ?? graph.queueDisabledReason,
  };
}

export type SpecActionRequest = Extract<
  WebviewToExtMessage,
  { type: "runSpecNow" | "queueSpec" }
>;

/**
 * Build the exact webview→host payload for Run now / Add to queue.
 * Returns undefined when the selected graph is ineligible (no silent substitute).
 */
export function buildSpecActionRequest(
  action: "run" | "queue",
  projectHash: string,
  specId: string,
  graph: SpecRunGraphOption | undefined,
): SpecActionRequest | undefined {
  if (!graph) {
    return undefined;
  }
  if (action === "run" && graph.runDisabledReason) {
    return undefined;
  }
  if (action === "queue" && graph.queueDisabledReason) {
    return undefined;
  }
  return {
    type: action === "run" ? "runSpecNow" : "queueSpec",
    projectHash,
    specId,
    graphId: graph.id,
    // Empty when the same-named queue does not exist yet — host resolve-or-creates (FEAT-62).
    queueId: graph.queueId ?? "",
  };
}

/**
 * Group node attempts into graph executions. Known daemon `executionId`s stay
 * separate; attempts without one share an unlabeled bucket per (graph, spec)
 * and keep `id` undefined — never mint client-side UUIDs.
 */
export function groupGraphExecutions(runs: NodeRunEntry[]): GraphExecution[] {
  const buckets = new Map<string, NodeRunEntry[]>();
  for (const run of runs) {
    const key = run.executionId
      ? `id:${run.executionId}`
      : `unknown:${run.graphId}:${run.specId ?? ""}`;
    const list = buckets.get(key) ?? [];
    list.push(run);
    buckets.set(key, list);
  }

  const executions: GraphExecution[] = [];
  for (const [key, members] of buckets) {
    const sorted = members
      .slice()
      .sort((a, b) => timeMs(b.startedAt) - timeMs(a.startedAt));
    const first = sorted[0];
    const startedAt = sorted.reduce<string | undefined>((earliest, row) => {
      if (!row.startedAt) {
        return earliest;
      }
      if (!earliest) {
        return row.startedAt;
      }
      return timeMs(row.startedAt) < timeMs(earliest) ? row.startedAt : earliest;
    }, undefined);
    const completedAt = sorted.every((r) => r.completedAt)
      ? sorted.reduce<string | undefined>((latest, row) => {
          if (!row.completedAt) {
            return latest;
          }
          if (!latest) {
            return row.completedAt;
          }
          return timeMs(row.completedAt) > timeMs(latest) ? row.completedAt : latest;
        }, undefined)
      : undefined;

    executions.push({
      id: key.startsWith("id:") ? first.executionId : undefined,
      graphId: first.graphId,
      graphName: first.graphName,
      specId: first.specId,
      specCode: first.specCode,
      specName: first.specName,
      status: aggregateExecutionStatus(sorted.map((r) => r.status)),
      startedAt,
      completedAt,
      attemptCount: sorted.length,
      attemptIds: sorted.map((r) => r.id),
    });
  }

  return executions.sort((a, b) => timeMs(b.startedAt) - timeMs(a.startedAt));
}

function timeMs(value?: string): number {
  if (!value) {
    return 0;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function aggregateExecutionStatus(statuses: string[]): string {
  if (statuses.some((s) => /^(running|active|in_progress|executing|started)$/i.test(s))) {
    return "running";
  }
  if (statuses.some((s) => /^(fail|failed|error|cancelled|canceled)$/i.test(s))) {
    return "fail";
  }
  if (statuses.length > 0 && statuses.every((s) => /^(pass|passed|success|completed|done)$/i.test(s))) {
    return "pass";
  }
  return statuses[0] ?? "unknown";
}

export function initialAttempt(topology: GraphTopology, attempts: StepAttempt[]) {
  for (const node of topology.nodes) {
    const running = attempts.find(a => a.node_id === node.id && runningStep(a.status));
    if (running) return running;
  }
  return attempts[0];
}
