import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { ChatToolBridge } from "../../src/services/ai/chatToolBridge";
import {
  buildCodexMcpConfigArgs,
  CANOPY_CHAT_MCP_SERVER,
  ensureApproveMcps,
} from "../../src/services/ai/chatToolBridgeMcp";
import { buildCliPrompt } from "../../src/services/ai/promptBuilder";
import { buildCursorArgs } from "../../src/services/ai/cursorCliProvider";
import { buildCodexArgs } from "../../src/services/ai/codexCliProvider";
import { ChatService, type LlmProvider } from "../../src/services/chatService";
import { ActionRegistry } from "../../src/tools/actionRegistry";
import type { Logger } from "../../src/output/logger";
import type { ChatScope, ToolCallRecord } from "@shared/protocol";

vi.mock("vscode", () => ({}));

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

function tabToolsRegistry(execute: ActionRegistry["execute"], safeName = "canopy_list_chats"): ActionRegistry {
  return {
    listTools: () => [
      {
        name: safeName,
        description: safeName,
        riskLevel: "safe" as const,
        inputSchema: { type: "object" as const, properties: {} },
        execute: async () => "list",
      },
      {
        name: "canopy_close_other_chats",
        description: "Close others",
        riskLevel: "confirm" as const,
        inputSchema: { type: "object" as const, properties: {} },
        execute: async () => "closed",
      },
    ],
    getTool: (name: string) => {
      if (name === safeName) {
        return {
          name: safeName,
          description: safeName,
          riskLevel: "safe" as const,
          inputSchema: { type: "object" as const, properties: {} },
          execute: async () => "list",
        };
      }
      if (name === "canopy_close_other_chats") {
        return {
          name: "canopy_close_other_chats",
          description: "Close others",
          riskLevel: "confirm" as const,
          inputSchema: { type: "object" as const, properties: {} },
          execute: async () => "closed",
        };
      }
      return undefined;
    },
    execute,
  } as unknown as ActionRegistry;
}

