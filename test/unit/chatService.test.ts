import { ChatStorage } from "../../src/services/chatStorage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ChatService, DemoLlmProvider, type LlmProvider } from "../../src/services/chatService";
import { AttachmentStaging } from "../../src/services/attachmentStaging";
import { AiDisabledError, AiUnavailableError } from "../../src/services/ai/types";
import type { ActionRegistry } from "../../src/tools/actionRegistry";
import type { Logger } from "../../src/output/logger";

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

function mockRegistry(executeImpl?: (name: string) => Promise<string>): ActionRegistry {
  return {
    listTools: () => [
      {
        name: "canopy_refresh",
        description: "Refresh",
        riskLevel: "safe",
        inputSchema: { type: "object", properties: {} },
        execute: async () => "ok",
      },
    ],
    getTool: (name: string) =>
      name === "canopy_refresh"
        ? {
            name: "canopy_refresh",
            description: "Refresh",
            riskLevel: "safe" as const,
            inputSchema: { type: "object" as const, properties: {} },
            execute: async () => "ok",
          }
        : undefined,
    execute: executeImpl ?? (async () => "refreshed"),
  } as unknown as ActionRegistry;
}

describe("ChatService", () => {
  it("createChat accepts an optional title that skips default Chat N naming", () => {
    const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
    const scope = service.ensureScope({ kind: "context", contextId: "p", label: "P" });
    const created = service.createChat(scope, { title: "Blocked: Feature" });
    const thread = service.listThreads(created).find((t) => t.id === created.chatId);
    expect(thread?.title).toBe("Blocked: Feature");
  });

  it("rejects stale callers, self and foreign stop targets without loading or mutating chats", () => {
    const storage = { load: vi.fn(), save: vi.fn() };
    const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger(), storage as unknown as ChatStorage);
    const caller = service.ensureScope({ kind: "general" });
    const sibling = service.createChat(caller);
    const context = service.ensureScope({ kind: "context", contextId: "x", label: "X" });
    const item = service.ensureScope({ kind: "item", itemId: "x", label: "X" });
    const changed = vi.fn();
    service.onBusy(changed);
    service.onThreadsChanged(changed);
    const stop = vi.spyOn(service, "stopChat");
    storage.load.mockClear();
    storage.save.mockClear();
    for (const scope of [caller, context, item]) {
      for (const target of [caller, context, item]) {
        if (scope === target) continue;
        expect(() => service.stopChatForTool(scope, target.chatId!)).toThrow(/Unknown or out-of-scope/);
      }
    }
    expect(() => service.stopChatForTool(caller, "missing")).toThrow(/Unknown or out-of-scope/);
    expect(() => service.stopChatForTool(caller, caller.chatId!)).toThrow(/Cannot stop/);
    expect(() => service.stopChatForTool({ kind: "general" }, sibling.chatId!)).toThrow(/invoking/);
    expect(() => service.stopChatForTool({ ...caller, chatId: "stale" }, sibling.chatId!)).toThrow(/invoking/);
    expect(() => service.stopChatForTool({
      kind: "item", itemId: "unloaded", label: "Other", chatId: caller.chatId,
    }, sibling.chatId!)).toThrow(/invoking/);
    expect(service.stopChatForTool(caller, sibling.chatId!)).toBe("already idle");
    expect(stop).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(storage.load).not.toHaveBeenCalled();
    expect(storage.save).not.toHaveBeenCalled();
  });

  it("keeps sessions isolated by scope", async () => {
    const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
    const general = service.ensureScope({ kind: "general" });
    const item = service.ensureScope({
      kind: "item",
      itemId: "agent-1",
      label: "Planner",
    });

    await service.sendUserMessage(general, "hello");
    await service.sendUserMessage(item, "hello item");

    expect(service.getHistory(general).some((m) => m.content.includes("hello"))).toBe(
      true,
    );
    expect(service.getHistory(item).some((m) => m.content.includes("hello item"))).toBe(
      true,
    );
    expect(service.getHistory(general).some((m) => m.content.includes("hello item"))).toBe(
      false,
    );
  });

  it("runs demo tool calls for refresh", async () => {
    const execute = vi.fn(async () => "Explorer refreshed");
    const service = new ChatService(mockRegistry(execute), new DemoLlmProvider(), mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    const tools: unknown[] = [];
    const off = service.onToolCall((_scope, toolCall) => {
      tools.push(toolCall.status);
    });

    await service.sendUserMessage(scope, "please refresh");
    off();

    expect(execute).toHaveBeenCalledWith("canopy_refresh", {}, { invokingScope: scope });
    expect(tools).toContain("running");
    expect(tools).toContain("completed");
  });

  describe("closeOtherChats", () => {
    it("keeps the active (omitted id) and deletes siblings", () => {
      const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
      const a = service.ensureScope({ kind: "general" });
      const b = service.createChat(a);
      service.createChat(b);
      service.selectChat(a, a.chatId!);

      const result = service.closeOtherChats(a);
      expect(result.closedCount).toBe(2);
      expect(result.keptId).toBe(a.chatId);
      expect(service.getActiveChatId(a)).toBe(a.chatId);
      expect(service.listThreads(a).map((t) => t.id)).toEqual([a.chatId]);
      expect(result.message).toMatch(/Closed 2 other chat/);
    });

    it("keeps an explicit keepChatId", () => {
      const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
      const a = service.ensureScope({ kind: "general" });
      const b = service.createChat(a);
      const c = service.createChat(b);
      const result = service.closeOtherChats(c, b.chatId);
      expect(result.keptId).toBe(b.chatId);
      expect(result.closedCount).toBe(2);
      expect(service.getActiveChatId(a)).toBe(b.chatId);
      expect(service.listThreads(a).map((t) => t.id)).toEqual([b.chatId]);
    });

    it("throws on unknown keepChatId without deleting", () => {
      const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
      const a = service.ensureScope({ kind: "general" });
      service.createChat(a);
      expect(() => service.closeOtherChats(a, "missing-id")).toThrow(
        "Unknown chat to keep: missing-id",
      );
      expect(service.listThreads(a)).toHaveLength(2);
    });

    it("throws when keepChatId is from another parent (isolation)", () => {
      const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
      const general = service.ensureScope({ kind: "general" });
      service.createChat(general);
      const context = service.ensureScope({
        kind: "context",
        contextId: "proj-a",
        label: "A",
      });
      service.createChat(context);
      expect(() => service.closeOtherChats(context, general.chatId!)).toThrow(
        /Unknown chat to keep/,
      );
      expect(service.listThreads(general)).toHaveLength(2);
      expect(service.listThreads(context)).toHaveLength(2);
    });

    it("no-ops with a clear message when only one tab exists", () => {
      const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
      const a = service.ensureScope({ kind: "general" });
      const result = service.closeOtherChats(a);
      expect(result.closedCount).toBe(0);
      expect(result.keptId).toBe(a.chatId);
      expect(result.message).toBe(
        "No other chats to close — only one tab is open.",
      );
      expect(service.listThreads(a)).toHaveLength(1);
    });

    it("is idempotent on a second call", () => {
      const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
      const a = service.ensureScope({ kind: "general" });
      service.createChat(a);
      service.selectChat(a, a.chatId!);
      expect(service.closeOtherChats(a).closedCount).toBe(1);
      const again = service.closeOtherChats(a);
      expect(again.closedCount).toBe(0);
      expect(again.message).toMatch(/only one tab/);
      expect(service.listThreads(a)).toHaveLength(1);
    });

    it("stops a busy sibling then deletes it", async () => {
      let signal: AbortSignal | undefined;
      const provider: LlmProvider = {
        complete: async (input) => {
          signal = input.signal;
          await new Promise<void>((_resolve, reject) => {
            const timer = setTimeout(() => _resolve(), 5_000);
            input.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
          return { content: "late", providerId: "demo" };
        },
      };
      const service = new ChatService(mockRegistry(), provider, mockLogger());
      const a = service.ensureScope({ kind: "general" });
      const b = service.createChat(a);
      const sendPromise = service.sendUserMessage(b, "busy");
      await vi.waitFor(() => {
        expect(service.isBusy(b)).toBe(true);
        expect(signal).toBeTruthy();
      });

      const result = service.closeOtherChats(a, a.chatId);
      await sendPromise;

      expect(result.closedCount).toBe(1);
      expect(result.keptId).toBe(a.chatId);
      expect(service.listThreads(a).map((t) => t.id)).toEqual([a.chatId]);
      expect(service.isBusy(a)).toBe(false);
      expect(signal?.aborted).toBe(true);
    });

    it("closes context tabs without touching general", () => {
      const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
      const general = service.ensureScope({ kind: "general" });
      service.createChat(general);
      const context = service.ensureScope({
        kind: "context",
        contextId: "proj-a",
        label: "A",
      });
      const c1 = context;
      const c2 = service.createChat(context);
      service.createChat(c2);
      service.selectChat(c1, c1.chatId!);

      const result = service.closeOtherChats(c1);
      expect(result.closedCount).toBe(2);
      expect(service.listThreads(context)).toHaveLength(1);
      expect(service.listThreads(general)).toHaveLength(2);
    });

    it("awaits tool approval before closing; deny leaves siblings", async () => {
      const execute = vi.fn(async () => "Closed 1 other chat(s).");
      const registry = {
        listTools: () => [],
        getTool: (name: string) =>
          name === "canopy_close_other_chats"
            ? {
                name: "canopy_close_other_chats",
                description: "Close others",
                riskLevel: "confirm" as const,
                inputSchema: { type: "object" as const, properties: {} },
                execute: async () => "ok",
              }
            : undefined,
        execute,
      } as unknown as ActionRegistry;
      const provider: LlmProvider = {
        complete: async () => ({
          content: "Closing other chats.",
          toolCalls: [
            { id: "tc-close", name: "canopy_close_other_chats", args: {} },
          ],
          providerId: "demo",
        }),
      };
      const service = new ChatService(registry, provider, mockLogger());
      const a = service.ensureScope({ kind: "general" });
      service.createChat(a);
      service.selectChat(a, a.chatId!);
      const statuses: string[] = [];
      const off = service.onToolCall((_scope, toolCall) => {
        statuses.push(toolCall.status);
      });

      const send = service.sendUserMessage(a, "close others");
      await vi.waitFor(() => expect(statuses).toContain("awaiting_approval"));
      expect(execute).not.toHaveBeenCalled();
      expect(service.listThreads(a)).toHaveLength(2);

      service.denyToolCall(a, "tc-close");
      await send;
      off();

      expect(statuses).toContain("denied");
      expect(execute).not.toHaveBeenCalled();
      expect(service.listThreads(a)).toHaveLength(2);
    });
  });

  it("stops a busy sibling then deletes it via deleteChat", async () => {
    let signal: AbortSignal | undefined;
    const provider: LlmProvider = {
      complete: async (input) => {
        signal = input.signal;
        await new Promise<void>((_resolve, reject) => {
          const timer = setTimeout(() => _resolve(), 5_000);
          input.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
        return { content: "late", providerId: "demo" };
      },
    };
    const service = new ChatService(mockRegistry(), provider, mockLogger());
    const a = service.ensureScope({ kind: "general" });
    const b = service.createChat(a);
    const sendPromise = service.sendUserMessage(b, "busy");
    await vi.waitFor(() => {
      expect(service.isBusy(b)).toBe(true);
      expect(signal).toBeTruthy();
    });

    const next = service.deleteChat(a, b.chatId!);
    await sendPromise;

    expect(next.chatId).toBe(a.chatId);
    expect(service.listThreads(a).map((t) => t.id)).toEqual([a.chatId]);
    expect(signal?.aborted).toBe(true);
  });

  describe("canopy_delete_chat approval", () => {
    function deleteChatRegistry(execute: ReturnType<typeof vi.fn>) {
      return {
        listTools: () => [],
        getTool: (name: string) =>
          name === "canopy_delete_chat"
            ? {
                name: "canopy_delete_chat",
                description: "Delete one chat",
                riskLevel: "confirm" as const,
                inputSchema: {
                  type: "object" as const,
                  properties: { chatId: { type: "string" } },
                  required: ["chatId"],
                },
                execute: async () => "ok",
              }
            : undefined,
        execute,
      } as unknown as ActionRegistry;
    }

    it("deny leaves sibling history intact", async () => {
      const execute = vi.fn(async () => "Deleted");
      let siblingId = "";
      const provider: LlmProvider = {
        complete: async ({ messages }) => {
          const last = String(messages?.at(-1)?.content ?? "");
          if (last.includes("delete sibling")) {
            return {
              content: "Deleting sibling.",
              toolCalls: [
                {
                  id: "tc-del",
                  name: "canopy_delete_chat",
                  args: { chatId: siblingId },
                },
              ],
              providerId: "demo",
            };
          }
          return { content: "noted", providerId: "demo" };
        },
      };
      const service = new ChatService(
        deleteChatRegistry(execute),
        provider,
        mockLogger(),
      );
      const a = service.ensureScope({ kind: "general" });
      const sibling = service.createChat(a);
      siblingId = sibling.chatId!;
      await service.sendUserMessage(sibling, "keep me");
      const keptHistory = service.getHistory(sibling);
      service.selectChat(a, a.chatId!);

      const statuses: string[] = [];
      const off = service.onToolCall((_scope, toolCall) => {
        statuses.push(toolCall.status);
      });

      const send = service.sendUserMessage(a, "delete sibling");
      await vi.waitFor(() => expect(statuses).toContain("awaiting_approval"));
      expect(execute).not.toHaveBeenCalled();
      expect(service.listThreads(a)).toHaveLength(2);

      service.denyToolCall(a, "tc-del");
      await send;
      off();

      expect(statuses).toContain("denied");
      expect(execute).not.toHaveBeenCalled();
      expect(service.listThreads(a)).toHaveLength(2);
      expect(service.getHistory(sibling)).toEqual(keptHistory);
    });

    it("approve path executes delete tool after confirmation", async () => {
      const execute = vi.fn(
        async () =>
          'Deleted “Chat 2” (sibling-id). Active chat is now keep-id.',
      );
      const provider: LlmProvider = {
        complete: async () => ({
          content: "Deleting.",
          toolCalls: [
            {
              id: "tc-del",
              name: "canopy_delete_chat",
              args: { chatId: "sibling-id" },
            },
          ],
          providerId: "demo",
        }),
      };
      const service = new ChatService(
        deleteChatRegistry(execute),
        provider,
        mockLogger(),
      );
      const a = service.ensureScope({ kind: "general" });
      const statuses: string[] = [];
      const off = service.onToolCall((_scope, toolCall) => {
        statuses.push(toolCall.status);
      });

      const send = service.sendUserMessage(a, "delete");
      await vi.waitFor(() => expect(statuses).toContain("awaiting_approval"));
      expect(execute).not.toHaveBeenCalled();

      service.approveToolCall(a, "tc-del");
      await send;
      off();

      expect(statuses).toContain("completed");
      expect(execute).toHaveBeenCalledWith(
        "canopy_delete_chat",
        { chatId: "sibling-id" },
        { invokingScope: a },
      );
    });
  });

  it("streams live chunks from the provider", async () => {
    const provider: LlmProvider = {
      complete: async ({ onChunk }) => {
        onChunk?.("Hel");
        onChunk?.("lo");
        return { content: "Hello", providerId: "cursor" };
      },
    };
    const service = new ChatService(mockRegistry(), provider, mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    const chunks: string[] = [];
    const off = service.onChunk((_scope, _id, chunk) => {
      chunks.push(chunk);
    });

    await service.sendUserMessage(scope, "hi");
    off();

    expect(chunks).toEqual(["Hel", "lo"]);
    const assistant = service.getHistory(scope).find((m) => m.role === "assistant");
    expect(assistant?.content).toBe("Hello");
    expect(assistant?.provider).toBe("cursor");
  });

  it("surfaces codex_approval awaiting_approval and maps approve, deny, and stop", async () => {
    const decisions: string[] = [];
    const provider: LlmProvider = {
      complete: async (input) => {
        const decision = await input.onCodexApproval?.({
          method: "item/commandExecution/requestApproval",
          threadId: "th-1",
          turnId: "tu-1",
          itemId: "item-1",
          title: "rm -rf build",
          replyKind: "decision",
        });
        decisions.push(decision ?? "");
        if (input.signal?.aborted) {
          const error = new Error("Aborted");
          error.name = "AbortError";
          throw error;
        }
        return { content: "ok", providerId: "codex" };
      },
    };
    const service = new ChatService(mockRegistry(), provider, mockLogger());
    const scope = service.ensureScope({ kind: "general" });

    const round = async (action: "approve" | "deny" | "stop") => {
      let pendingId = "";
      const statuses: string[] = [];
      const off = service.onToolCall((_scope, toolCall) => {
        if (toolCall.toolName !== "codex_approval") {
          return;
        }
        statuses.push(toolCall.status);
        if (toolCall.status === "awaiting_approval") {
          pendingId = toolCall.id;
        }
      });
      const send = service.sendUserMessage(scope, action);
      await vi.waitFor(() => expect(statuses).toContain("awaiting_approval"));
      const assistant = service.getHistory(scope).filter((message) => message.role === "assistant").at(-1);
      expect(assistant?.toolCalls?.find((call) => call.id === pendingId)?.args).toEqual({
        method: "item/commandExecution/requestApproval",
        threadId: "th-1",
        turnId: "tu-1",
        itemId: "item-1",
        title: "rm -rf build",
      });
      if (action === "approve") {
        service.approveToolCall(scope, pendingId);
      } else if (action === "deny") {
        service.denyToolCall(scope, pendingId);
      } else {
        service.stopChat(scope);
      }
      await send;
      off();
      return statuses;
    };

    expect(await round("approve")).toContain("completed");
    expect(await round("deny")).toContain("denied");
    expect(await round("stop")).toContain("denied");
    expect(decisions).toEqual(["accept", "decline", "cancel"]);
    expect(service.isBusy(scope)).toBe(false);
  });

  it("denies a Codex permission card even when Approve is clicked", async () => {
    const provider: LlmProvider = {
      complete: async ({ onCodexApproval }) => {
        const decision = await onCodexApproval?.({
          method: "item/permissions/requestApproval",
          threadId: "th-1",
          turnId: "tu-1",
          itemId: "item-1",
          title: "network",
          replyKind: "error",
        });
        return { content: decision ?? "", providerId: "codex" };
      },
    };
    const service = new ChatService(mockRegistry(), provider, mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    let pendingId = "";
    const off = service.onToolCall((_scope, toolCall) => {
      if (toolCall.status === "awaiting_approval") {
        pendingId = toolCall.id;
      }
    });
    const send = service.sendUserMessage(scope, "permit");
    await vi.waitFor(() => expect(pendingId).not.toBe(""));
    service.approveToolCall(scope, pendingId);
    await send;
    off();
    const assistant = service.getHistory(scope).filter((message) => message.role === "assistant").at(-1);
    const card = assistant?.toolCalls?.find((call) => call.toolName === "codex_approval");
    expect(card?.status).toBe("denied");
    expect(card?.error).toBe("Denied by user");
    expect(assistant?.content).toBe("accept");
  });

  it("shows a clear notice when AI is disabled", async () => {
    const provider: LlmProvider = {
      complete: async () => {
        throw new AiDisabledError();
      },
    };
    const service = new ChatService(mockRegistry(), provider, mockLogger());
    const scope = service.ensureScope({ kind: "general" });

    await service.sendUserMessage(scope, "hi");

    const assistant = service.getHistory(scope).find((m) => m.role === "assistant");
    expect(assistant?.content).toContain("AI is turned off");
  });

  it("creates and switches chats", async () => {
    const service = new ChatService(mockRegistry(), new DemoLlmProvider(), mockLogger());
    const first = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(first, "one");

    const second = service.createChat(first);
    expect(second.chatId).not.toBe(first.chatId);
    expect(service.getHistory(second)).toHaveLength(0);

    const selected = service.selectChat(second, first.chatId!);
    expect(selected.chatId).toBe(first.chatId);
    expect(service.getHistory(selected).some((m) => m.content === "one")).toBe(true);
  });

  it("tags both partial output and the failure with the selected provider", async () => {
    const service = new ChatService(mockRegistry(), {
      complete: async ({ onChunk }) => {
        onChunk?.("partial");
        throw new AiUnavailableError("custom failed: offline", [{ providerId: "custom", reason: "offline" }]);
      },
    }, mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(scope, "hi");
    expect(service.getHistory(scope).slice(1)).toMatchObject([
      { provider: "custom", content: "partial" },
      { provider: "custom", content: "custom failed: offline" },
    ]);
  });

  it("leaves Auto exhaustion untagged", async () => {
    const service = new ChatService(mockRegistry(), {
      complete: async () => { throw new AiUnavailableError("Auto found no available provider."); },
    }, mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(scope, "hi");
    const messages = service.getHistory(scope);
    expect(messages).toHaveLength(2);
    expect(messages[1].provider).toBeUndefined();
    expect(messages[1].content).toBe("Auto found no available provider.");
  });

  it("keeps the latest progress separate from provider errors", async () => {
    const service = new ChatService(mockRegistry(), {
      complete: async ({ onChunk, onReplace }) => {
        onChunk?.("Looking");
        onReplace?.("Found");
        throw new Error("offline");
      },
    }, mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(scope, "hi");
    expect(service.isBusy(scope)).toBe(false);
    expect(service.getHistory(scope).map(m => m.content)).toEqual(["hi", "Found", expect.stringContaining("offline")]);
  });

  it.each([false, true])("stops a busy assistant turn (rewritten %s)", async (rewritten) => {
    let signal: AbortSignal | undefined;
    const provider: LlmProvider = {
      complete: async (input) => {
        signal = input.signal;
        if (rewritten) {
          input.onChunk?.("Looking");
          input.onReplace?.("Found");
        }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5_000);
          input.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            input.onReplace?.("late");
            input.onChunk?.("late");
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
        return { content: "late", providerId: "cursor" };
      },
    };
    const service = new ChatService(mockRegistry(), provider, mockLogger());
    const scope = service.ensureScope({ kind: "general" });

    const sendPromise = service.sendUserMessage(scope, "hi");
    await vi.waitFor(() => {
      expect(service.isBusy(scope)).toBe(true);
      expect(signal).toBeTruthy();
    });

    service.stopChat(scope);
    await sendPromise;

    expect(service.isBusy(scope)).toBe(false);
    const assistant = service.getHistory(scope).find((m) => m.role === "assistant");
    expect(assistant?.content).toBe(rewritten ? "Found\n\n(Stopped)" : "Stopped.");
  });

  describe("attachments", () => {
    let tmp: string;
    let staging: AttachmentStaging;

    afterEach(async () => {
      await staging?.cleanupAll();
      if (tmp) {
        await fs.rm(tmp, { recursive: true, force: true });
      }
    });

    it("accepts attachments-only sends and passes files to the LLM", async () => {
      tmp = await fs.mkdtemp(path.join(os.tmpdir(), "canopy-chat-att-"));
      staging = new AttachmentStaging(tmp);
      const seen: unknown[] = [];
      const provider: LlmProvider = {
        complete: async (input) => {
          seen.push(input.attachmentFiles);
          return { content: "saw file", providerId: "demo" };
        },
      };
      const service = new ChatService(mockRegistry(), provider, mockLogger());
      service.setAttachmentStaging(staging);
      const scope = service.ensureScope({ kind: "general" });
      let accepted = false;

      const body = Buffer.from("secret-nonce");
      await service.sendUserMessage(
        scope,
        "",
        [
          {
            id: "att-1",
            name: "nonce.txt",
            mime: "text/plain",
            size: body.byteLength,
            base64: body.toString("base64"),
          },
        ],
        { onAccepted: () => { accepted = true; } },
      );

      expect(accepted).toBe(true);
      const user = service.getHistory(scope).find((m) => m.role === "user");
      expect(user?.content).toBe("");
      expect(user?.attachments?.[0]?.name).toBe("nonce.txt");
      expect(user?.attachments?.[0]).not.toHaveProperty("base64");
      expect(seen[0]).toEqual([
        expect.objectContaining({
          name: "nonce.txt",
          kind: "text",
          textContent: "secret-nonce",
        }),
      ]);
    });

    it("rejects busy send before staging and keeps history empty of the attempt", async () => {
      tmp = await fs.mkdtemp(path.join(os.tmpdir(), "canopy-chat-att-"));
      staging = new AttachmentStaging(tmp);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const provider: LlmProvider = {
        complete: async () => {
          await gate;
          return { content: "done", providerId: "demo" };
        },
      };
      const service = new ChatService(mockRegistry(), provider, mockLogger());
      service.setAttachmentStaging(staging);
      const scope = service.ensureScope({ kind: "general" });
      const first = service.sendUserMessage(scope, "hi");
      await vi.waitFor(() => expect(service.isBusy(scope)).toBe(true));
      await expect(service.sendUserMessage(scope, "again")).rejects.toThrow(
        /already working/i,
      );
      release();
      await first;
    });
  });
});

describe("chat persistence", () => {
  function profile() {
    const data = new Map<string, unknown>();
    const report = vi.fn();
    const update = vi.fn(async (key: string, value: unknown) => {
      data.set(key, JSON.parse(JSON.stringify(value)));
    });
    function open(provider: LlmProvider = new DemoLlmProvider()) {
      const storage = new ChatStorage({
        get: <T>(key: string, fallback?: T) => (data.get(key) ?? fallback) as T,
        update,
      }, report);
      const service = new ChatService(mockRegistry(), provider, mockLogger(), storage);
      return { service, flush: () => storage.flush() };
    }
    return { open, report, data, update };
  }

  it("creates once from inactive callers and rejects invalid callers without writes", async () => {
    const { open, update } = profile();
    const { service, flush } = open();
    const create = vi.spyOn(service, "createChat");
    const changed = vi.fn();
    service.onThreadsChanged(changed);
    for (const parent of [
      { kind: "general" },
      { kind: "context", contextId: "x", label: "X" },
      { kind: "item", itemId: "x", label: "X" },
    ] as const) {
      const caller = service.ensureScope(parent);
      service.createChat(caller);
      create.mockClear();
      changed.mockClear();
      const result = service.createChatForTool(caller);
      expect(create).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(service.listThreads(parent)).toHaveLength(3);
      expect(result).toEqual({ chatId: service.getActiveChatId(parent), title: "Chat 3" });
      expect(service.getHistory(parent)).toEqual([]);
      expect(service.isBusy(parent)).toBe(false);
      service.deleteChat(parent, caller.chatId!);
      create.mockClear();
      const foreign = service.ensureScope({ kind: "item", itemId: "other", label: "Other" });
      await flush();
      update.mockClear();
      changed.mockClear();
      for (const invalid of [parent, caller, { ...parent, chatId: foreign.chatId },
        { kind: "item", itemId: "unopened", label: "Y", chatId: result.chatId } as const]) {
        expect(() => service.createChatForTool(invalid)).toThrow(/Unknown chat/);
      }
      await flush();
      expect(create).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(service.getActiveChatId(parent)).toBe(result.chatId);
    }
  });

  it("persists one selection and rejects foreign and missing targets without writes", async () => {
    const { open, update } = profile();
    const { service, flush } = open();
    const scopes = [
      service.ensureScope({ kind: "general" }),
      service.ensureScope({ kind: "context", contextId: "x", label: "X" }),
      service.ensureScope({ kind: "item", itemId: "x", label: "X" }),
    ];
    const sibling = service.createChat(scopes[0]);
    const changed = vi.fn();
    service.onThreadsChanged(changed);
    const id = scopes[0].chatId!;
    const selected = service.selectChatForTool(sibling, id);
    expect(selected).toEqual({ chatId: id, title: "Chat 1" });
    await flush();
    expect(open().service.getActiveChatId(scopes[0])).toBe(id);
    update.mockClear();
    expect(service.selectChatForTool(sibling, id)).toEqual(selected);
    for (const scope of scopes) {
      for (const target of scopes.filter(other => other !== scope)) {
        expect(() => service.selectChatForTool(scope, target.chatId!))
          .toThrow(/^Unknown chat in invoking scope$/);
      }
      expect(() => service.selectChatForTool(scope, "missing"))
        .toThrow(/^Unknown chat in invoking scope$/);
      expect(service.getActiveChatId(scope)).toBe(scope.chatId);
    }
    expect(() => service.selectChatForTool(
      { kind: "item", itemId: "unopened", label: "Other" }, id,
    )).toThrow(/^Unknown chat in invoking scope$/);
    await flush();
    expect(update).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("confirmed sibling delete survives reload; deny path is covered separately", async () => {
    const { open } = profile();
    const first = open();
    const a = first.service.ensureScope({ kind: "general" });
    const sibling = first.service.createChat(a);
    await first.service.sendUserMessage(sibling, "gone soon");
    const keptId = a.chatId!;
    const deletedId = sibling.chatId!;
    first.service.selectChat(a, keptId);
    await first.flush();

    first.service.deleteChat(a, deletedId);
    await first.flush();
    expect(first.service.listThreads(a).map((t) => t.id)).toEqual([keptId]);

    const second = open();
    expect(second.service.listThreads(a).map((t) => t.id)).toEqual([keptId]);
    expect(second.service.listThreads(a).some((t) => t.id === deletedId)).toBe(
      false,
    );
  });

  it("restores selection, metadata, ordering and empty siblings across scopes and reloads", async () => {
    const { open } = profile();
    const first = open();
    const scopes = [
      { kind: "general" },
      { kind: "context", contextId: "a", label: "Project" },
      { kind: "item", itemId: "a", label: "Item" },
    ] as const;
    const chats = [];
    for (const scope of scopes) {
      const active = first.service.ensureScope(scope);
      await first.service.sendUserMessage(active, "refresh " + scope.kind);
      const empty = first.service.createChat(scope);
      first.service.selectChat(scope, active.chatId!);
      chats.push({ active, empty });
    }
    await first.flush();
    const second = open();
    for (const { active, empty } of chats) {
      expect(second.service.listThreads(active)).toEqual(first.service.listThreads(active));
      expect(second.service.getHistory(active)).toEqual(first.service.getHistory(active));
      expect(second.service.getHistory(empty)).toEqual([]);
      expect(second.service.ensureScope(active)).toEqual(active);
      await second.service.sendUserMessage(active, "continue");
    }
    const { active, empty } = chats[0];
    second.service.deleteChat(active, active.chatId!);
    await second.flush();
    const third = open();
    expect(third.service.ensureScope(active)).toEqual(empty);
    expect(third.service.listThreads(active)).toHaveLength(1);
    for (const chat of chats.slice(1)) {
      expect(third.service.getHistory(chat.active)).toEqual(second.service.getHistory(chat.active));
      expect(third.service.listThreads(chat.active)).toHaveLength(2);
    }
    await third.flush();
    expect(open().service.listThreads(active).map(t => t.id)).toEqual([empty.chatId]);
  });

  it("restores partial output idle and ignores late replies after last-thread deletion", async () => {
    const { open } = profile();
    let finish!: () => void;
    const complete = vi.fn<LlmProvider["complete"]>(async ({ onChunk }) => {
      onChunk?.("partial");
      await new Promise<void>(resolve => { finish = resolve; });
      onChunk?.("late");
      return { content: "late", providerId: "cursor" };
    });
    const first = open({ complete });
    const scope = first.service.ensureScope({ kind: "general" });
    const turn = first.service.sendUserMessage(scope, "start");
    await first.flush();
    const restored = open({ complete }).service;
    expect(restored.getHistory(scope).map(m => m.content)).toEqual(["start", "partial"]);
    expect(restored.isBusy(scope)).toBe(false);
    expect(restored.getHistory(scope).at(-1)?.interrupted).toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);
    const lateEvent = vi.fn();
    first.service.onMessage(lateEvent);
    first.service.onChunk(lateEvent);
    first.service.onBusy(lateEvent);
    const fresh = first.service.deleteChat(scope, scope.chatId!);
    expect(fresh.chatId).not.toBe(scope.chatId);
    finish();
    await turn;
    expect(lateEvent).not.toHaveBeenCalled();
    await first.flush();
    for (let reload = 0; reload < 2; reload++) {
      const { service } = open();
      expect(service.ensureScope(scope)).toEqual(fresh);
      expect(service.getHistory(fresh)).toEqual([]);
    }
  });

  it("serializes deletion behind an in-flight save", async () => {
    const { open, data, update } = profile();
    let release!: () => void;
    update.mockImplementationOnce(async (key, value) => {
      await new Promise<void>(resolve => { release = resolve; });
      data.set(key, value);
    });
    const first = open();
    const scope = first.service.ensureScope({ kind: "general" });
    await Promise.resolve();
    const sibling = first.service.createChat(scope);
    first.service.deleteChat(scope, scope.chatId!);
    await Promise.resolve();
    expect(update).toHaveBeenCalledOnce();
    release();
    await first.flush();
    expect(open().service.listThreads(scope).map(t => t.id)).toEqual([sibling.chatId]);
  });

  it("protects unreadable history and reports write failures", async () => {
    const { open, data, report, update } = profile();
    data.set("chats.general", { version: 99 });
    const { service, flush } = open();
    expect(() => service.createChat({ kind: "general" })).toThrow("Chat history could not be opened");
    await flush();
    expect(update).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledOnce();
    update.mockRejectedValueOnce(new Error());
    service.ensureScope({ kind: "item", itemId: "a", label: "A" });
    await flush();
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("keeps the latest deletion dirty after bounded retries and recovers on flush", async () => {
    const { open, update, report } = profile();
    const first = open();
    const original = first.service.ensureScope({ kind: "general" });
    const sibling = first.service.createChat(original);
    await first.flush();
    const fail = new Error("private diagnostic");
    update.mockRejectedValueOnce(fail).mockRejectedValueOnce(fail);
    first.service.deleteChat(sibling, original.chatId!);
    await first.flush();
    expect(first.service.storageStatus(sibling)).toBe("write");
    expect(report).toHaveBeenCalledOnce();
    expect(JSON.stringify(report.mock.calls)).not.toContain(fail.message);
    await expect(first.service.sendUserMessage(original, "stale")).rejects.toThrow("Unknown chat");
    expect(first.service.getHistory(sibling)).toEqual([]);
    await first.flush();
    expect(first.service.storageStatus(sibling)).toBeUndefined();
    expect(open().service.listThreads(sibling).map(t => t.id)).toEqual([sibling.chatId]);
  });

  it("protects nested tool metadata and retries reads without overwriting history", async () => {
    const { open, data, update } = profile();
    const first = open();
    const scope = first.service.ensureScope({ kind: "general" });
    await first.service.sendUserMessage(scope, "refresh");
    await first.flush();
    const saved = data.get("chats.general") as { threads: { messages: { toolCalls: unknown }[] }[] };
    const bad = structuredClone(saved);
    bad.threads[0].messages[1].toolCalls = [{ id: "x", toolName: "refresh", args: [], status: "running" }];
    data.set("chats.general", bad);
    update.mockClear();
    const second = open();
    expect(() => second.service.ensureScope(scope)).toThrow("Chat history");
    await second.flush();
    expect(update).not.toHaveBeenCalled();
    expect(data.get("chats.general")).toBe(bad);
    data.set("chats.general", saved);
    expect(second.service.getHistory(scope)).toEqual(first.service.getHistory(scope));
    expect(second.service.storageStatus(scope)).toBeUndefined();
  });

  it("restores unfinished approvals idle without replaying or changing completed results", async () => {
    const { open, data } = profile();
    const first = open();
    const scope = first.service.ensureScope({ kind: "general" });
    await first.service.sendUserMessage(scope, "refresh");
    await first.flush();
    const saved = data.get("chats.general") as { threads: { messages: import("@shared/protocol").ChatMessage[] }[] };
    const calls = saved.threads[0].messages[1].toolCalls!;
    calls.push({ ...calls[0], id: "approval", status: "awaiting_approval", result: undefined });
    const complete = vi.fn();
    const restored = open({ complete }).service;
    restored.approveToolCall(scope, "approval");
    expect(restored.isBusy(scope)).toBe(false);
    expect(complete).not.toHaveBeenCalled();
    expect(restored.getHistory(scope)[1].toolCalls).toEqual([
      calls[0], { ...calls[1], status: "failed", error: "Interrupted by reload" },
    ]);
    expect(calls[1].status).toBe("awaiting_approval");
  });

  it("preserves long histories and independent selections when switching projects", async () => {
    const { open } = profile();
    const first = open();
    const scopes = [
      { kind: "general" }, { kind: "context", contextId: "a", label: "A" },
      { kind: "context", contextId: "b", label: "B" }, { kind: "item", itemId: "a", label: "A" },
    ] as const;
    for (const scope of scopes) {
      const a = first.service.ensureScope(scope);
      for (let i = 0; i < (scope.kind === "general" ? 150 : 1); i++) {
        await first.service.sendUserMessage(a, String(i));
      }
      const b = first.service.createChat(scope);
      await first.service.sendUserMessage(b, "second");
      first.service.createChat(scope);
      first.service.selectChat(scope, scope.kind === "context" ? a.chatId! : b.chatId!);
    }
    await first.flush();
    for (let reload = 0; reload < 2; reload++) {
      const { service } = open();
      for (const scope of scopes) {
        expect(service.ensureScope(scope)).toEqual(first.service.ensureScope(scope));
        expect(service.listThreads(scope)).toEqual(first.service.listThreads(scope));
        for (const { id } of service.listThreads(scope)) {
          const chat = { ...scope, chatId: id };
          expect(service.getHistory(chat)).toEqual(first.service.getHistory(chat));
        }
      }
    }
  });
});
