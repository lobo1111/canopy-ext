import type { ChatStorage } from "./chatStorage";
import { EventEmitter } from "events";
import {
  chatParentKey,
  withChatId,
  withoutChatId,
  type ChatAttachmentPayload,
  type ChatMessage,
  type ChatScope,
  type ChatThreadSummary,
  type ToolCallRecord,
} from "@shared/protocol";
import type { ActionRegistry } from "../tools/actionRegistry";
import type { Logger } from "../output/logger";
import {
  isAiDisabledError,
  isAiUnavailableError,
  type AiAttachmentFile,
  type AiToolBridgeSession,
  type CodexApprovalDecision,
  type CodexApprovalPrompt,
} from "./ai/types";
import { applyCodexApprovalStatus } from "./ai/codexCliProvider";
import type { ChatToolBridge } from "./ai/chatToolBridge";
import {
  AttachmentStaging,
  AttachmentStagingError,
} from "./attachmentStaging";
import { extractToolCallsFromText } from "../skills/toolCallParser";
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_TOTAL_BYTES,
  describeAttachmentError,
  validateAttachmentBatch,
} from "../../shared/attachments";

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmResponse {
  content: string;
  toolCalls?: LlmToolCall[];
  providerId?: string;
}

export interface LlmProvider {
  complete(input: {
    messages: ChatMessage[];
    tools: Array<{
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
    }>;
    scope?: ChatScope;
    cwd?: string;
    skillContext?: string;
    attachmentFiles?: AiAttachmentFile[];
    toolBridge?: AiToolBridgeSession;
    onChunk?: (chunk: string) => void;
    onReplace?: (text: string) => void;
    onThinkStart?: () => void;
    onThinkDelta?: (delta: string) => void;
    onThinkEnd?: () => void;
    signal?: AbortSignal;
    onCodexApproval?: (prompt: CodexApprovalPrompt) => Promise<CodexApprovalDecision>;
  }): Promise<LlmResponse>;
}

export type SkillContextResolver = (scope: ChatScope) => Promise<string | undefined>;

interface ThreadSession {
  id: string;
  title: string;
  scope: ChatScope;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  busy: boolean;
  abortController?: AbortController;
  pendingApprovals: Map<
    string,
    {
      resolve: (approved: boolean) => void;
      toolCall: ToolCallRecord;
    }
  >;
}

