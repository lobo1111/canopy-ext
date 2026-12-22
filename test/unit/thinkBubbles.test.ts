import { describe, expect, it, vi } from "vitest";
import { version } from "../../package.json";
import { ChatStorage } from "../../src/services/chatStorage";
import { ChatService, DemoLlmProvider, type LlmProvider } from "../../src/services/chatService";
import { CursorCliProvider } from "../../src/services/ai/cursorCliProvider";
import { createCodexAppServerSession } from "../../src/services/ai/codexCliProvider";
import { ProviderRouter } from "../../src/services/ai/providerRouter";
import { buildCliPrompt } from "../../src/services/ai/promptBuilder";
import type { ActionRegistry } from "../../src/tools/actionRegistry";
import type { Logger } from "../../src/output/logger";
import type { AiConfig, AiProvider } from "../../src/services/ai/types";
import type { ChatMessage } from "../../shared/protocol";

const emptyFlags = {
  label: "test", headlessWords: [], yoloWords: [], modelFlag: "", cwdFlag: "",
};

function mockLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  } as unknown as Logger;
}

function mockRegistry(): ActionRegistry {
  return {
    listTools: () => [],
    getTool: () => undefined,
    execute: async () => "ok",
  } as unknown as ActionRegistry;
}

async function replayCursor(events: unknown[]) {
  const cli = { enabled: true, command: "test", ...emptyFlags, model: "", extraArgs: [] };
  const provider = new CursorCliProvider(() => ({
    enabled: true, provider: "cursor", fallbackOrder: [],
    timeoutMs: 1000, providers: new Map([["cursor", cli]]),
  }), mockLogger());
  const runner = await import("../../src/services/ai/cliRunner");
  const spy = vi.spyOn(runner, "runCli").mockImplementationOnce(async ({ onStdoutLine }) => {
    for (const event of events) onStdoutLine?.(JSON.stringify(event));
    return { stdout: "", stderr: "", exitCode: 0, signal: null, timedOut: false };
  });
  const chunks: string[] = [];
  const replaces: string[] = [];
  const thinks: string[] = [];
  const thinkEnds: number[] = [];
  try {
    const result = await provider.complete({
      messages: [], scope: { kind: "general" }, tools: [], cwd: "/tmp", timeoutMs: 1000,
      onChunk: (text) => chunks.push(text),
      onReplace: (text) => replaces.push(text),
      onThinkStart: () => thinks.push(""),
      onThinkDelta: (text) => {
        thinks[thinks.length - 1] = (thinks[thinks.length - 1] ?? "") + text;
      },
      onThinkEnd: () => thinkEnds.push(thinks.length),
    });
    return { chunks, replaces, thinks, thinkEnds, content: result.content };
  } finally {
    spy.mockRestore();
  }
}

function startCodex() {
  const lines: string[] = [];
  const chunks: string[] = [];
  const thinks: string[] = [];
  const session = createCodexAppServerSession({
    cwd: "/tmp/ws",
    model: "",
    prompt: "Hello",
    imagePaths: [],
    clientVersion: version,
    writeLine: (line) => lines.push(line),
    onChunk: (delta) => chunks.push(delta),
    onThinkStart: () => thinks.push(""),
    onThinkDelta: (delta) => {
      thinks[thinks.length - 1] = (thinks[thinks.length - 1] ?? "") + delta;
    },
  });
  const done = session.run();
  const settled = done.then(() => undefined, () => undefined);
  return { session, lines, chunks, thinks, done, settled };
}

