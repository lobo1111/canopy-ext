import { spawn, type ChildProcess } from "child_process";
import { version as packageVersion } from "../../../package.json";
import type { Logger } from "../../output/logger";
import { buildCliPrompt } from "./promptBuilder";
import { isCommandAvailable } from "./cliRunner";
import { parseJsonLine } from "./streamParsers";
import { buildCodexMcpConfigArgs } from "./chatToolBridgeMcp";
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiConfig,
  AiProvider,
  AiProviderCliConfig,
  AiToolBridgeSession,
  CodexApprovalDecision,
  CodexApprovalPrompt,
  CodexApprovalReplyKind,
} from "./types";

const BLOCKED_CODEX_ARGS = new Set([
  "--approve-for-me",
  "--trust",
  "--dangerously-bypass-approvals-and-sandbox",
]);

const DECISION_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
]);

const ERROR_METHODS = new Set([
  "item/permissions/requestApproval",
  "mcpServer/elicitation/request",
  "item/tool/requestUserInput",
]);

const DENIED_BY_USER = "Denied by user";

export class CodexCliProvider implements AiProvider {
  readonly id = "codex";
  readonly label = "Codex";

  constructor(
    private readonly getConfig: () => AiConfig,
    private readonly logger: Logger,
  ) {}

  private cliConfig(): AiProviderCliConfig {
    const config = this.getConfig().providers.get(this.id);
    if (!config) throw new Error(`${this.id} is no longer configured`);
    return config;
  }

  async isAvailable(): Promise<boolean> {
    const { enabled, command } = this.cliConfig();
    if (!enabled || !command) {
      return false;
    }
    return isCommandAvailable(command);
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    if (request.signal?.aborted) {
      throw abortError();
    }

    const cfg = this.cliConfig();
    const bridge = request.toolBridge;
    const prompt = buildCliPrompt({
      scope: request.scope,
      messages: request.messages,
      tools: request.tools,
      cwd: request.cwd,
      skillContext: request.skillContext,
      attachmentFiles: request.attachmentFiles,
      toolBridgeEnabled: Boolean(bridge),
    });
    const imagePaths = (request.attachmentFiles ?? [])
      .filter((file) => file.kind === "image")
      .map((file) => file.absolutePath);
    const args = buildCodexArgs(cfg, request.cwd, imagePaths, bridge);

    this.logger.debug(
      `Codex app-server: ${cfg.command} ${args.map(shellQuote).join(" ")}` +
        (imagePaths.length ? ` (${imagePaths.length} image(s))` : "") +
        (bridge ? ` (tool bridge turn ${bridge.turnId})` : ""),
    );

    const child = spawn(cfg.command, args, {
      cwd: request.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });

    if (!child.stdin || !child.stdout || !child.stderr) {
      killChild(child);
      throw new Error(`Failed to start "${cfg.command}": missing stdio pipes`);
    }

    const session = createCodexAppServerSession({
      cwd: request.cwd,
      model: cfg.model,
      prompt,
      imagePaths,
      clientVersion: packageVersion,
      signal: request.signal,
      onChunk: request.onChunk,
      onThinkStart: request.onThinkStart,
      onThinkDelta: request.onThinkDelta,
      onThinkEnd: request.onThinkEnd,
      onCodexApproval: request.onCodexApproval,
      writeLine: (line) => {
        try {
          child.stdin.write(`${line}\n`);
        } catch {
          // The process is already gone.
        }
      },
    });

    let stdoutBuffer = "";
    let stderrBuffer = "";
    const onAbort = () => {
      session.abort(abortError());
    };
    request.signal?.addEventListener("abort", onAbort);

    const timeout = setTimeout(() => {
      session.abort(
        new Error(`Command timed out after ${request.timeoutMs}ms: ${cfg.command}`),
      );
    }, request.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer = pushLines(stdoutBuffer + chunk, (line) => session.handleLine(line));
    });
    child.stderr.on("data", (chunk: string) => {
      stderrBuffer = pushLines(stderrBuffer + chunk, (line) => {
        this.logger.debug("Codex CLI stderr", line);
      });
    });
    child.on("error", (err) => {
      session.abort(new Error(`Failed to start "${cfg.command}": ${err.message}`));
    });
    child.on("close", (code, signal) => {
      if (stdoutBuffer) {
        const rest = stdoutBuffer;
        stdoutBuffer = "";
        session.handleLine(rest);
      }
      if (stderrBuffer) {
        this.logger.debug("Codex CLI stderr", stderrBuffer);
        stderrBuffer = "";
      }
      void session.whenIdle().then(() => {
        if (!session.hasSettled()) {
          session.abort(
            new Error(
              `Codex app-server exited before the turn completed (${code ?? signal ?? "unknown"})`,
            ),
          );
        }
      });
    });

