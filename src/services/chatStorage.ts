import type { Memento } from "vscode";
import type { ChatMessage } from "@shared/protocol";

export interface SavedThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

interface SavedParent {
  version: 1;
  activeChatId: string;
  threads: SavedThread[];
}

function validate(record: SavedParent): void {
  const ids = new Set<string>();
  if (record.version !== 1 || !Array.isArray(record.threads)) {
    throw new Error("Unsupported chat data");
  }
  for (const thread of record.threads) {
    if (!thread.id || typeof thread.id !== "string" || ids.has(thread.id) ||
        typeof thread.title !== "string" || !Number.isFinite(thread.createdAt) ||
        !Number.isFinite(thread.updatedAt) || !Array.isArray(thread.messages)) {
      throw new Error("Invalid chat");
    }
    ids.add(thread.id);
    for (const message of thread.messages) {
      if (typeof message.content !== "string" || typeof message.id !== "string" ||
          !Number.isFinite(message.timestamp) ||
          !["assistant", "user", "system", "tool", "think"].includes(message.role)) {
        throw new Error("Invalid message");
      }
      if ((message.provider !== undefined && typeof message.provider !== "string") ||
          (message.toolCalls !== undefined && !Array.isArray(message.toolCalls)) ||
          (message.interrupted !== undefined && typeof message.interrupted !== "boolean") ||
          (message.attachments !== undefined && !Array.isArray(message.attachments))) {
        throw new Error("Invalid message metadata");
      }
      if (message.role === "think" &&
          (message.attachments !== undefined || message.toolCalls !== undefined)) {
        throw new Error("Invalid message metadata");
      }
      for (const attachment of message.attachments ?? []) {
        if (
          !attachment.id ||
          typeof attachment.id !== "string" ||
          typeof attachment.name !== "string" ||
          typeof attachment.mime !== "string" ||
          !Number.isFinite(attachment.size) ||
          (attachment.kind !== "image" && attachment.kind !== "text") ||
          (attachment.previewDataUrl !== undefined &&
            (typeof attachment.previewDataUrl !== "string" ||
              attachment.previewDataUrl.length > 96 * 1024 ||
              !attachment.previewDataUrl.startsWith("data:")))
        ) {
          throw new Error("Invalid attachment metadata");
        }
        // Never accept raw base64 blobs persisted on messages.
        if ("base64" in attachment) {
          throw new Error("Attachment blobs cannot be stored");
        }
      }
      for (const call of message.toolCalls ?? []) {
        if (!call.id || typeof call.id !== "string" || typeof call.toolName !== "string" ||
            !call.args || typeof call.args !== "object" || Array.isArray(call.args) ||
            !["pending", "running", "awaiting_approval", "failed", "completed", "denied"].includes(call.status) ||
            (call.error !== undefined && typeof call.error !== "string") ||
            (call.result !== undefined && typeof call.result !== "string")) {
          throw new Error("Invalid tool call");
        }
        if (["pending", "running", "awaiting_approval"].includes(call.status)) {
          call.status = "failed";
          call.error = "Interrupted by reload";
        }
      }
    }
  }
  if (!ids.has(record.activeChatId)) throw new Error("Missing active chat");
}

export class ChatStorage {
  private readonly blocked = new Set<string>();
  private readonly pending = new Map<string, () => SavedParent>();
  private writes = Promise.resolve();
  private readonly failed = new Map<string, () => SavedParent>();
  private readonly listeners = new Set<(key: string) => void>();

  onChange(listener: (key: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status(key: string) {
    if (this.blocked.has(key)) return "read" as const;
    if (this.failed.has(key)) return "write" as const;
  }

  retry(key: string): void {
    const snapshot = this.failed.get(key);
    if (snapshot) this.save(key, snapshot);
  }

  constructor(
    private readonly state: Pick<Memento, "get" | "update">,
    private readonly report: (message: string) => void,
  ) {}

  load(key: string): SavedParent | undefined {
    try {
      const value = this.state.get<SavedParent>("chats." + key);
      if (value === undefined) {
        this.blocked.delete(key);
        return;
      }
      const record = structuredClone(value);
      validate(record);
      this.blocked.delete(key);
      return record;
    } catch {
      if (!this.blocked.has(key)) this.report("Canopy could not read this chat history. Saving is disabled for this scope to protect existing data.");
      this.blocked.add(key);
      throw new ChatReadError("Chat history could not be opened");
    }
  }

  save(key: string, snapshot: () => SavedParent, retry = true): void {
    if (this.blocked.has(key)) return;
    // Coalesce streaming updates and snapshot the latest live map at write time.
    const queued = this.pending.has(key);
    this.pending.set(key, snapshot);
    if (queued) return;
    this.writes = this.writes.then(async () => {
      const latest = this.pending.get(key)!;
      this.pending.delete(key);
      try {
        await this.state.update("chats." + key, structuredClone(latest()));
      } catch {
        const firstFailure = !this.failed.has(key);
        this.failed.set(key, latest);
        if (retry && !this.pending.has(key)) this.save(key, latest, false);
        if (firstFailure) {
          this.report("Canopy could not save chat history. Recent changes may be lost on reload.");
          for (const listener of this.listeners) listener(key);
        }
        return;
      }
      if (this.failed.delete(key)) {
        for (const listener of this.listeners) listener(key);
      }
    });
  }

  async flush(): Promise<void> {
    for (const key of this.failed.keys()) this.retry(key);
    let current;
    do {
      current = this.writes;
      await current;
    } while (current !== this.writes);
  }
}

export class ChatReadError extends Error {}
