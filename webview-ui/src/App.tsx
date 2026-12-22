import { flushSync } from "react-dom";
import { selectedQueue, chatParentKey } from "@shared/protocol";
import { useCallback, useReducer, useRef, useEffect, useState } from "react";
import type {
  AiProviderStatus,
  ChatMessage,
  ChatScope,
  ChatThreadSummary,
  ExtToWebviewMessage,
  ProjectEventsSnapshot,
  ProjectKnowledgeSnapshot,
  ProjectOverviewSnapshot,
  QueueRequest, QueueUpdate,
  SpecDetail,
  ToolCallRecord,
  WebviewToExtMessage,
  WebviewKind,
  WorkspaceTabId,
} from "@shared/protocol";

import { useExtensionMessage } from "./hooks/useExtensionMessage";
import { postMessage } from "./vscodeApi";
import { ChatView } from "./components/ChatView";
import { PanelView } from "./components/PanelView";

function readBoot(): { view: WebviewKind; scope: ChatScope | null } {
  const root = document.getElementById("root");
  const viewAttr = root?.dataset.view;
  const view: WebviewKind = viewAttr === "chat" ? "chat" : "panel";
  let scope: ChatScope | null = null;
  const scopeAttr = root?.dataset.scope;
  if (scopeAttr) {
    try {
      scope = JSON.parse(decodeURIComponent(scopeAttr)) as ChatScope;
    } catch {
      // keep default
    }
  }
  return { view, scope };
}

interface KnowledgeState {
  removals?: ReadonlyMap<string, string>;
  projectHash?: string;
  knowledge?: ProjectKnowledgeSnapshot;
}

export function knowledgeState(
  state: KnowledgeState,
  message: Extract<ExtToWebviewMessage, { type: "init" | "projectOverview" | "projectKnowledge" | "knowledgeRemovalResult" }>
    | Extract<WebviewToExtMessage, { type: "removeKnowledgeEntry" }>,
): KnowledgeState {
  if (message.type === "init") return {};
  if (message.type === "projectOverview") {
    const { projectHash } = message.overview;
    return state.projectHash === projectHash ? state : { projectHash };
  }
  if (message.type !== "projectKnowledge") {
    if (message.projectHash !== state.projectHash) return state;
    const removals = new Map(state.removals);
    if (message.type === "removeKnowledgeEntry") {
      removals.set(message.entryId, message.requestId);
    } else {
      if (removals.get(message.entryId) !== message.requestId) return state;
      removals.delete(message.entryId);
    }
    return { ...state, removals };
  }
  return message.knowledge.projectHash === state.projectHash
    ? { ...state, knowledge: message.knowledge }
    : state;
}

export function retainConfirmed(previous: ProjectOverviewSnapshot | undefined, next: ProjectOverviewSnapshot) {
  if (!previous || previous.projectHash !== next.projectHash || !previous.members ||
      !(next.queueError || next.status === "offline") ||
      (next.queues.length && selectedQueue(next)?.id !== selectedQueue(previous)?.id)) return next;
  return { ...next, selectedQueueId: previous.selectedQueueId, queues: previous.queues, members: previous.members,
    removalFailures: previous.removalFailures,
    queueError: next.queueError ?? "Daemon offline" };
}

/** Insert a live think bubble before the trailing assistant of this turn. */
export function upsertChatMessage(
  messages: ChatMessage[],
  incoming: ChatMessage,
): ChatMessage[] {
  const idx = messages.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const next = [...messages];
    next[idx] = incoming;
    return next;
  }
  if (incoming.role === "think") {
    const last = messages[messages.length - 1];
    if (last?.role === "assistant") {
      return [...messages.slice(0, -1), incoming, last];
    }
  }
  return [...messages, incoming];
}