    try {
      const content = await session.run();
      return {
        content,
        providerId: this.id,
      };
    } finally {
      clearTimeout(timeout);
      request.signal?.removeEventListener("abort", onAbort);
      killChild(child);
    }
  }
}

/**
 * Argv for `codex app-server`. cwd, model, and images travel on turn/start,
 * not on the command line. The signature stays so existing callers typecheck.
 */
export function buildCodexArgs(
  config: AiProviderCliConfig,
  cwd: string,
  imagePaths: string[] = [],
  toolBridge?: AiToolBridgeSession,
): string[] {
  void cwd;
  void imagePaths;
  const args = ["app-server"];
  if (toolBridge) {
    args.push(...buildCodexMcpConfigArgs(toolBridge.stdio));
  }
  for (const arg of config.extraArgs) {
    if (!BLOCKED_CODEX_ARGS.has(arg)) {
      args.push(arg);
    }
  }
  return args;
}

export function applyCodexApprovalStatus(
  toolCall: { status: string; error?: string },
  replyKind: CodexApprovalReplyKind,
  decision: CodexApprovalDecision,
): void {
  if (replyKind === "error") {
    toolCall.status = "denied";
    toolCall.error = DENIED_BY_USER;
    return;
  }
  toolCall.status = decision === "accept" ? "completed" : "denied";
}

export interface CodexAppServerSession {
  handleLine(line: string): void;
  run(): Promise<string>;
  abort(error: Error): void;
  hasSettled(): boolean;
  whenIdle(): Promise<void>;
}

export interface CodexAppServerOptions {
  cwd: string;
  model: string;
  prompt: string;
  imagePaths: string[];
  clientVersion: string;
  writeLine: (line: string) => void;
  onChunk?: (chunk: string) => void;
  onThinkStart?: AiCompletionRequest["onThinkStart"];
  onThinkDelta?: AiCompletionRequest["onThinkDelta"];
  onThinkEnd?: AiCompletionRequest["onThinkEnd"];
  onCodexApproval?: AiCompletionRequest["onCodexApproval"];
  signal?: AbortSignal;
}

export function createCodexAppServerSession(
  options: CodexAppServerOptions,
): CodexAppServerSession {
  return new CodexAppServerSessionImpl(options);
}

interface PendingClient {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface InFlightApproval {
  id: string | number;
  replyKind: CodexApprovalReplyKind;
}

class CodexAppServerSessionImpl implements CodexAppServerSession {
  private readonly cwd: string;
  private readonly model: string;
  private readonly prompt: string;
  private readonly imagePaths: string[];
  private readonly clientVersion: string;
  private readonly writeLine: (line: string) => void;
  private readonly onChunk?: (chunk: string) => void;
  private readonly onThinkStart?: AiCompletionRequest["onThinkStart"];
  private readonly onThinkDelta?: AiCompletionRequest["onThinkDelta"];
  private readonly onThinkEnd?: AiCompletionRequest["onThinkEnd"];
  private readonly onCodexApproval?: AiCompletionRequest["onCodexApproval"];
  private readonly signal?: AbortSignal;

  private nextClientId = 1;
  private readonly pending = new Map<string, PendingClient>();
  private readonly answered = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private text = "";
  private thinkOpen = false;
  private thinkHasText = false;
  private reasoningItemId = "";
  private reasoningHasSummary = false;
  private reasoningStreamed = false;
  private reasoningBufferedText = "";
  private turnStartSent = false;
  private turnFinished = false;
  private turnResolve: (() => void) | undefined;
  private turnReject: ((error: Error) => void) | undefined;
  private inFlight: InFlightApproval | undefined;
  private readonly stopWaiters: Array<(error: Error) => void> = [];
  private stopping = false;
  private stopError: Error | undefined;
  private settled = false;
  private runPromise: Promise<string> | undefined;