describe("ChatToolBridge", () => {
  const bridges: ChatToolBridge[] = [];

  afterEach(() => {
    for (const bridge of bridges.splice(0)) {
      bridge.dispose();
    }
  });

  it("lists chats mid-turn with a live token (safe, no approval)", async () => {
    const bridge = new ChatToolBridge(mockLogger());
    bridges.push(bridge);
    const invoke = vi.fn(async () => 'Chats in general (1):\nchatId=c1 title="Chat 1" active=yes busy=no');
    const session = await bridge.beginTurn({
      invokingScope: { kind: "general", chatId: "c1" },
      abortSignal: new AbortController().signal,
      tools: [
        {
          name: "canopy_list_chats",
          description: "List",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      invoke,
    });
    expect(session?.live).toBe(true);
    const token = bridge.getTurnTokenForTests(session!.turnId)!;
    const result = await bridge.invokeWithToken(token, "canopy_list_chats", {});
    expect(result).toContain("chatId=c1");
    expect(invoke).toHaveBeenCalledWith("canopy_list_chats", {});
    const listed = bridge.listToolsWithToken(token);
    expect(listed.some((t) => t.name === "canopy_list_chats")).toBe(true);
  });

  it("rejects stale tokens after endTurn with no invoke", async () => {
    const bridge = new ChatToolBridge(mockLogger());
    bridges.push(bridge);
    const invoke = vi.fn(async () => "ok");
    const session = await bridge.beginTurn({
      invokingScope: { kind: "general", chatId: "c1" },
      abortSignal: new AbortController().signal,
      tools: [],
      invoke,
    });
    const token = bridge.getTurnTokenForTests(session!.turnId)!;
    bridge.endTurn(session!.turnId);
    await expect(
      bridge.invokeWithToken(token, "canopy_list_chats", {}),
    ).rejects.toThrow(/revoked|Unknown/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("revokes on abort and rejects further calls", async () => {
    const bridge = new ChatToolBridge(mockLogger());
    bridges.push(bridge);
    const invoke = vi.fn(async () => "ok");
    const ac = new AbortController();
    const session = await bridge.beginTurn({
      invokingScope: { kind: "general", chatId: "c1" },
      abortSignal: ac.signal,
      tools: [],
      invoke,
    });
    const token = bridge.getTurnTokenForTests(session!.turnId)!;
    ac.abort();
    await expect(
      bridge.invokeWithToken(token, "canopy_refresh", {}),
    ).rejects.toThrow(/revoked|Unknown|cancelled/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("writes turn-private mcp.json without touching project config", async () => {
    const bridge = new ChatToolBridge(mockLogger());
    bridges.push(bridge);
    const session = await bridge.beginTurn({
      invokingScope: { kind: "general", chatId: "c1" },
      abortSignal: new AbortController().signal,
      tools: [],
      invoke: async () => "ok",
    });
    expect(session?.cursorConfigDir).toBeTruthy();
    const mcp = JSON.parse(
      await fs.readFile(`${session!.cursorConfigDir}/mcp.json`, "utf8"),
    );
    expect(mcp.mcpServers[CANOPY_CHAT_MCP_SERVER]).toBeTruthy();
    expect(mcp.mcpServers[CANOPY_CHAT_MCP_SERVER].env.CANOPY_CHAT_BRIDGE_TOKEN).toBeTruthy();
  });
});

describe("promptBuilder bridge modes", () => {
  const tools = [
    {
      name: "canopy_list_chats",
      description: "List open chats",
      inputSchema: { type: "object", properties: {} },
    },
  ];

  it("advertises MCP invoke when bridge is on", () => {
    const prompt = buildCliPrompt({
      scope: { kind: "general" },
      messages: [{ id: "u", role: "user", content: "hi", timestamp: 1 }],
      tools,
      toolBridgeEnabled: true,
    });
    expect(prompt).toContain(CANOPY_CHAT_MCP_SERVER);
    expect(prompt).not.toContain("cannot invoke them directly");
    expect(prompt).toContain("Do not emit <<<TOOL>>>");
  });

  it("keeps describe-only fallback when bridge is off", () => {
    const prompt = buildCliPrompt({
      scope: { kind: "general" },
      messages: [{ id: "u", role: "user", content: "hi", timestamp: 1 }],
      tools,
      toolBridgeEnabled: false,
    });
    expect(prompt).toContain("cannot invoke them directly");
    expect(prompt).not.toContain(`MCP server \`${CANOPY_CHAT_MCP_SERVER}\``);
  });
});

describe("CLI MCP argv injection", () => {
  const bridgeSession = {
    turnId: "turn-1",
    serverName: CANOPY_CHAT_MCP_SERVER,
    cursorConfigDir: "/tmp/canopy-turn",
    stdio: {
      command: "/usr/bin/node",
      args: ["/tmp/canopy-turn/stdio-bridge.mjs"],
      env: {
        CANOPY_CHAT_BRIDGE_URL: "http://127.0.0.1:9",
        CANOPY_CHAT_BRIDGE_TOKEN: "secret",
      },
    },
    live: true as const,
  };

  it("adds --approve-mcps for Cursor when bridge is on", () => {
    const args = buildCursorArgs(
      { enabled: true, command: "agent", model: "", extraArgs: [],
        label: "test", headlessWords: [], yoloWords: [], modelFlag: "", cwdFlag: "" },
      "/tmp/ws",
      "prompt",
      bridgeSession,
    );
    expect(args).toContain("--approve-mcps");
    expect(args.at(-1)).toBe("prompt");
  });

  it("injects Codex -c mcp_servers.canopy_ext_chat when bridge is on", () => {
    const args = buildCodexArgs(
      { enabled: true, command: "codex", model: "", extraArgs: [],
        label: "test", headlessWords: [], yoloWords: [], modelFlag: "", cwdFlag: "" },
      "/tmp/ws",
      [],
      bridgeSession,
    );
    const mcp = buildCodexMcpConfigArgs(bridgeSession.stdio);
    expect(args.slice(0, 1 + mcp.length)).toEqual(["app-server", ...mcp]);
    expect(args.join(" ")).toContain(`mcp_servers.${CANOPY_CHAT_MCP_SERVER}`);
  });

  it("ensureApproveMcps is idempotent", () => {
    expect(
      ensureApproveMcps(["-p", "--approve-mcps", "hi"]),
    ).toEqual(["-p", "--approve-mcps", "hi"]);
  });
});

describe("ChatService CLI bridge integration", () => {
  it("ignores <<<TOOL>>> transcript text from CLI providers", async () => {
    const execute = vi.fn(async () => "refreshed");
    const registry = {
      listTools: () => [
        {
          name: "canopy_refresh",
          description: "Refresh",
          riskLevel: "safe" as const,
          inputSchema: { type: "object" as const, properties: {} },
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
      execute,
    } as unknown as ActionRegistry;
    const provider: LlmProvider = {
      complete: async () => ({
        content: 'Done <<<TOOL {"name":"canopy_refresh"} TOOL>>>',
        providerId: "cursor",
      }),
    };
    const service = new ChatService(registry, provider, mockLogger());
    const scope = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(scope, "refresh via text");
    expect(execute).not.toHaveBeenCalled();
  });

  it("invokes canopy_list_chats mid-turn via bridge and attaches a completed card", async () => {
    const execute = vi.fn(async () => 'Chats in general (1):\nchatId=x title="Chat 1" active=yes busy=no');
    const registry = tabToolsRegistry(execute);
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);

    let bridgeToken: string | undefined;
    const provider: LlmProvider = {
      complete: async (input) => {
        expect(input.toolBridge?.live).toBe(true);
        bridgeToken = bridge.getTurnTokenForTests(input.toolBridge!.turnId);
        const result = await bridge.invokeWithToken(
          bridgeToken!,
          "canopy_list_chats",
          {},
        );
        return { content: `Listed:\n${result}`, providerId: "cursor" };
      },
    };

    const service = new ChatService(registry, provider, mockLogger());
    service.setToolBridge(bridge);
    const scope = service.ensureScope({ kind: "general" });
    const cards: ToolCallRecord[] = [];
    const off = service.onToolCall((_s, tc) => {
      cards.push({ ...tc });
    });

    await service.sendUserMessage(scope, "list chats");
    off();

    expect(execute).toHaveBeenCalledWith(
      "canopy_list_chats",
      {},
      { invokingScope: scope },
    );
    expect(cards.some((c) => c.status === "completed")).toBe(true);
    const assistant = service.getHistory(scope).find((m) => m.role === "assistant");
    expect(assistant?.toolCalls?.some((t) => t.toolName === "canopy_list_chats")).toBe(
      true,
    );

    await expect(
      bridge.invokeWithToken(bridgeToken!, "canopy_list_chats", {}),
    ).rejects.toThrow(/revoked|Unknown/);
  });

  it("binds stop to the token caller after switching to the target", async () => {
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);
    const name = "canopy_stop_chat";
    const execute = vi.fn(async () => "already idle");
    let token!: string;
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const service = new ChatService(tabToolsRegistry(execute, name), {
      complete: async input => {
        token = bridge.getTurnTokenForTests(input.toolBridge!.turnId)!;
        await gate;
        return { content: "done", providerId: "cursor" };
      },
    }, mockLogger());
    service.setToolBridge(bridge);
    const caller = service.ensureScope({ kind: "general" });
    const pending = service.sendUserMessage(caller, "stop");
    await vi.waitFor(() => expect(token).toBeTruthy());
    const target = service.createChat(caller);
    await bridge.invokeWithToken(token, name, { chatId: target.chatId });
    expect(execute).toHaveBeenCalledWith(name, { chatId: target.chatId }, { invokingScope: caller });
    finish();
    await pending;
  });

  it("keeps history, tool result and pending reply on the creating tab", async () => {
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);
    const registry = new ActionRegistry({
      logger: mockLogger(), projects: {} as never, overview: {} as never,
      revealTreeItem: vi.fn(), openWebview: vi.fn(), openContextChat: vi.fn(), refresh: vi.fn(),
    });
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let first = true;
    const name = "canopy_create_chat";
    const service = new ChatService(registry, {
      complete: async input => {
        if (first) {
          first = false;
          return { content: "prior reply", providerId: "cursor" };
        }
        const token = bridge.getTurnTokenForTests(input.toolBridge!.turnId)!;
        await bridge.invokeWithToken(token, name, {});
        await gate;
        return { content: "late reply", providerId: "cursor" };
      },
    }, mockLogger());
    registry.setChatTabs({
      createChat: scope => service.createChatForTool(scope),
      stopChat: vi.fn(),
      selectChat: vi.fn(), closeOtherChats: vi.fn(), deleteChat: vi.fn(),
      listThreads: vi.fn(), getActiveChatId: vi.fn(),
    });
    service.setToolBridge(bridge);
    const a = service.ensureScope({ kind: "item", itemId: "x", label: "X" });
    await service.sendUserMessage(a, "prior");
    const pending = service.sendUserMessage(a, "create");
    await vi.waitFor(() => expect(service.listThreads(a)).toHaveLength(2));
    const b = service.ensureScope(a);
    expect(b.chatId).not.toBe(a.chatId);
    expect(service.isBusy(a)).toBe(true);
    expect(service.isBusy(b)).toBe(false);
    expect(service.getHistory(b)).toEqual([]);
    finish();
    await pending;
    expect(service.isBusy(a)).toBe(false);
    expect(service.getActiveChatId(a)).toBe(b.chatId);
    expect(service.getHistory(b)).toEqual([]);
    const result = JSON.stringify({ chatId: b.chatId, title: "Chat 2" });
    expect(service.getHistory(a)).toMatchObject([
      { content: "prior" }, { content: "prior reply" }, { content: "create" },
      { role: "assistant", content: "late reply", toolCalls: [{
        toolName: name, status: "completed",
        result,
      }] },
      { role: "tool", content: result },
    ]);
  });

  it("keeps a deferred reply and selection result on the invoking tab", async () => {
    const name = "canopy_select_chat";
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let target: ChatScope;
    const execute: ActionRegistry["execute"] = async (_, args, ctx) =>
      JSON.stringify(service.selectChatForTool(ctx!.invokingScope!, String(args.chatId)));
    const provider: LlmProvider = {
      complete: async input => {
        const token = bridge.getTurnTokenForTests(input.toolBridge!.turnId)!;
        await bridge.invokeWithToken(token, name, { chatId: target.chatId });
        await gate;
        return { content: "late reply", providerId: "cursor" };
      },
    };
    const service = new ChatService(tabToolsRegistry(execute, name), provider, mockLogger());
    service.setToolBridge(bridge);
    const origin = service.ensureScope({ kind: "item", itemId: "x", label: "X" });
    target = service.createChat(origin);
    service.selectChat(origin, origin.chatId!);
    const pending = service.sendUserMessage(origin, "switch");
    await vi.waitFor(() => expect(service.getActiveChatId(origin)).toBe(target.chatId));
    expect(service.isBusy(origin)).toBe(true);
    expect(service.isBusy(target)).toBe(false);
    finish();
    await pending;
    expect(service.isBusy(origin)).toBe(false);
    expect(service.getActiveChatId(origin)).toBe(target.chatId);
    expect(service.getHistory(target)).toEqual([]);
    const reply = service.getHistory(origin).find(m => m.role === "assistant");
    expect(reply?.content).toBe("late reply");
    expect(reply?.toolCalls).toMatchObject([{
      toolName: name, status: "completed",
      result: JSON.stringify({ chatId: target.chatId, title: "Chat 2" }),
    }]);
  });

  it("shows awaiting_approval on the live assistant before approve closes siblings", async () => {
    const execute = vi.fn(async () => "Closed 1 other chat(s).");
    const registry = tabToolsRegistry(execute);
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);

    let resolveGate!: () => void;
    const gate = new Promise<void>((r) => {
      resolveGate = r;
    });

    const provider: LlmProvider = {
      complete: async (input) => {
        const token = bridge.getTurnTokenForTests(input.toolBridge!.turnId)!;
        const invokePromise = bridge.invokeWithToken(
          token,
          "canopy_close_other_chats",
          {},
        );
        resolveGate();
        await invokePromise;
        return { content: "Closed others.", providerId: "codex" };
      },
    };

    const service = new ChatService(registry, provider, mockLogger());
    service.setToolBridge(bridge);
    const scope = service.ensureScope({ kind: "general" });
    service.createChat(scope);
    service.selectChat(scope, scope.chatId!);

    const statuses: string[] = [];
    let liveAssistantHadCard = false;
    const offTool = service.onToolCall((s, tc) => {
      statuses.push(tc.status);
      if (tc.status === "awaiting_approval") {
        const assistant = service
          .getHistory(s)
          .filter((m) => m.role === "assistant")
          .at(-1);
        liveAssistantHadCard = Boolean(
          assistant?.toolCalls?.some((t) => t.id === tc.id),
        );
      }
    });

    const send = service.sendUserMessage(scope, "close others");
    await gate;
    await vi.waitFor(() => expect(statuses).toContain("awaiting_approval"));
    expect(liveAssistantHadCard).toBe(true);
    expect(service.listThreads(scope)).toHaveLength(2);
    expect(service.isBusy(scope)).toBe(true);

    const pendingId = service
      .getHistory(scope)
      .flatMap((m) => m.toolCalls ?? [])
      .find((t) => t.status === "awaiting_approval")!.id;
    service.approveToolCall(scope, pendingId);
    await send;
    offTool();

    expect(statuses).toContain("completed");
    expect(execute).toHaveBeenCalled();
  });

  it("denies close-others and leaves tabs unchanged", async () => {
    const execute = vi.fn(async () => "Closed");
    const registry = tabToolsRegistry(execute);
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);

    const provider: LlmProvider = {
      complete: async (input) => {
        const token = bridge.getTurnTokenForTests(input.toolBridge!.turnId)!;
        await expect(
          bridge.invokeWithToken(token, "canopy_close_other_chats", {}),
        ).rejects.toThrow(/Denied/);
        return { content: "Denied path done.", providerId: "cursor" };
      },
    };

    const service = new ChatService(registry, provider, mockLogger());
    service.setToolBridge(bridge);
    const scope = service.ensureScope({ kind: "general" });
    service.createChat(scope);
    service.selectChat(scope, scope.chatId!);

    const statuses: string[] = [];
    service.onToolCall((_s, tc) => {
      statuses.push(tc.status);
      if (tc.status === "awaiting_approval") {
        service.denyToolCall(scope, tc.id);
      }
    });

    await service.sendUserMessage(scope, "close");
    expect(statuses).toContain("denied");
    expect(execute).not.toHaveBeenCalled();
    expect(service.listThreads(scope)).toHaveLength(2);
  });

  it("stop mid-approval denies, clears busy, and revokes the token", async () => {
    const execute = vi.fn(async () => "Closed");
    const registry = tabToolsRegistry(execute);
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);

    let token: string | undefined;
    let resolveStarted!: () => void;
    const started = new Promise<void>((r) => {
      resolveStarted = r;
    });

    const provider: LlmProvider = {
      complete: async (input) => {
        token = bridge.getTurnTokenForTests(input.toolBridge!.turnId);
        const invokePromise = bridge.invokeWithToken(
          token!,
          "canopy_close_other_chats",
          {},
        );
        resolveStarted();
        await expect(invokePromise).rejects.toThrow(/Denied/);
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      },
    };

    const service = new ChatService(registry, provider, mockLogger());
    service.setToolBridge(bridge);
    const scope = service.ensureScope({ kind: "general" });
    service.createChat(scope);

    const send = service.sendUserMessage(scope, "close");
    await started;
    await vi.waitFor(() => expect(service.isBusy(scope)).toBe(true));
    service.stopChat(scope);
    await send;

    expect(execute).not.toHaveBeenCalled();
    expect(service.isBusy(scope)).toBe(false);
    expect(service.listThreads(scope)).toHaveLength(2);
    await expect(
      bridge.invokeWithToken(token!, "canopy_list_chats", {}),
    ).rejects.toThrow(/revoked|Unknown/);
  });

  it("keeps invokingScope isolation for bridge close-others", async () => {
    const execute = vi.fn(
      async (
        _name: string,
        _args: Record<string, unknown>,
        ctx?: { invokingScope?: ChatScope },
      ) => {
        if (ctx?.invokingScope?.kind !== "context") {
          throw new Error("wrong scope");
        }
        return "ok";
      },
    );
    const registry = tabToolsRegistry(execute);
    const bridge = new ChatToolBridge(mockLogger());
    bridgesPush(bridge);

    const provider: LlmProvider = {
      complete: async (input) => {
        const token = bridge.getTurnTokenForTests(input.toolBridge!.turnId)!;
        await bridge.invokeWithToken(token, "canopy_list_chats", {});
        return { content: "ok", providerId: "cursor" };
      },
    };

    const service = new ChatService(registry, provider, mockLogger());
    service.setToolBridge(bridge);
    const general = service.ensureScope({ kind: "general" });
    service.createChat(general);
    const context = service.ensureScope({
      kind: "context",
      contextId: "proj-a",
      label: "A",
    });

    await service.sendUserMessage(context, "list");
    expect(execute).toHaveBeenCalledWith(
      "canopy_list_chats",
      {},
      { invokingScope: context },
    );
    expect(service.listThreads(general)).toHaveLength(2);
  });

  it("falls back to text-only when beginTurn fails", async () => {
    const execute = vi.fn(async () => "ok");
    const registry = tabToolsRegistry(execute);
    const bridge = {
      beginTurn: vi.fn(async () => undefined),
      endTurn: vi.fn(),
      dispose: vi.fn(),
    };

    const provider: LlmProvider = {
      complete: async (input) => {
        expect(input.toolBridge).toBeUndefined();
        return { content: "text only", providerId: "cursor" };
      },
    };

    const service = new ChatService(registry, provider, mockLogger());
    service.setToolBridge(bridge as unknown as ChatToolBridge);
    const scope = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(scope, "hi");
    expect(execute).not.toHaveBeenCalled();
    expect(service.getHistory(scope).at(-1)?.content).toBe("text only");
  });
});

const liveBridges: ChatToolBridge[] = [];
function bridgesPush(bridge: ChatToolBridge): void {
  liveBridges.push(bridge);
}

afterEach(() => {
  for (const bridge of liveBridges.splice(0)) {
    bridge.dispose();
  }
});
