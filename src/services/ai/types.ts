import type {
  AiProviderChoice as SharedAiProviderChoice,
  AiProviderStatus,
  ChatMessage,
  ChatScope,
} from "@shared/protocol";

export type AiProviderId = string;

export type AiProviderChoice = SharedAiProviderChoice;

export type { AiProviderStatus };

export interface AiProviderCliConfig {
  label: string;
  headlessWords: string[];
  yoloWords: string[];
  singleTurn?: string;
  modelFlag: string;
  cwdFlag: string;
  enabled: boolean;
  command: string;
  model: string;
  extraArgs: string[];
}

export interface AiConfig {
  enabled: boolean;
  provider: AiProviderChoice;
  fallbackOrder: AiProviderId[];
  timeoutMs: number;
  providers: Map<string, AiProviderCliConfig>;
  notice?: string;
}

export interface AiToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** Absolute-path attachment files for the active user turn. */
export interface AiAttachmentFile {
  id: string;
  name: string;
  mime: string;
  absolutePath: string;
  kind: "image" | "text";
  textContent?: string;
}

/** Live per-turn MCP bridge handle (extension-owned; omit when unavailable). */
export interface AiToolBridgeSession {
  turnId: string;
  serverName: string;
  cursorConfigDir: string;
  stdio: {
    command: string;
    args: string[];
    env: Record<string, string>;
  };
  live: true;
}

export interface AiCompletionRequest {
  scope: ChatScope;
  messages: ChatMessage[];
  tools: AiToolDefinition[];
  cwd: string;
  timeoutMs: number;
  /** Extra skill / snapshot context injected ahead of conversation history. */
  skillContext?: string;
  /** Files staged for this turn (images + text). */
  attachmentFiles?: AiAttachmentFile[];
  /** When set, CLI providers inject turn MCP and prompts advertise invokable tools. */
  toolBridge?: AiToolBridgeSession;
  onChunk?: (chunk: string) => void;
  onReplace?: (text: string) => void;
  /** Start or continue the live think bubble for this turn. */
  onThinkStart?: () => void;
  /** Append a think delta to the live think bubble. */
  onThinkDelta?: (delta: string) => void;
  /** Close the live think bubble. Empty closed thinks are dropped by the host. */
  onThinkEnd?: () => void;
  signal?: AbortSignal;
  /**
   * Codex app-server approval. The host shows the existing chat card and
   * resolves with the user's decision. Missing means the provider must not
   * wait.
   */
  onCodexApproval?: (prompt: CodexApprovalPrompt) => Promise<CodexApprovalDecision>;
}

/** Wire outcome for a Codex app-server server request that showed a card. */
export type CodexApprovalDecision = "accept" | "decline" | "cancel";

/**
 * `decision` methods reply `{decision}`. `error` methods always reply
 * JSON-RPC -32000, including after Approve.
 */
export type CodexApprovalReplyKind = "decision" | "error";

export interface CodexApprovalPrompt {
  method: string;
  threadId: string;
  turnId: string;
  itemId: string;
  title: string;
  replyKind: CodexApprovalReplyKind;
}

export interface AiCompletionResult {
  content: string;
  providerId: string;
  toolCalls?: AiToolCall[];
}

export interface AiProvider {
  readonly id: string;
  readonly label: string;
  isAvailable(): Promise<boolean>;
  complete(request: AiCompletionRequest): Promise<AiCompletionResult>;
}

export class AiDisabledError extends Error {
  readonly code = "AI_DISABLED" as const;

  constructor(message = "AI is disabled in Canopy settings.") {
    super(message);
    this.name = "AiDisabledError";
  }
}

export class AiUnavailableError extends Error {
  readonly code = "AI_UNAVAILABLE" as const;
  readonly failures: Array<{ providerId: string; reason: string }>;

  constructor(
    message: string,
    failures: Array<{ providerId: string; reason: string }> = [],
  ) {
    super(message);
    this.name = "AiUnavailableError";
    this.failures = failures;
  }
}

export function isAiDisabledError(err: unknown): err is AiDisabledError {
  return err instanceof AiDisabledError;
}

export function isAiUnavailableError(err: unknown): err is AiUnavailableError {
  return err instanceof AiUnavailableError;
}