  constructor(options: CodexAppServerOptions) {
    this.cwd = options.cwd;
    this.model = options.model;
    this.prompt = options.prompt;
    this.imagePaths = options.imagePaths;
    this.clientVersion = options.clientVersion;
    this.writeLine = options.writeLine;
    this.onChunk = options.onChunk;
    this.onThinkStart = options.onThinkStart;
    this.onThinkDelta = options.onThinkDelta;
    this.onThinkEnd = options.onThinkEnd;
    this.onCodexApproval = options.onCodexApproval;
    this.signal = options.signal;
  }

  handleLine(line: string): void {
    if (this.settled || this.stopping) {
      return;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    this.chain = this.chain
      .then(() => this.processLine(trimmed))
      .catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        this.abort(error);
      });
  }

  whenIdle(): Promise<void> {
    return this.chain.then(() => undefined).then(() => Promise.resolve());
  }

  run(): Promise<string> {
    if (!this.runPromise) {
      this.runPromise = this.execute().finally(() => {
        this.settled = true;
      });
    }
    return this.runPromise;
  }

  hasSettled(): boolean {
    return this.settled;
  }

  abort(error: Error): void {
    if (this.stopping || this.settled) {
      return;
    }
    this.stopping = true;
    this.stopError = error;
    this.flushReasoningFallback();
    this.closeThink();
    this.replyInFlight();
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
    const waiters = this.stopWaiters.splice(0);
    for (const reject of waiters) {
      reject(error);
    }
    this.turnReject?.(error);
  }

  private async execute(): Promise<string> {
    await this.sendRequest("initialize", {
      clientInfo: { name: "canopy-ext", version: this.clientVersion },
      capabilities: { experimentalApi: true, requiredHumanApproval: true },
    });
    this.write({ jsonrpc: "2.0", method: "initialized" });
    const threadResult = await this.sendRequest("thread/start", {
      cwd: this.cwd,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
    });
    const threadId = readThreadId(threadResult);
    const turnParams: Record<string, unknown> = {
      threadId,
      cwd: this.cwd,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandboxPolicy: {
        type: "workspaceWrite",
        networkAccess: false,
        writableRoots: [] as string[],
      },
      input: [
        { type: "text", text: this.prompt, text_elements: [] as unknown[] },
        ...this.imagePaths.map((path) => ({ type: "localImage", path })),
      ],
    };
    if (this.model.trim()) {
      turnParams.model = this.model;
    }

    const turnAck = this.sendRequest("turn/start", turnParams);
    this.turnStartSent = true;
    const completed = this.waitTurn();
    let turnAckSettled = false;
    try {
      const winner = await Promise.race([
        turnAck.then(
          () => {
            turnAckSettled = true;
            return "ack" as const;
          },
          (err: unknown) => {
            turnAckSettled = true;
            throw err;
          },
        ),
        completed.then(() => "done" as const),
      ]);
      if (winner === "ack") {
        await completed;
      }
    } catch (err) {
      this.replyInFlight();
      throw err;
    } finally {
      if (!turnAckSettled) {
        void turnAck.catch(() => undefined);
      }
    }

    const content = this.text.trim();
    if (!content) {
      throw new Error("Codex CLI returned empty output");
    }
    return content;
  }