interface ParentBucket {
  parentKey: string;
  baseScope: ChatScope;
  activeChatId: string;
  threads: Map<string, ThreadSession>;
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now()}-${idCounter}`;
}

/**
 * Demo LLM provider that simulates tool use so the extension UI can be exercised
 * without an external API key. Kept for unit tests; not wired as a production fallback.
 */
export class DemoLlmProvider implements LlmProvider {
  async complete(input: {
    messages: ChatMessage[];
    tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
    signal?: AbortSignal;
  }): Promise<LlmResponse> {
    if (input.signal?.aborted) {
      throw new Error("Aborted");
    }
    const last = input.messages.filter((m) => m.role === "user").at(-1);
    const text = (last?.content ?? "").toLowerCase();

    if (text.includes("refresh")) {
      return {
        content: "I'll refresh the Canopy projects list.",
        toolCalls: [{ id: nextId("tc"), name: "canopy_refresh", args: {} }],
        providerId: "demo",
      };
    }
    if (text.includes("list") || text.includes("projects")) {
      return {
        content: "Listing Canopy projects.",
        toolCalls: [{ id: nextId("tc"), name: "canopy_list_projects", args: {} }],
        providerId: "demo",
      };
    }
    if (text.includes("summary") || text.includes("summarize") || text.includes("going on")) {
      return {
        content: "Summarizing Canopy projects.",
        toolCalls: [
          { id: nextId("tc"), name: "canopy_project_summary", args: {} },
        ],
        providerId: "demo",
      };
    }
    if (text.includes("output")) {
      return {
        content: "Showing the Canopy Output channel.",
        toolCalls: [{ id: nextId("tc"), name: "canopy_show_output", args: {} }],
        providerId: "demo",
      };
    }

    return {
      content:
        'I\'m the Canopy projects assistant. Try: "list projects", "what\'s going on", "refresh", or "show output".',
      providerId: "demo",
    };
  }
}

export class ChatService {
  private readonly parents = new Map<string, ParentBucket>();
  private readonly emitter = new EventEmitter();
  private cwdResolver: (scope: ChatScope) => string = () => process.cwd();
  private skillContextResolver: SkillContextResolver | undefined;
  private attachmentStaging: AttachmentStaging | undefined;
  private toolBridge: ChatToolBridge | undefined;

  constructor(
    private readonly actionRegistry: ActionRegistry,
    private readonly llm: LlmProvider,
    private readonly logger: Logger,
    private readonly storage?: ChatStorage,
  ) {}

  setCwdResolver(resolver: (scope: ChatScope) => string): void {
    this.cwdResolver = resolver;
  }

  setSkillContextResolver(resolver: SkillContextResolver): void {
    this.skillContextResolver = resolver;
  }

  setAttachmentStaging(staging: AttachmentStaging): void {
    this.attachmentStaging = staging;
  }

  setToolBridge(bridge: ChatToolBridge | undefined): void {
    this.toolBridge = bridge;
  }

  async cleanupAttachments(): Promise<void> {
    await this.attachmentStaging?.cleanupAll();
  }

  storageStatus(scope: ChatScope) {
    return this.storage?.status(chatParentKey(scope));
  }

  retryStorage(scope: ChatScope): void {
    this.storage?.retry(chatParentKey(scope));
  }

  onStorageChange(listener: (key: string) => void): () => void {
    return this.storage?.onChange(listener) ?? (() => {});
  }

  ensureScope(scope: ChatScope): ChatScope {
    const bucket = this.getOrCreateParent(scope);
    return withChatId(bucket.baseScope, bucket.activeChatId);
  }

  listThreads(scope: ChatScope): ChatThreadSummary[] {
    const bucket = this.getOrCreateParent(scope);
    return [...bucket.threads.values()].map(toThreadSummary);
  }

  getActiveChatId(scope: ChatScope): string {
    return this.getOrCreateParent(scope).activeChatId;
  }

  getHistory(scope: ChatScope): ChatMessage[] {
    const thread = this.resolveThread(scope);
    return [...thread.messages];
  }

  isBusy(scope: ChatScope): boolean {
    return this.resolveThread(scope).busy;
  }

  createChat(
    scope: ChatScope,
    options?: { title?: string },
  ): ChatScope {
    const bucket = this.getOrCreateParent(scope);
    const custom = options?.title?.trim();
    const title = custom || `Chat ${bucket.threads.size + 1}`;
    const thread = this.createThread(bucket, title);
    bucket.activeChatId = thread.id;
    this.emitThreads(bucket);
    return thread.scope;
  }

  createChatForTool(scope: ChatScope) {
    // Validate before createChat can initialize a parent or refresh its label.
    const bucket = this.parents.get(chatParentKey(scope));
    const caller = scope.chatId && bucket?.threads.get(scope.chatId);
    if (!bucket || !caller) {
      throw new Error("Unknown chat in invoking scope");
    }
    const created = this.createChat(caller.scope);
    const thread = bucket.threads.get(created.chatId!)!;
    return { chatId: thread.id, title: thread.title };
  }

  selectChatForTool(scope: ChatScope, chatId: string) {
    // A failed tool lookup must never initialize a parent or fall back to its active tab.
    const thread = this.parents.get(chatParentKey(scope))?.threads.get(chatId);
    if (!thread) {
      throw new Error("Unknown chat in invoking scope");
    }
    this.selectChat(scope, chatId);
    return { chatId: thread.id, title: thread.title };
  }

  selectChat(scope: ChatScope, chatId: string): ChatScope {
    const bucket = this.getOrCreateParent(scope);
    const thread = bucket.threads.get(chatId);
    if (!thread) {
      throw new Error(`Unknown chat: ${chatId}`);
    }
    if (bucket.activeChatId === chatId) {
      return thread.scope;
    }
    bucket.activeChatId = chatId;
    this.emitThreads(bucket);
    return thread.scope;
  }

  deleteChat(scope: ChatScope, chatId: string): ChatScope {
    const bucket = this.getOrCreateParent(scope);
    const thread = bucket.threads.get(chatId);
    if (!thread) {
      return withChatId(bucket.baseScope, bucket.activeChatId);
    }

    bucket.threads.delete(chatId);
    this.stopThread(thread);
    if (!bucket.threads.size) {
      bucket.activeChatId = this.createThread(bucket, "Chat 1").id;
    } else if (bucket.activeChatId === chatId) {
      bucket.activeChatId = [...bucket.threads.keys()].at(-1)!;
    }
    this.emitThreads(bucket);
    return withChatId(bucket.baseScope, bucket.activeChatId);
  }

  /**
   * Permanently delete every sibling thread in the parent scope, keeping one.
   * Does not recreate Chat 1 — the kept thread always remains.
   */
  closeOtherChats(
    scope: ChatScope,
    keepChatId?: string,
  ): { keptId: string; closedCount: number; message: string } {
    const bucket = this.getOrCreateParent(scope);
    const keptId =
      keepChatId !== undefined && keepChatId !== ""
        ? keepChatId
        : (scope.chatId ?? bucket.activeChatId);

    if (!bucket.threads.has(keptId)) {
      throw new Error(`Unknown chat to keep: ${keptId}`);
    }

    const siblings = [...bucket.threads.keys()].filter((id) => id !== keptId);
    if (siblings.length === 0) {
      return {
        keptId,
        closedCount: 0,
        message: "No other chats to close — only one tab is open.",
      };
    }

    for (const id of siblings) {
      const thread = bucket.threads.get(id)!;
      bucket.threads.delete(id);
      this.stopThread(thread);
    }
    bucket.activeChatId = keptId;
    this.emitThreads(bucket);
    const kept = bucket.threads.get(keptId)!;
    return {
      keptId,
      closedCount: siblings.length,
      message: `Closed ${siblings.length} other chat(s). Kept “${kept.title}” (${keptId}).`,
    };
  }

  stopChatForTool(scope: ChatScope, chatId: string): "stopped" | "already idle" {
    // Resolving a scope can load a parent or fall back to the selected tab.
    const threads = this.parents.get(chatParentKey(scope))?.threads;
    if (!scope.chatId || !threads?.has(scope.chatId)) {
      throw new Error("Unknown invoking chat");
    }
    if (scope.chatId === chatId) throw new Error("Cannot stop the invoking chat");
    const target = threads.get(chatId);
    if (!target) throw new Error("Unknown or out-of-scope chat");
    if (!target.busy) return "already idle";
    this.stopChat(target.scope);
    return "stopped";
  }

  stopChat(scope: ChatScope): void {
    const thread = this.resolveThread(scope);
    this.stopThread(thread);
  }

  onMessage(listener: (scope: ChatScope, message: ChatMessage) => void): () => void {
    this.emitter.on("message", listener);
    return () => this.emitter.off("message", listener);
  }

  onChunk(listener: (scope: ChatScope, messageId: string, chunk: string) => void): () => void {
    this.emitter.on("chunk", listener);
    return () => this.emitter.off("chunk", listener);
  }

  onToolCall(listener: (scope: ChatScope, toolCall: ToolCallRecord) => void): () => void {
    this.emitter.on("toolCall", listener);
    return () => this.emitter.off("toolCall", listener);
  }

  onBusy(
    listener: (scope: ChatScope, chatId: string, busy: boolean) => void,
  ): () => void {
    this.emitter.on("busy", listener);
    return () => this.emitter.off("busy", listener);
  }

  onThreadsChanged(
    listener: (
      scope: ChatScope,
      threads: ChatThreadSummary[],
      activeChatId: string,
    ) => void,
  ): () => void {
    this.emitter.on("threads", listener);
    return () => this.emitter.off("threads", listener);
  }

  async sendUserMessage(
    scope: ChatScope,
    text: string,
    attachments?: ChatAttachmentPayload[],
    options?: { onAccepted?: () => void },
  ): Promise<void> {
    const thread = this.resolveThread(scope);
    if (thread.busy) {
      throw new Error("Assistant is already working in this chat");
    }

    const payloads = attachments ?? [];
    const trimmed = text.trim();
    if (!trimmed && payloads.length === 0) {
      throw new Error("Message is empty");
    }

    let stagedFiles: AiAttachmentFile[] | undefined;
    let turnId: string | undefined;
    let metas: ChatMessage["attachments"];

    if (payloads.length > 0) {
      validatePayloadsOrThrow(payloads);
      if (!this.attachmentStaging) {
        throw new Error("Attachment staging is not configured");
      }
      turnId = nextId("turn");
      this.logger.info(
        `Staging ${payloads.length} chat attachment(s) for turn ${turnId}`,
      );
      const staged = await this.attachmentStaging.materialize(turnId, payloads);
      stagedFiles = staged.map((file) => ({
        id: file.id,
        name: file.name,
        mime: file.mime,
        absolutePath: file.absolutePath,
        kind: file.kind,
        textContent: file.textContent,
      }));
      metas = staged.map((file) => file.meta);
      this.logger.info(
        `Staged attachments: ${staged
          .map((f) => `${f.name} (${f.mime}, ${f.size}b)`)
          .join(", ")}`,
      );
    }

    const userMessage: ChatMessage = {
      id: nextId("msg"),
      role: "user",
      content: text,
      timestamp: Date.now(),
      attachments: metas,
    };
    thread.messages.push(userMessage);
    thread.updatedAt = Date.now();
    this.maybeRenameThread(
      thread,
      trimmed || metas?.[0]?.name || "Attachment",
    );
    this.emitter.emit("message", thread.scope, userMessage);
    this.emitThreads(this.getOrCreateParent(thread.scope));
    options?.onAccepted?.();

    try {
      await this.runAssistantTurn(thread, stagedFiles);
    } finally {
      if (turnId && this.attachmentStaging) {
        await this.attachmentStaging.cleanup(turnId);
      }
    }
  }

  approveToolCall(scope: ChatScope, toolCallId: string): void {
    const thread = this.resolveThread(scope);
    const pending = thread.pendingApprovals.get(toolCallId);
    if (pending) {
      pending.resolve(true);
      thread.pendingApprovals.delete(toolCallId);
    }
  }

  denyToolCall(scope: ChatScope, toolCallId: string): void {
    const thread = this.resolveThread(scope);
    const pending = thread.pendingApprovals.get(toolCallId);
    if (pending) {
      pending.resolve(false);
      thread.pendingApprovals.delete(toolCallId);
    }
  }

  private isLive(thread: ThreadSession): boolean {
    return this.parents.get(chatParentKey(thread.scope))?.threads.get(thread.id) === thread;
  }

  private async runAssistantTurn(
    thread: ThreadSession,
    attachmentFiles?: AiAttachmentFile[],
  ): Promise<void> {
    const tools = this.actionRegistry.listTools().map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));

    const abortController = new AbortController();
    thread.abortController = abortController;
    this.setBusy(thread, true);

    const assistantId = nextId("msg");
    const assistantMessage: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      timestamp: Date.now(),
    };
    thread.messages.push(assistantMessage);
    this.emitter.emit("message", thread.scope, { ...assistantMessage });

    let streamed = false;
    let liveThink: ChatMessage | undefined;
    const turnLive = () =>
      this.isLive(thread) &&
      thread.abortController === abortController &&
      !abortController.signal.aborted;
    const updateText = (text: string, mode: "append" | "replace") => {
      if (!turnLive()) return;
      streamed = true;
      assistantMessage.content = mode === "append" ? assistantMessage.content + text : text;
      this.save(this.getOrCreateParent(thread.scope));
      if (mode === "append") {
        this.emitter.emit("chunk", thread.scope, assistantId, text);
      } else {
        this.emitter.emit("message", thread.scope, { ...assistantMessage });
      }
    };
    const appendThink = (delta: string) => {
      if (!turnLive() || !delta) return;
      if (!liveThink) {
        liveThink = {
          id: nextId("msg"),
          role: "think",
          content: delta,
          timestamp: Date.now(),
        };
        const assistantIndex = thread.messages.findIndex((m) => m.id === assistantId);
        if (assistantIndex >= 0) {
          thread.messages.splice(assistantIndex, 0, liveThink);
        } else {
          thread.messages.push(liveThink);
        }
        this.save(this.getOrCreateParent(thread.scope));
        this.emitter.emit("message", thread.scope, { ...liveThink });
        return;
      }
      liveThink.content += delta;
      this.save(this.getOrCreateParent(thread.scope));
      this.emitter.emit("chunk", thread.scope, liveThink.id, delta);
    };
    const closeThink = () => {
      liveThink = undefined;
    };

    let response: LlmResponse | undefined;
    let bridgeSession: AiToolBridgeSession | undefined;
    try {
      const skillContext = this.skillContextResolver
        ? await this.skillContextResolver(thread.scope)
        : undefined;
      if (!this.isLive(thread)) return;
      abortController.signal.throwIfAborted();

      if (this.toolBridge) {
        bridgeSession = await this.toolBridge.beginTurn({
          invokingScope: thread.scope,
          abortSignal: abortController.signal,
          tools,
          invoke: (name, args) =>
            this.invokeToolFromBridge(thread, assistantMessage, name, args),
        });
      }

      response = await this.llm.complete({
        messages: thread.messages.filter(
          (m) => m.id !== assistantId && m.role !== "think",
        ),
        tools,
        scope: thread.scope,
        cwd: this.cwdResolver(thread.scope),
        skillContext,
        attachmentFiles,
        toolBridge: bridgeSession,
        signal: abortController.signal,
        onChunk: chunk => updateText(chunk, "append"),
        onReplace: text => updateText(text, "replace"),
        onThinkStart: () => undefined,
        onThinkDelta: appendThink,
        onThinkEnd: closeThink,
        onCodexApproval: (prompt) =>
          this.requestCodexApproval(thread, assistantMessage, prompt),
      });
    } catch (err) {
      closeThink();
      if (!this.isLive(thread)) return;
      if (abortController.signal.aborted || (!isAiUnavailableError(err) && isAbortError(err))) {
        if (!assistantMessage.content.trim()) {
          assistantMessage.content = "Stopped.";
          this.emitter.emit("message", thread.scope, { ...assistantMessage });
        } else if (!assistantMessage.content.endsWith("\n\n(Stopped)")) {
          const suffix = "\n\n(Stopped)";
          assistantMessage.content += suffix;
          this.emitter.emit("chunk", thread.scope, assistantId, suffix);
          this.emitter.emit("message", thread.scope, { ...assistantMessage });
        }
        this.finishTurn(thread);
        return;
      }

      const message = describeLlmError(err);
      const provider = isAiUnavailableError(err) ? err.failures[0]?.providerId : undefined;
      this.logger.error("LLM completion failed");
      const idx = thread.messages.findIndex((m) => m.id === assistantId);
      if (idx >= 0 && !assistantMessage.content) {
        thread.messages.splice(idx, 1);
      }
      if (provider && assistantMessage.content) {
        assistantMessage.provider = provider;
        this.emitter.emit("message", thread.scope, { ...assistantMessage });
      }
      const errorMsg: ChatMessage = {
        provider,
        id: nextId("msg"),
        role: "assistant",
        content: message,
        timestamp: Date.now(),
      };
      thread.messages.push(errorMsg);
      this.emitter.emit("message", thread.scope, errorMsg);
      this.finishTurn(thread);
      return;
    } finally {
      if (bridgeSession) {
        this.toolBridge?.endTurn(bridgeSession.turnId);
      }
      this.settleLeftoverApprovals(thread);
    }

    closeThink();
    if (!this.isLive(thread)) return;

    const isCliProvider = isCliProviderId(response.providerId);
    const parsedFromText = extractToolCallsFromText(response.content);
    // CLI tools run mid-turn via MCP. Never execute <<<TOOL>>> transcript text.
    const mergedToolCalls = isCliProvider
      ? []
      : [...(response.toolCalls ?? []), ...parsedFromText.toolCalls];
    let displayContent =
      parsedFromText.toolCalls.length > 0
        ? parsedFromText.content
        : response.content;
    if (!displayContent.trim() && mergedToolCalls.length > 0) {
      displayContent = `Running ${mergedToolCalls.map((t) => t.name).join(", ")}…`;
    }

    const postTurnCalls: ToolCallRecord[] = mergedToolCalls.map((tc) => ({
      id: tc.id,
      toolName: tc.name,
      args: tc.args,
      status: "pending" as const,
    }));

    assistantMessage.provider = response.providerId;
    // Preserve mid-turn bridge tool cards already attached to the live assistant.
    if (postTurnCalls.length > 0) {
      assistantMessage.toolCalls = [
        ...(assistantMessage.toolCalls ?? []),
        ...postTurnCalls,
      ];
    }

    if (!streamed) {
      for (const chunk of chunkText(displayContent)) {
        this.emitter.emit("chunk", thread.scope, assistantId, chunk);
      }
    }

    // Final message replace also cleans streamed tool-call markup from the UI.
    assistantMessage.content = displayContent || assistantMessage.content;
    this.emitter.emit("message", thread.scope, { ...assistantMessage });

    for (const toolCall of postTurnCalls) {
      if (abortController.signal.aborted) {
        break;
      }
      await this.invokeToolWithApproval(thread, toolCall);
    }

    this.finishTurn(thread);
  }

  /**
   * Codex app-server approval. Same pendingApprovals map and ToolCallCard as
   * confirm-risk tools. Does not execute an ActionRegistry tool.
   */
  private async requestCodexApproval(
    thread: ThreadSession,
    assistantMessage: ChatMessage,
    prompt: CodexApprovalPrompt,
  ): Promise<CodexApprovalDecision> {
    const signal = thread.abortController?.signal;
    const toolCall: ToolCallRecord = {
      id: nextId("tc"),
      toolName: "codex_approval",
      args: {
        method: prompt.method,
        threadId: prompt.threadId,
        turnId: prompt.turnId,
        itemId: prompt.itemId,
        title: prompt.title,
      },
      status: "pending",
    };
    assistantMessage.toolCalls = [
      ...(assistantMessage.toolCalls ?? []),
      toolCall,
    ];
    this.save(this.getOrCreateParent(thread.scope));
    this.emitter.emit("message", thread.scope, { ...assistantMessage });

    const approved = await new Promise<boolean>((resolve) => {
      thread.pendingApprovals.set(toolCall.id, { resolve, toolCall });
      toolCall.status = "awaiting_approval";
      this.emitTool(thread.scope, toolCall);
    });

    if (!this.isLive(thread)) {
      if (toolCall.status === "awaiting_approval") {
        toolCall.status = "denied";
        this.emitTool(thread.scope, toolCall);
      }
      return "cancel";
    }

    const decision: CodexApprovalDecision = signal?.aborted
      ? "cancel"
      : approved
        ? "accept"
        : "decline";
    applyCodexApprovalStatus(toolCall, prompt.replyKind, decision);
    this.emitTool(thread.scope, toolCall);
    return decision;
  }

  private settleLeftoverApprovals(thread: ThreadSession): void {
    for (const [id, pending] of [...thread.pendingApprovals]) {
      if (pending.toolCall.status === "awaiting_approval") {
        pending.toolCall.status = "denied";
        this.emitTool(thread.scope, pending.toolCall);
      }
      pending.resolve(false);
      thread.pendingApprovals.delete(id);
    }
  }

  /**
   * Mid-turn MCP invoke: attach ToolCallRecord to the live assistant message
   * before awaiting_approval so ToolCallCard Approve/Deny are visible.
   */
  private async invokeToolFromBridge(
    thread: ThreadSession,
    assistantMessage: ChatMessage,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    if (!this.isLive(thread)) {
      throw new Error("Chat tool bridge turn is no longer live");
    }
    const toolCall: ToolCallRecord = {
      id: nextId("tc"),
      toolName,
      args,
      status: "pending",
    };
    assistantMessage.toolCalls = [
      ...(assistantMessage.toolCalls ?? []),
      toolCall,
    ];
    this.save(this.getOrCreateParent(thread.scope));
    this.emitter.emit("message", thread.scope, { ...assistantMessage });

    await this.invokeToolWithApproval(thread, toolCall);

    if (toolCall.status === "completed") {
      return toolCall.result ?? "";
    }
    if (toolCall.status === "denied") {
      throw new Error(toolCall.error ?? "Denied by user");
    }
    throw new Error(
      toolCall.error ?? `Tool ${toolName} failed with status ${toolCall.status}`,
    );
  }

  private async invokeToolWithApproval(
    thread: ThreadSession,
    toolCall: ToolCallRecord,
  ): Promise<void> {
    const tool = this.actionRegistry.getTool(toolCall.toolName);

    if (!tool) {
      toolCall.status = "failed";
      toolCall.error = `Unknown tool: ${toolCall.toolName}`;
      this.emitTool(thread.scope, toolCall);
      return;
    }

    if (tool.riskLevel === "confirm") {
      // Register pending before emit so sync onToolCall listeners can approve/deny.
      const approved = await new Promise<boolean>((resolve) => {
        thread.pendingApprovals.set(toolCall.id, { resolve, toolCall });
        toolCall.status = "awaiting_approval";
        this.emitTool(thread.scope, toolCall);
      });
      if (!this.isLive(thread)) return;
      if (!approved || thread.abortController?.signal.aborted) {
        toolCall.status = "denied";
        toolCall.error = "Denied by user";
        this.emitTool(thread.scope, toolCall);
        return;
      }
    }

    toolCall.status = "running";
    this.emitTool(thread.scope, toolCall);

    try {
      const result = await this.actionRegistry.execute(
        toolCall.toolName,
        toolCall.args,
        { invokingScope: thread.scope },
      );
      if (!this.isLive(thread)) return;
      toolCall.status = "completed";
      toolCall.result = result;
      this.emitTool(thread.scope, toolCall);

      const toolMessage: ChatMessage = {
        id: nextId("msg"),
        role: "tool",
        content: result,
        timestamp: Date.now(),
        toolCalls: [toolCall],
      };
      thread.messages.push(toolMessage);
      this.save(this.getOrCreateParent(thread.scope));
      this.emitter.emit("message", thread.scope, toolMessage);
    } catch (err) {
      if (!this.isLive(thread)) return;
      toolCall.status = "failed";
      toolCall.error = err instanceof Error ? err.message : String(err);
      this.emitTool(thread.scope, toolCall);
    }
  }

  private stopThread(thread: ThreadSession): void {
    if (!thread.busy) {
      return;
    }
    thread.abortController?.abort();
    for (const [id, pending] of thread.pendingApprovals) {
      pending.resolve(false);
      thread.pendingApprovals.delete(id);
    }
  }

  private finishTurn(thread: ThreadSession): void {
    if (!this.isLive(thread)) return;
    thread.abortController = undefined;
    thread.updatedAt = Date.now();
    this.setBusy(thread, false);
    this.emitThreads(this.getOrCreateParent(thread.scope));
  }

  private setBusy(thread: ThreadSession, busy: boolean): void {
    thread.busy = busy;
    this.emitter.emit("busy", thread.scope, thread.id, busy);
  }

  private emitTool(scope: ChatScope, toolCall: ToolCallRecord): void {
    this.save(this.getOrCreateParent(scope));
    this.emitter.emit("toolCall", scope, { ...toolCall });
  }

  private save(bucket: ParentBucket): void {
    this.storage?.save(bucket.parentKey, () => ({
      version: 1,
      activeChatId: bucket.activeChatId,
      threads: [...bucket.threads.values()].map(({ id, title, createdAt, updatedAt, messages, busy }) => ({
        id, title, createdAt, updatedAt,
        messages: busy ? messages.map((message, index) =>
          index === messages.length - 1 &&
          (message.role === "assistant" || message.role === "think")
            ? { ...message, interrupted: true } : message) : messages,
      })),
    }));
  }

  private emitThreads(bucket: ParentBucket): void {
    this.save(bucket);
    const threads = [...bucket.threads.values()].map(toThreadSummary);
    this.emitter.emit(
      "threads",
      withChatId(bucket.baseScope, bucket.activeChatId),
      threads,
      bucket.activeChatId,
    );
  }

  private maybeRenameThread(thread: ThreadSession, text: string): void {
    if (!/^Chat \d+$/.test(thread.title)) {
      return;
    }
    const trimmed = text.trim().replace(/\s+/g, " ");
    if (!trimmed) {
      return;
    }
    thread.title = trimmed.length > 36 ? `${trimmed.slice(0, 33)}…` : trimmed;
  }

  private resolveThread(scope: ChatScope): ThreadSession {
    const bucket = this.getOrCreateParent(scope);
    const thread = bucket.threads.get(scope.chatId ?? bucket.activeChatId);
    if (!thread) throw new Error("Unknown chat");
    return thread;
  }

  private getOrCreateParent(scope: ChatScope): ParentBucket {
    const parentKey = chatParentKey(scope);
    let bucket = this.parents.get(parentKey);
    if (!bucket) {
      const baseScope = withoutChatId(scope);
      bucket = {
        parentKey,
        baseScope,
        activeChatId: "",
        threads: new Map(),
      };
      const saved = this.storage?.load(parentKey);
      if (saved) {
        for (const thread of saved.threads) {
          bucket.threads.set(thread.id, {
            ...thread,
            scope: withChatId(baseScope, thread.id),
            busy: false,
            pendingApprovals: new Map(),
          });
        }
        bucket.activeChatId = saved.activeChatId;
      } else {
        bucket.activeChatId = this.createThread(bucket, "Chat 1").id;
        this.save(bucket);
      }
      this.parents.set(parentKey, bucket);
    } else if (scope.kind !== "general") {
      // Keep label fresh for context/item scopes.
      bucket.baseScope = withoutChatId(scope);
      for (const thread of bucket.threads.values()) {
        thread.scope = withChatId(bucket.baseScope, thread.id);
      }
    }
    return bucket;
  }

  private createThread(bucket: ParentBucket, title: string): ThreadSession {
    const id = nextId("chat");
    const now = Date.now();
    const thread: ThreadSession = {
      id,
      title,
      scope: withChatId(bucket.baseScope, id),
      messages: [],
      createdAt: now,
      updatedAt: now,
      busy: false,
      pendingApprovals: new Map(),
    };
    bucket.threads.set(id, thread);
    return thread;
  }
}

function toThreadSummary(thread: ThreadSession): ChatThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    busy: thread.busy,
    scope: thread.scope,
  };
}

function describeLlmError(err: unknown): string {
  if (isAiDisabledError(err)) {
    return "AI is turned off. Enable canopy.ai.enabled in Settings to chat with Cursor or Codex.";
  }
  if (isAiUnavailableError(err)) {
    return err.message;
  }
  const message = err instanceof Error ? err.message : String(err);
  return `Sorry, I couldn't complete that: ${message}`;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const name = "name" in err ? String((err as { name: unknown }).name) : "";
  const message = "message" in err ? String((err as { message: unknown }).message) : "";
  return (
    name === "AbortError" ||
    /aborted|abort/i.test(message)
  );
}

