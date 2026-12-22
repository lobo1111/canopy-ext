/** Helpers for parsing CLI JSONL streams. Exported for unit tests. */

type TextHandler = (text: string) => void;

export interface StreamTextAccumulator {
  readonly content: string;
  emit(text: string, onChunk?: TextHandler, onReplace?: TextHandler): void;
  append(delta: string, onChunk?: TextHandler): void;
  setFinal(text: string, onChunk?: TextHandler, onReplace?: TextHandler): void;
}

export function createStreamTextAccumulator(): StreamTextAccumulator {
  let content = "";

  function setFinal(text: string, onChunk?: TextHandler, onReplace?: TextHandler) {
    if (!text || text === content) return;
    const previous = content;
    content = text;
    if (text.startsWith(previous)) {
      onChunk?.(text.slice(previous.length));
    } else {
      onReplace?.(text);
    }
  }

  return {
    get content() {
      return content;
    },
    emit(text, onChunk, onReplace) {
      // A partial snapshot can arrive behind one already displayed.
      if (content.startsWith(text)) return;
      setFinal(text, onChunk, onReplace);
    },
    append(delta, onChunk) {
      if (!delta) return;
      content += delta;
      onChunk?.(delta);
    },
    setFinal,
  };
}

export function isCursorTextDelta(event: unknown): boolean {
  if (!isRecord(event) || event.type !== "assistant") return false;
  // --stream-partial-output timestamps individual parts. The full echo
  // carries a model call ID or, at the end of the stream, no timestamp.
  return event.subtype === "delta" || (
    event.subtype === undefined && typeof event.timestamp_ms === "number" &&
    typeof event.session_id === "string" && !event.model_call_id && isRecord(event.message)
  );
}

export function isCursorMessageBoundary(event: unknown): boolean {
  return isRecord(event) && (
    event.type === "tool_call" || (event.type === "usage" && event.subtype === "model_call")
  );
}

export function isCursorThinkingDelta(
  event: unknown,
): event is { type: "thinking"; subtype: "delta"; text: string } {
  return isRecord(event) &&
    event.type === "thinking" &&
    event.subtype === "delta" &&
    typeof event.text === "string";
}

export function isCursorThinkingCompleted(event: unknown): boolean {
  return isRecord(event) &&
    event.type === "thinking" &&
    event.subtype === "completed";
}

export function extractCursorAssistantText(event: unknown): string | undefined {
  if (!isRecord(event)) {
    return undefined;
  }

  if (event.type === "result" && typeof event.result === "string") {
    return event.result;
  }

  if (event.type === "assistant") {
    if (event.subtype === "delta" && typeof event.text === "string") {
      return event.text;
    }
    const message = event.message;
    if (isRecord(message) && Array.isArray(message.content)) {
      return message.content
        .map((part) => {
          if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
            return part.text;
          }
          return "";
        })
        .join("");
    }
    if (typeof event.text === "string") {
      return event.text;
    }
  }

  return undefined;
}

export function isCursorResultEvent(event: unknown): event is {
  type: "result";
  result?: string;
  is_error?: boolean;
} {
  return isRecord(event) && event.type === "result";
}

export function extractCodexAgentText(event: unknown): string | undefined {
  if (!isRecord(event) || event.type !== "item.completed") {
    return undefined;
  }
  const item = event.item;
  if (!isRecord(item) || item.type !== "agent_message") {
    return undefined;
  }
  return typeof item.text === "string" ? item.text : undefined;
}

export function parseJsonLine(line: string): unknown | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