  private sendRequest(method: string, params: unknown): Promise<unknown> {
    if (this.stopError) {
      return Promise.reject(this.stopError);
    }
    const id = `c${this.nextClientId}`;
    this.nextClientId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private waitTurn(): Promise<void> {
    if (this.turnFinished) {
      return Promise.resolve();
    }
    if (this.stopError) {
      return Promise.reject(this.stopError);
    }
    return new Promise((resolve, reject) => {
      this.turnResolve = () => {
        this.turnResolve = undefined;
        this.turnReject = undefined;
        resolve();
      };
      this.turnReject = (error: Error) => {
        this.turnResolve = undefined;
        this.turnReject = undefined;
        reject(error);
      };
    });
  }

  private async processLine(line: string): Promise<void> {
    const message = parseJsonLine(line);
    if (!isRecord(message)) {
      return;
    }
    const method = typeof message.method === "string" && message.method
      ? message.method
      : undefined;
    const id = jsonRpcId(message.id);
    if (method && id !== undefined) {
      await this.handleServerRequest(method, id, message.params);
      return;
    }
    if (!method && id !== undefined && ("result" in message || "error" in message)) {
      this.handleClientResponse(id, message);
      return;
    }
    if (method && id === undefined) {
      this.handleNotification(method, message.params);
    }
  }

  private handleClientResponse(id: string | number, message: Record<string, unknown>): void {
    const pending = this.pending.get(String(id));
    if (!pending) {
      return;
    }
    this.pending.delete(String(id));
    if (message.error !== undefined) {
      pending.reject(new Error(errorMessage(message.error)));
      return;
    }
    pending.resolve(message.result);
  }

  private handleNotification(method: string, params: unknown): void {
    const record = isRecord(params) ? params : {};
    if (method === "item/started") {
      this.handleReasoningItem(record.item, false);
      return;
    }
    if (method === "item/completed") {
      this.handleReasoningItem(record.item, true);
      return;
    }
    if (method === "item/reasoning/summaryPartAdded") {
      this.noteReasoningItem(asString(record.itemId));
      this.reasoningHasSummary = true;
      this.reasoningBufferedText = "";
      this.closeThink();
      return;
    }
    if (method === "item/reasoning/summaryTextDelta") {
      const delta = record.delta;
      if (typeof delta !== "string" || delta.length === 0) {
        return;
      }
      this.noteReasoningItem(asString(record.itemId));
      this.reasoningHasSummary = true;
      this.reasoningBufferedText = "";
      this.emitThink(delta);
      return;
    }
    if (method === "item/reasoning/textDelta") {
      const delta = record.delta;
      if (typeof delta !== "string" || delta.length === 0) {
        return;
      }
      this.noteReasoningItem(asString(record.itemId));
      if (this.reasoningHasSummary) {
        return;
      }
      this.reasoningBufferedText += delta;
      return;
    }
    if (method === "item/agentMessage/delta") {
      this.flushReasoningFallback();
      this.closeThink();
      const delta = record.delta;
      if (typeof delta !== "string" || delta.length === 0) {
        return;
      }
      this.text += delta;
      this.onChunk?.(delta);
      return;
    }
    if (method === "turn/completed" && this.turnStartSent) {
      this.flushReasoningFallback();
      this.closeThink();
      this.turnFinished = true;
      this.turnResolve?.();
    }
  }

  private noteReasoningItem(itemId: string): void {
    if (itemId && this.reasoningItemId && itemId !== this.reasoningItemId) {
      this.flushReasoningFallback();
      this.closeThink();
      this.resetReasoningItem();
    }
    if (itemId) {
      this.reasoningItemId = itemId;
    }
  }

  private handleReasoningItem(item: unknown, completed: boolean): void {
    if (!isRecord(item) || item.type !== "reasoning") {
      return;
    }
    const itemId = asString(item.id);
    if (!completed) {
      if (itemId && this.reasoningItemId && itemId !== this.reasoningItemId) {
        this.flushReasoningFallback();
        this.closeThink();
        this.resetReasoningItem();
      }
      if (itemId) {
        this.reasoningItemId = itemId;
      }
      return;
    }
    this.noteReasoningItem(itemId);
    if (!this.reasoningStreamed && !this.reasoningHasSummary) {
      this.flushReasoningFallback();
    }
    if (!this.thinkHasText) {
      const summaryParts = reasoningParts(item.summary);
      if (summaryParts.length > 0) {
        for (const part of summaryParts) {
          this.emitThink(part);
          this.closeThink();
        }
      } else {
        const content = reasoningParts(item.content).join("");
        if (content) {
          this.emitThink(content);
        }
      }
    }
    this.closeThink();
    this.resetReasoningItem();
  }

  private flushReasoningFallback(): void {
    if (this.reasoningHasSummary || this.reasoningStreamed) {
      this.reasoningBufferedText = "";
      return;
    }
    if (!this.reasoningBufferedText) {
      return;
    }
    const buffered = this.reasoningBufferedText;
    this.reasoningBufferedText = "";
    this.emitThink(buffered);
  }

  private emitThink(delta: string): void {
    if (!delta) {
      return;
    }
    if (!this.thinkOpen) {
      this.thinkOpen = true;
      this.thinkHasText = false;
      this.onThinkStart?.();
    }
    this.thinkHasText = true;
    this.reasoningStreamed = true;
    this.onThinkDelta?.(delta);
  }

  private closeThink(): void {
    if (!this.thinkOpen) {
      return;
    }
    this.thinkOpen = false;
    this.thinkHasText = false;
    this.onThinkEnd?.();
  }

  private resetReasoningItem(): void {
    this.reasoningItemId = "";
    this.reasoningHasSummary = false;
    this.reasoningStreamed = false;
    this.reasoningBufferedText = "";
  }

  private async handleServerRequest(
    method: string,
    id: string | number,
    params: unknown,
  ): Promise<void> {
    const record = isRecord(params) ? params : {};
    if (!DECISION_METHODS.has(method) && !ERROR_METHODS.has(method)) {
      this.writeDenied(id);
      return;
    }

    const replyKind: CodexApprovalReplyKind = DECISION_METHODS.has(method)
      ? "decision"
      : "error";
    const prompt: CodexApprovalPrompt = {
      method,
      threadId: asString(record.threadId),
      turnId: asString(record.turnId),
      itemId: asString(record.itemId),
      title: approvalTitle(record),
      replyKind,
    };
    this.inFlight = { id, replyKind };
    try {
      if (this.stopError || !this.onCodexApproval) {
        this.replyInFlight();
        return;
      }
      const decision = await Promise.race([
        this.onCodexApproval(prompt),
        this.waitStop(),
      ]);
      if (this.stopError || this.signal?.aborted) {
        this.replyInFlight();
        return;
      }
      this.writeDecision(id, replyKind, decision);
    } catch (err) {
      this.replyInFlight();
      throw err;
    } finally {
      this.inFlight = undefined;
    }
  }

  private waitStop(): Promise<never> {
    if (this.stopError) {
      return Promise.reject(this.stopError);
    }
    return new Promise((_, reject) => {
      this.stopWaiters.push(reject);
    });
  }

  private replyInFlight(): void {
    const flight = this.inFlight;
    if (!flight) {
      return;
    }
    this.writeDecision(flight.id, flight.replyKind, "cancel");
  }

  private writeDecision(
    id: string | number,
    replyKind: CodexApprovalReplyKind,
    decision: CodexApprovalDecision,
  ): void {
    const key = String(id);
    if (this.answered.has(key)) {
      return;
    }
    this.answered.add(key);
    if (replyKind === "error") {
      this.write(deniedError(id));
      return;
    }
    const finalDecision =
      this.stopError || this.signal?.aborted ? "cancel" : decision;
    this.write({
      jsonrpc: "2.0",
      id,
      result: { decision: finalDecision },
    });
  }

  private writeDenied(id: string | number): void {
    const key = String(id);
    if (this.answered.has(key)) {
      return;
    }
    this.answered.add(key);
    this.write(deniedError(id));
  }

  private write(payload: unknown): void {
    try {
      this.writeLine(JSON.stringify(payload));
    } catch {
      // The process is already gone.
    }
  }
}

function deniedError(id: string | number): {
  jsonrpc: "2.0";
  id: string | number;
  error: { code: number; message: string };
} {
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32000, message: DENIED_BY_USER },
  };
}