function isCliProviderId(providerId: string | undefined): boolean {
  return providerId === "cursor" || providerId === "codex";
}

function chunkText(text: string, size = 24): string[] {
  if (!text) {
    return [];
  }
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

function validatePayloadsOrThrow(payloads: ChatAttachmentPayload[]): void {
  if (payloads.length > ATTACHMENT_MAX_COUNT) {
    throw new AttachmentStagingError(
      describeAttachmentError({ code: "count", max: ATTACHMENT_MAX_COUNT }),
    );
  }
  const total = payloads.reduce((sum, p) => sum + (p.size || 0), 0);
  if (total > ATTACHMENT_MAX_TOTAL_BYTES) {
    throw new AttachmentStagingError(
      describeAttachmentError({ code: "total", max: ATTACHMENT_MAX_TOTAL_BYTES }),
    );
  }
  const { rejected } = validateAttachmentBatch({
    existingCount: 0,
    existingTotalBytes: 0,
    candidates: payloads.map((p) => ({
      name: p.name,
      mime: p.mime,
      size: p.size,
    })),
  });
  if (rejected.length > 0) {
    throw new AttachmentStagingError(
      rejected.map((e) => describeAttachmentError(e)).join(" "),
    );
  }
  for (const payload of payloads) {
    if (!payload.id || !payload.base64) {
      throw new AttachmentStagingError(
        `${payload.name || "attachment"}: missing attachment data.`,
      );
    }
  }
}