export function App() {
  const boot = readBoot();
  const [view, setView] = useState<WebviewKind>(boot.view);
  const [scope, setScope] = useState(boot.scope);
  const pending = useRef<QueueRequest>();
  const [preferred, setPreferred] = useState(new Map<string, string>());
  const [update, setUpdate] = useState<QueueUpdate>();
  const [failure, setFailure] = useState<string>();
  const [overview, setOverview] = useState<ProjectOverviewSnapshot | undefined>();
  const [overviewLoading, setOverviewLoading] = useState(false);
  const project = useRef<string | undefined>(undefined);
  const [{ knowledge, removals }, dispatchKnowledge] = useReducer(knowledgeState, {});
  const [events, setEvents] = useState<ProjectEventsSnapshot | undefined>();
  const [specDetail, setSpecDetail] = useState<SpecDetail | undefined>();
  const [tabLoading, setTabLoading] = useState<
    Partial<Record<WorkspaceTabId | "specDetail", boolean>>
  >({});
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [toolCalls, setToolCalls] = useState<Record<string, ToolCallRecord>>({});
  const [aiStatus, setAiStatus] = useState<AiProviderStatus | undefined>();
  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const current = useRef(boot.scope);
  const historyId = useRef<string | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<"read" | "write">();

  const onMessage = useCallback((message: ExtToWebviewMessage) => {
    if ("scope" in message && message.scope && message.type !== "scopeChanged" && message.type !== "init") {
      if (!current.current || chatParentKey(message.scope) !== chatParentKey(current.current)) {
        return;
      }
      if (message.type !== "chatList" && message.type !== "chatBusy" &&
          message.scope.chatId !== current.current.chatId) return;
    }
    switch (message.type) {
      case "init":
        setView(message.view);
        if (message.scope) {
          setScope(message.scope);
        }
        if (message.item) {
          project.current = message.item.id;
          pending.current = undefined;
          setUpdate(undefined);
          setOverview(undefined);
          setFailure(undefined);
          setTabLoading({});
          setOverviewLoading(true);
          dispatchKnowledge(message);
          setEvents(undefined);
          setSpecDetail(undefined);
        }
        break;
      case "aiStatus":
        setAiStatus(message.status);
        break;
      case "specActionResult":
        if (message.ok && message.action === "queue" && message.graphId && message.queueId) {
          const key = JSON.stringify([message.projectHash, message.queueId]);
          const id = message.graphId;
          setPreferred(old => new Map(old).set(key, id));
        }
        break;
      case "queueResult": {
        const request = pending.current;
        const result = message.update;
        if (!request || request.requestId !== result.requestId ||
            request.projectHash !== result.projectHash) break;
        // Graph-targeted add may omit queueId pre-create; match requestId only then.
        if (request.queueId && result.queueId && request.queueId !== result.queueId) break;
        pending.current = undefined;
        const requestGraphId = "graphId" in request ? request.graphId : undefined;
        if (!result.error && request.action === "add" && requestGraphId && result.queueId) {
          const key = JSON.stringify([request.projectHash, result.queueId]);
          setPreferred(old => new Map(old).set(key, requestGraphId));
        }
        setUpdate({ ...result, action: request.action, graphId: requestGraphId ?? result.graphId });
        break;
      }
      case "overviewFailed":
        if (project.current && message.projectHash !== project.current) break;
        project.current = message.projectHash;
        setOverviewLoading(false);
        setFailure(message.error);
        setOverview(old => old && { ...old, clearingId: undefined, queueError: message.error });
        break;
      case "projectOverview":
        if (project.current && project.current !== message.overview.projectHash) break;
        project.current = message.overview.projectHash;
        // A replacement queue must not inherit the previous queue's lock or late replies.
        if (message.overview.queues.length || (!message.overview.queueError && message.overview.status !== "offline")) {
          const queueId = selectedQueue(message.overview)?.id;
          const request = pending.current;
          const graphAddPending = request?.action === "add" && "graphId" in request && !!request.graphId && !request.queueId;
          const visibleAppend = request?.action === "add" && request.beforeSpecId === null &&
            !!request.queueId && message.overview.queues.some(q => q.id === request.queueId);
          if (!graphAddPending && !visibleAppend && request?.queueId !== queueId) pending.current = undefined;
          setUpdate(old => {
            if (graphAddPending && old?.requestId === request?.requestId) return old;
            return old?.queueId === queueId || (visibleAppend && old?.requestId === request.requestId)
              ? old : undefined;
          });
        }
        setFailure(undefined);
        setOverview(old => retainConfirmed(old, message.overview));
        dispatchKnowledge(message);
        setOverviewLoading(false);
        break;
      case "knowledgeRemovalResult":
      case "projectKnowledge":
        dispatchKnowledge(message);
        break;
      case "projectEvents":
        setEvents(message.events);
        break;
      case "specDetail":
        if (message.projectHash === project.current) setSpecDetail(message.spec);
        break;
      case "workspaceLoading":
        if (message.projectHash !== project.current) break;
        if (message.tab === "specDetail" && message.loading) setSpecDetail(undefined);
        setTabLoading((prev) => ({
          ...prev,
          [message.tab]: message.loading,
        }));
        break;
      case "chatStorage":
        setStorageError(message.error);
        break;
      case "scopeChanged":
        current.current = message.scope;
        historyId.current = undefined;
        setReady(false);
        setStorageError(undefined);
        setThreads([]);
        setActiveChatId(undefined);
        setScope(message.scope);
        setMessages([]);
        setToolCalls({});
        setBusy(false);
        break;
      case "chatList":
        if (message.activeChatId !== message.scope.chatId) return;
        if (historyId.current !== message.activeChatId) {
          historyId.current = undefined;
          setReady(false);
          setMessages([]);
          setToolCalls({});
        }
        current.current = message.scope;
        setScope(message.scope);
        setThreads(message.threads);
        setActiveChatId(message.activeChatId);
        setBusy(
          message.threads.find((t) => t.id === message.activeChatId)?.busy ??
            false,
        );
        break;
      case "chatHistory":
        historyId.current = message.scope.chatId;
        setScope(message.scope);
        setMessages(message.messages);
        setToolCalls({});
        break;
      case "chatBusy":
        if (message.chatId === current.current?.chatId && historyId.current === message.chatId) {
          setBusy(message.busy);
          setReady(true);
        }
        setThreads((prev) =>
          prev.map((thread) =>
            thread.id === message.chatId
              ? { ...thread, busy: message.busy }
              : thread,
          ),
        );
        break;
      case "chatMessage":
        setMessages((prev) => upsertChatMessage(prev, message.message));
        break;
      case "chatChunk":
        setMessages((prev) =>
          prev.map((m) =>
            m.id === message.messageId
              ? { ...m, content: m.content + message.chunk }
              : m,
          ),
        );
        break;
      case "toolCallUpdated":
        setToolCalls((prev) => ({
          ...prev,
          [message.toolCall.id]: message.toolCall,
        }));
        setMessages((prev) =>
          prev.map((m) => {
            if (!m.toolCalls) {
              return m;
            }
            return {
              ...m,
              toolCalls: m.toolCalls.map((tc) =>
                tc.id === message.toolCall.id ? message.toolCall : tc,
              ),
            };
          }),
        );
        break;
      case "error":
        console.error(message.message);
        break;
    }
  }, []);

  useExtensionMessage(onMessage);

  useEffect(() => {
    postMessage({ type: "ready" });
  }, []);

  if (view === "chat") {
    if (!scope) {
      return <div className="empty" role="status">Open a Canopy project to use Project Chat.</div>;
    }
    return (
      <div className="app">
        {storageError && (
          <div className="chat-error" role="alert">
            {storageError === "read"
              ? "Chat history couldn’t be opened. Saved data is unchanged."
              : "Changes aren’t saved. They may be lost on restart. Deleted chats may return."}
            <button onClick={() => postMessage({ type: "retryChats", scope })}>Retry</button>
          </div>
        )}
        {!ready && !storageError && <div aria-busy="true">Restoring chats…</div>}
        <div style={{ display: ready && storageError !== "read" ? "contents" : "none" }}>
          <ChatView
            key={chatParentKey(scope)}
            ready={ready && storageError !== "read"}
            scope={scope}
            messages={messages}
            toolCalls={toolCalls}
            aiStatus={aiStatus}
            threads={threads}
            activeChatId={activeChatId}
            busy={busy}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <PanelView key={project.current}
        failure={failure}
        projectId={project.current}
        update={update}
        preferredId={preferred.get(JSON.stringify([overview?.projectHash, overview && selectedQueue(overview)?.id]))}
        onRetry={retry => postMessage({ type: "retryRemoval", retry })}
        onChangeQueue={change => {
          if (pending.current) return;
          pending.current = change;
          setUpdate({
            projectHash: change.projectHash,
            queueId: change.queueId ?? "",
            requestId: change.requestId,
            graphId: "graphId" in change ? change.graphId : undefined,
            action: change.action,
            specId: "specId" in change ? change.specId : undefined,
            pending: true,
          });
          postMessage({ type: "changeQueue", change });
        }}
        overview={overview}
        overviewLoading={overviewLoading}
        knowledge={knowledge}
        removals={removals}
        onRemove={entryId => {
          if (!knowledge || removals?.has(entryId)) return;
          const request = {
            type: "removeKnowledgeEntry" as const, projectHash: knowledge.projectHash,
            entryId, requestId: crypto.randomUUID(),
          };
          flushSync(() => dispatchKnowledge(request));
          postMessage(request);
        }}
        events={events}
        requestSpecDetail={(projectHash, specId) => {
          setSpecDetail(undefined);
          setTabLoading(prev => ({ ...prev, specDetail: true }));
          postMessage({ type: "requestSpecDetail", projectHash, specId });
        }}
        specDetail={specDetail}
        tabLoading={tabLoading}
      />
    </div>
  );
}