function approvalTitle(params: Record<string, unknown>): string {
  if (typeof params.command === "string" && params.command.length > 0) {
    return params.command;
  }
  if (typeof params.reason === "string" && params.reason.length > 0) {
    return params.reason;
  }
  return "File change";
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function reasoningParts(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((part): part is string => typeof part === "string" && part.length > 0);
}

function readThreadId(result: unknown): string {
  if (
    !isRecord(result) ||
    !isRecord(result.thread) ||
    typeof result.thread.id !== "string" ||
    result.thread.id.length === 0
  ) {
    throw new Error("Codex app-server thread/start returned no thread id");
  }
  return result.thread.id;
}

function errorMessage(error: unknown): string {
  if (isRecord(error) && typeof error.message === "string" && error.message) {
    return error.message;
  }
  return "Codex app-server request failed";
}

function jsonRpcId(value: unknown): string | number | undefined {
  if (typeof value === "string" || typeof value === "number") {
    return value;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function killChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  }, 2_000);
  timer.unref?.();
}

function pushLines(buffer: string, onLine: (line: string) => void): string {
  const parts = buffer.split(/\r?\n/);
  const rest = parts.pop() ?? "";
  for (const line of parts) {
    if (line.length > 0) {
      onLine(line);
    }
  }
  return rest;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(value)) {
    return value;
  }
  return JSON.stringify(value);
}