async function handshake(ctx: ReturnType<typeof startCodex>): Promise<void> {
  await vi.waitFor(() => expect(ctx.lines.length).toBeGreaterThan(0));
  const init = JSON.parse(ctx.lines[0]) as { id: string };
  ctx.session.handleLine(JSON.stringify({ jsonrpc: "2.0", id: init.id, result: {} }));
  await vi.waitFor(() => {
    expect(ctx.lines.some((line) => line.includes("thread/start"))).toBe(true);
  });
  const thread = ctx.lines.map((line) => JSON.parse(line) as { id?: string; method?: string })
    .find((message) => message.method === "thread/start");
  ctx.session.handleLine(JSON.stringify({
    jsonrpc: "2.0",
    id: thread?.id,
    result: { thread: { id: "th-1" } },
  }));
  await vi.waitFor(() => {
    expect(ctx.lines.some((line) => line.includes("turn/start"))).toBe(true);
  });
}

describe("think bubbles", () => {
  it("replays Cursor thinking then hello as one think and outcome hello", async () => {
    const replayed = await replayCursor([
      { type: "thinking", subtype: "delta", text: "The" },
      { type: "thinking", subtype: "delta", text: " user wants hello." },
      { type: "thinking", subtype: "completed" },
      { type: "assistant", subtype: "delta", text: "hello" },
      { type: "result", result: "hello", is_error: false },
    ]);
    expect(replayed.thinks).toEqual(["The user wants hello."]);
    expect(replayed.content).toBe("hello");
    expect(replayed.content).not.toContain("user wants");
    expect(replayed.chunks.join("")).toBe("hello");
    expect(replayed.replaces).toEqual([]);
  });

  it("keeps two Cursor thinking bursts across a tool_call as separate thinks", async () => {
    const replayed = await replayCursor([
      { type: "thinking", subtype: "delta", text: "First" },
      { type: "thinking", subtype: "completed" },
      { type: "tool_call", subtype: "started" },
      { type: "thinking", subtype: "delta", text: "Second" },
      { type: "thinking", subtype: "completed" },
      { type: "assistant", subtype: "delta", text: "done" },
      { type: "result", result: "done", is_error: false },
    ]);
    expect(replayed.thinks).toEqual(["First", "Second"]);
    expect(replayed.thinkEnds).toEqual([1, 2]);
    expect(replayed.content).toBe("done");
  });

  it("does not send Cursor thinking events through onChunk or onReplace", async () => {
    const replayed = await replayCursor([
      { type: "thinking", subtype: "delta", text: "hidden think" },
      { type: "thinking", subtype: "completed" },
      { type: "result", result: "hello", is_error: false },
    ]);
    expect(replayed.chunks.join("")).not.toContain("hidden think");
    expect(replayed.replaces.join("")).not.toContain("hidden think");
    expect(replayed.thinks).toEqual(["hidden think"]);
    expect(replayed.content).toBe("hello");
  });

  it("closes an open Cursor think when assistant text arrives", async () => {
    const replayed = await replayCursor([
      { type: "thinking", subtype: "delta", text: "Plan" },
      { type: "assistant", subtype: "delta", text: "hello" },
      { type: "result", result: "hello", is_error: false },
    ]);
    expect(replayed.thinks).toEqual(["Plan"]);
    expect(replayed.thinkEnds).toEqual([1]);
    expect(replayed.content).toBe("hello");
  });

  it("streams Codex summary thinking then Done as one think and outcome Done", async () => {
    const ctx = startCodex();
    try {
      await handshake(ctx);
      ctx.session.handleLine(JSON.stringify({
        method: "item/started",
        params: { item: { type: "reasoning", id: "r1", summary: [], content: [] } },
      }));
      ctx.session.handleLine(JSON.stringify({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "r1", delta: "Checking specs", summaryIndex: 0 },
      }));
      ctx.session.handleLine(JSON.stringify({
        method: "item/completed",
        params: { item: { type: "reasoning", id: "r1", summary: ["Checking specs"], content: [] } },
      }));
      ctx.session.handleLine(JSON.stringify({
        method: "item/agentMessage/delta",
        params: { delta: "Done" },
      }));
      ctx.session.handleLine(JSON.stringify({ method: "turn/completed" }));
      await expect(ctx.done).resolves.toBe("Done");
      expect(ctx.thinks).toEqual(["Checking specs"]);
      expect(ctx.chunks).toEqual(["Done"]);
    } finally {
      if (!ctx.session.hasSettled()) ctx.session.abort(new Error("test cleanup"));
      await ctx.settled;
    }
  });

  it("uses Codex reasoning textDelta only when that item emitted no summary text", async () => {
    const withSummary = startCodex();
    try {
      await handshake(withSummary);
      withSummary.session.handleLine(JSON.stringify({
        method: "item/reasoning/textDelta",
        params: { itemId: "r1", delta: "raw secret", contentIndex: 0 },
      }));
      withSummary.session.handleLine(JSON.stringify({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "r1", delta: "Safe summary", summaryIndex: 0 },
      }));
      withSummary.session.handleLine(JSON.stringify({
        method: "item/completed",
        params: { item: { type: "reasoning", id: "r1", summary: ["Safe summary"], content: ["raw secret"] } },
      }));
      withSummary.session.handleLine(JSON.stringify({
        method: "item/agentMessage/delta",
        params: { delta: "Done" },
      }));
      withSummary.session.handleLine(JSON.stringify({ method: "turn/completed" }));
      await expect(withSummary.done).resolves.toBe("Done");
      expect(withSummary.thinks).toEqual(["Safe summary"]);
      expect(withSummary.thinks.join("")).not.toContain("raw secret");
    } finally {
      if (!withSummary.session.hasSettled()) withSummary.session.abort(new Error("test cleanup"));
      await withSummary.settled;
    }

    const rawOnly = startCodex();
    try {
      await handshake(rawOnly);
      rawOnly.session.handleLine(JSON.stringify({
        method: "item/reasoning/textDelta",
        params: { itemId: "r2", delta: "Need the file list", contentIndex: 0 },
      }));
      rawOnly.session.handleLine(JSON.stringify({
        method: "item/completed",
        params: { item: { type: "reasoning", id: "r2", summary: [], content: ["Need the file list"] } },
      }));
      rawOnly.session.handleLine(JSON.stringify({
        method: "item/agentMessage/delta",
        params: { delta: "Done" },
      }));
      rawOnly.session.handleLine(JSON.stringify({ method: "turn/completed" }));
      await expect(rawOnly.done).resolves.toBe("Done");
      expect(rawOnly.thinks).toEqual(["Need the file list"]);
    } finally {
      if (!rawOnly.session.hasSettled()) rawOnly.session.abort(new Error("test cleanup"));
      await rawOnly.settled;
    }
  });

  it("starts a new Codex think bubble on summaryPartAdded", async () => {
    const ctx = startCodex();
    try {
      await handshake(ctx);
      ctx.session.handleLine(JSON.stringify({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "r1", delta: "Part one", summaryIndex: 0 },
      }));
      ctx.session.handleLine(JSON.stringify({
        method: "item/reasoning/summaryPartAdded",
        params: { itemId: "r1", summaryIndex: 1 },
      }));
      ctx.session.handleLine(JSON.stringify({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "r1", delta: "Part two", summaryIndex: 1 },
      }));
      ctx.session.handleLine(JSON.stringify({
        method: "item/agentMessage/delta",
        params: { delta: "Done" },
      }));
      ctx.session.handleLine(JSON.stringify({ method: "turn/completed" }));
      await expect(ctx.done).resolves.toBe("Done");
      expect(ctx.thinks).toEqual(["Part one", "Part two"]);
    } finally {
      if (!ctx.session.hasSettled()) ctx.session.abort(new Error("test cleanup"));
      await ctx.settled;
    }
  });

  it("does not append Codex reasoning to the session outcome text", async () => {
    const ctx = startCodex();
    try {
      await handshake(ctx);
      ctx.session.handleLine(JSON.stringify({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "r1", delta: "Checking specs", summaryIndex: 0 },
      }));
      ctx.session.handleLine(JSON.stringify({
        method: "item/agentMessage/delta",
        params: { delta: "Done" },
      }));
      ctx.session.handleLine(JSON.stringify({ method: "turn/completed" }));
      await expect(ctx.done).resolves.toBe("Done");
      expect(ctx.chunks.join("")).toBe("Done");
    } finally {
      if (!ctx.session.hasSettled()) ctx.session.abort(new Error("test cleanup"));
      await ctx.settled;
    }
  });

  it("records ChatService history as user, think, think, assistant", async () => {
    const seen: ChatMessage[][] = [];
    const provider: LlmProvider = {
      complete: async (input) => {
        seen.push(input.messages);
        input.onThinkDelta?.("First thought");
        input.onThinkEnd?.();
        input.onThinkDelta?.("Second thought");
        input.onThinkEnd?.();
        input.onChunk?.("hello");
        return { content: "hello", providerId: "cursor" };
      },
    };
    const service = new ChatService(mockRegistry(), provider, mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(scope, "hi");
    const history = service.getHistory(scope);
    expect(history.map((message) => message.role)).toEqual(["user", "think", "think", "assistant"]);
    expect(history[1]?.content).toBe("First thought");
    expect(history[2]?.content).toBe("Second thought");
    expect(history[3]?.content).toBe("hello");
    expect(history[3]?.content).not.toContain("thought");
    expect(seen[0]?.some((message) => message.role === "think")).toBe(false);
    expect(seen[0]?.map((message) => message.role)).toEqual(["user"]);
  });

  it("keeps think bubbles after stop, provider error, and empty assistant cleanup", async () => {
    const stopping: LlmProvider = {
      complete: async (input) => {
        input.onThinkDelta?.("Still thinking");
        await new Promise<void>((_resolve, reject) => {
          input.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
        return { content: "late", providerId: "cursor" };
      },
    };
    const stopService = new ChatService(mockRegistry(), stopping, mockLogger());
    const stopScope = stopService.ensureScope({ kind: "general" });
    const send = stopService.sendUserMessage(stopScope, "hi");
    await vi.waitFor(() => {
      expect(stopService.getHistory(stopScope).some((message) => message.role === "think")).toBe(true);
    });
    stopService.stopChat(stopScope);
    await send;
    expect(stopService.getHistory(stopScope).map((message) => message.role)).toEqual([
      "user", "think", "assistant",
    ]);
    expect(stopService.getHistory(stopScope)[1]?.content).toBe("Still thinking");

    const failing: LlmProvider = {
      complete: async (input) => {
        input.onThinkDelta?.("Looked around");
        throw new Error("offline");
      },
    };
    const failService = new ChatService(mockRegistry(), failing, mockLogger());
    const failScope = failService.ensureScope({ kind: "general" });
    await failService.sendUserMessage(failScope, "hi");
    expect(failService.getHistory(failScope).map((message) => message.role)).toEqual([
      "user", "think", "assistant",
    ]);
    expect(failService.getHistory(failScope)[1]?.content).toBe("Looked around");
    expect(failService.getHistory(failScope)[2]?.content).toContain("offline");
  });

  it("omits think content from the next CLI prompt", () => {
    const prompt = buildCliPrompt({
      scope: { kind: "general" },
      messages: [
        { id: "u", role: "user", content: "hello", timestamp: 1 },
        { id: "t", role: "think", content: "secret plan", timestamp: 2 },
        { id: "a", role: "assistant", content: "hi there", timestamp: 3 },
      ],
      tools: [],
    });
    expect(prompt).toContain("USER: hello");
    expect(prompt).toContain("ASSISTANT: hi there");
    expect(prompt).not.toContain("secret plan");
    expect(prompt).not.toContain("THINK:");
  });

  it("loads and saves role think and rejects unknown roles or think metadata", async () => {
    const data = new Map<string, unknown>();
    const storage = new ChatStorage(
      {
        get: <T>(key: string, fallback?: T) => (data.get(key) ?? fallback) as T,
        update: async (key: string, value: unknown) => {
          data.set(key, JSON.parse(JSON.stringify(value)));
        },
      },
      vi.fn(),
    );
    storage.save("general", () => ({
      version: 1,
      activeChatId: "c1",
      threads: [{
        id: "c1",
        title: "Chat 1",
        createdAt: 1,
        updatedAt: 2,
        messages: [
          { id: "u", role: "user", content: "hi", timestamp: 1 },
          { id: "t", role: "think", content: "plan", timestamp: 2 },
          { id: "a", role: "assistant", content: "hello", timestamp: 3 },
        ],
      }],
    }));
    await storage.flush();
    expect(storage.load("general")?.threads[0]?.messages.map((message) => message.role)).toEqual([
      "user", "think", "assistant",
    ]);

    data.set("chats.general", {
      version: 1,
      activeChatId: "c1",
      threads: [{
        id: "c1",
        title: "Chat 1",
        createdAt: 1,
        updatedAt: 2,
        messages: [{ id: "x", role: "narrator", content: "nope", timestamp: 1 }],
      }],
    });
    expect(() => storage.load("general")).toThrow(/could not be opened/i);

    data.set("chats.general", {
      version: 1,
      activeChatId: "c1",
      threads: [{
        id: "c1",
        title: "Chat 1",
        createdAt: 1,
        updatedAt: 2,
        messages: [{
          id: "t",
          role: "think",
          content: "plan",
          timestamp: 1,
          attachments: [],
        }],
      }],
    });
    expect(() => storage.load("general")).toThrow(/could not be opened/i);
  });

  it("persists think bubbles across ChatService reload", async () => {
    const data = new Map<string, unknown>();
    const open = () => {
      const storage = new ChatStorage({
        get: <T>(key: string, fallback?: T) => (data.get(key) ?? fallback) as T,
        update: async (key: string, value: unknown) => {
          data.set(key, JSON.parse(JSON.stringify(value)));
        },
      }, vi.fn());
      const service = new ChatService(mockRegistry(), {
        complete: async (input) => {
          input.onThinkDelta?.("Reload me");
          return { content: "kept", providerId: "cursor" };
        },
      }, mockLogger(), storage);
      return { service, flush: () => storage.flush() };
    };
    const first = open();
    const scope = first.service.ensureScope({ kind: "general" });
    await first.service.sendUserMessage(scope, "hi");
    await first.flush();
    const restored = open().service.getHistory(scope);
    expect(restored.map((message) => message.role)).toEqual(["user", "think", "assistant"]);
    expect(restored[1]?.content).toBe("Reload me");
    expect(restored[2]?.content).toBe("kept");
  });

  it("leaves Demo providers with one assistant bubble and no think", async () => {
    const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(scope, "hello");
    expect(service.getHistory(scope).map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("forwards think callbacks through ProviderRouter", async () => {
    const seen: string[] = [];
    const provider: AiProvider = {
      id: "cursor",
      label: "Cursor",
      isAvailable: async () => true,
      complete: async (request) => {
        request.onThinkDelta?.("via router");
        request.onThinkEnd?.();
        return { content: "ok", providerId: "cursor" };
      },
    };
    const config: AiConfig = {
      enabled: true,
      provider: "cursor",
      fallbackOrder: ["cursor"],
      timeoutMs: 1000,
      providers: new Map([["cursor", {
        label: "cursor", command: "cursor", enabled: true, model: "", extraArgs: [],
        headlessWords: [], yoloWords: [], modelFlag: "", cwdFlag: "",
      }]]),
    };
    const router = new ProviderRouter([provider], config, mockLogger());
    await router.complete({
      messages: [],
      tools: [],
      onThinkDelta: (delta) => seen.push(delta),
      onThinkEnd: () => seen.push("end"),
    });
    expect(seen).toEqual(["via router", "end"]);
  });
});
