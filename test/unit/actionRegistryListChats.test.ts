import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatScope, ChatThreadSummary } from "@shared/protocol";
import {
  ActionRegistry,
  type ChatTabsPort,
} from "../../src/tools/actionRegistry";
import type { Logger } from "../../src/output/logger";

vi.mock("vscode", () => ({
  window: {
    showOpenDialog: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: vi.fn(),
      update: vi.fn(),
      inspect: vi.fn(),
    })),
  },
}));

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

function makeRegistry(chatTabs?: ChatTabsPort) {
  const registry = new ActionRegistry({
    logger: mockLogger(),
    projects: {
      getProjects: () => [],
      getProject: (hash: string) =>
        hash === "proj"
          ? ({ name: "Proj", workdir_hash: "proj" } as never)
          : undefined,
      addProject: vi.fn(),
      removeProject: vi.fn(),
    } as never,
    overview: { getOverview: () => undefined } as never,
    revealTreeItem: vi.fn(),
    openWebview: vi.fn(),
    openContextChat: vi.fn(),
    refresh: vi.fn(),
  });
  if (chatTabs) {
    registry.setChatTabs(chatTabs);
  }
  return registry;
}

function stubPort(
  overrides: Partial<ChatTabsPort> &
    Pick<ChatTabsPort, "listThreads" | "getActiveChatId">,
): ChatTabsPort {
  return {
    createChat: vi.fn(),
    stopChat: vi.fn(),
    selectChat: vi.fn(),
    closeOtherChats: vi.fn(),
    deleteChat: vi.fn(),
    ...overrides,
  };
}

describe("canopy_list_chats", () => {
  const invokingScope: ChatScope = {
    kind: "context",
    contextId: "proj",
    label: "Proj",
    chatId: "active-id",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("is listed with riskLevel safe", () => {
    const tool = makeRegistry().getTool("canopy_list_chats");
    expect(tool?.name).toBe("canopy_list_chats");
    expect(tool?.riskLevel).toBe("safe");
    expect(
      makeRegistry()
        .listTools()
        .some((t) => t.name === "canopy_list_chats"),
    ).toBe(true);
  });

  it("fails when chat tabs are not bound", async () => {
    const registry = makeRegistry();
    await expect(
      registry.execute("canopy_list_chats", {}, { invokingScope }),
    ).rejects.toThrow(/not bound/);
  });

  it("fails clearly without invokingScope when args omitted", async () => {
    const listThreads = vi.fn();
    const registry = makeRegistry(
      stubPort({
        listThreads,
        getActiveChatId: vi.fn(),
      }),
    );
    await expect(registry.execute("canopy_list_chats", {})).rejects.toThrow(
      /invoking/,
    );
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("lists invoking context tabs with active and busy flags", async () => {
    const threads: ChatThreadSummary[] = [
      {
        id: "active-id",
        title: "Chat 1",
        createdAt: 1,
        updatedAt: 1,
        busy: false,
      },
      {
        id: "busy-id",
        title: 'Say "hello"',
        createdAt: 2,
        updatedAt: 2,
        busy: true,
      },
    ];
    const listThreads = vi.fn().mockReturnValue(threads);
    const getActiveChatId = vi.fn().mockReturnValue("active-id");
    const registry = makeRegistry(
      stubPort({ listThreads, getActiveChatId }),
    );

    const message = await registry.execute(
      "canopy_list_chats",
      {},
      { invokingScope },
    );

    expect(listThreads).toHaveBeenCalledWith({
      kind: "context",
      contextId: "proj",
      label: "Proj",
    });
    expect(getActiveChatId).toHaveBeenCalledWith({
      kind: "context",
      contextId: "proj",
      label: "Proj",
    });
    expect(message).toContain("Chats in context:proj (2):");
    expect(message).toContain(
      'chatId=active-id title="Chat 1" active=yes busy=no',
    );
    expect(message).toContain(
      "chatId=busy-id title=\"Say 'hello'\" active=no busy=yes",
    );
    expect(message.match(/active=yes/g)).toHaveLength(1);
    expect(message).not.toMatch(/message body|role=|content=/i);
  });

  it("does not ask the port for general when listing context", async () => {
    const listThreads = vi.fn().mockReturnValue([]);
    const getActiveChatId = vi.fn().mockReturnValue("x");
    const registry = makeRegistry(
      stubPort({ listThreads, getActiveChatId }),
    );

    await registry.execute(
      "canopy_list_chats",
      { kind: "context", projectHash: "proj" },
    );

    expect(listThreads).toHaveBeenCalledTimes(1);
    const scopeArg = listThreads.mock.calls[0][0] as ChatScope;
    expect(scopeArg.kind).toBe("context");
    expect(scopeArg).not.toMatchObject({ kind: "general" });
  });

  it("lists general parent without invokingScope", async () => {
    const threads: ChatThreadSummary[] = [
      {
        id: "g1",
        title: "Chat 1",
        createdAt: 1,
        updatedAt: 1,
        busy: false,
      },
    ];
    const listThreads = vi.fn().mockReturnValue(threads);
    const getActiveChatId = vi.fn().mockReturnValue("g1");
    const registry = makeRegistry(
      stubPort({ listThreads, getActiveChatId }),
    );

    const message = await registry.execute("canopy_list_chats", {
      kind: "general",
    });

    expect(listThreads).toHaveBeenCalledWith({ kind: "general" });
    expect(message).toContain("Chats in general (1):");
    expect(message).toContain('chatId=g1 title="Chat 1" active=yes busy=no');
  });

  it("rejects context without projectHash", async () => {
    const listThreads = vi.fn();
    const registry = makeRegistry(
      stubPort({ listThreads, getActiveChatId: vi.fn() }),
    );
    await expect(
      registry.execute("canopy_list_chats", { kind: "context" }),
    ).rejects.toThrow(/projectHash/);
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("rejects item without itemId", async () => {
    const listThreads = vi.fn();
    const registry = makeRegistry(
      stubPort({ listThreads, getActiveChatId: vi.fn() }),
    );
    await expect(
      registry.execute("canopy_list_chats", { kind: "item" }),
    ).rejects.toThrow(/itemId/);
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("rejects unknown kind", async () => {
    const listThreads = vi.fn();
    const registry = makeRegistry(
      stubPort({ listThreads, getActiveChatId: vi.fn() }),
    );
    await expect(
      registry.execute("canopy_list_chats", { kind: "bogus" }),
    ).rejects.toThrow(/unknown kind/);
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("rejects projectHash without kind", async () => {
    const listThreads = vi.fn();
    const registry = makeRegistry(
      stubPort({ listThreads, getActiveChatId: vi.fn() }),
    );
    await expect(
      registry.execute("canopy_list_chats", { projectHash: "proj" }),
    ).rejects.toThrow(/require kind/);
    expect(listThreads).not.toHaveBeenCalled();
  });

});

describe("canopy_select_chat", () => {
  const name = "canopy_select_chat";
  const invokingScope: ChatScope = { kind: "general", chatId: "a" };
  const ctx = { invokingScope };
  const selectChat = vi.fn(() => ({ chatId: "b", title: "Second" }));
  const registry = makeRegistry(stubPort({
    listThreads: vi.fn(), getActiveChatId: vi.fn(), selectChat,
  }));

  beforeEach(() => { selectChat.mockClear(); });

  it("advertises safe scoped selection and returns the selected metadata", async () => {
    expect(registry.listTools().find(t => t.name === name)).toMatchObject({
      riskLevel: "safe", inputSchema: { required: ["chatId"] },
    });
    const result = await registry.execute(name, { chatId: " b " }, ctx);
    expect(JSON.parse(result)).toEqual({ chatId: "b", title: "Second" });
    expect(selectChat).toHaveBeenCalledWith(invokingScope, "b");
  });

  it("requires a binding and invoking scope", async () => {
    await expect(makeRegistry().execute(name, { chatId: "b" }, ctx)).rejects.toThrow(/not bound/);
    await expect(registry.execute(name, { chatId: "b" })).rejects.toThrow(/invoking chat scope/);
    expect(selectChat).not.toHaveBeenCalled();
  });

  it.each([{}, { chatId: " " }, { chatId: 1 }, { chatId: "b", kind: "general" },
    { chatId: "b", itemId: "x" }, { chatId: "b", scope: invokingScope },
  ])("rejects malformed or extra arguments %j", async args => {
    await expect(registry.execute(name, args, ctx)).rejects.toThrow(/chatId/);
    expect(selectChat).not.toHaveBeenCalled();
  });
});

describe("canopy_create_chat", () => {
  const name = "canopy_create_chat";
  const ctx = { invokingScope: { kind: "general", chatId: "a" } as ChatScope };
  const createChat = vi.fn(() => ({ chatId: "b", title: "New" }));
  const registry = makeRegistry(stubPort({
    listThreads: vi.fn(), getActiveChatId: vi.fn(), createChat,
  }));

  beforeEach(() => { createChat.mockClear(); });

  it("advertises safe creation and dispatches once with the invoking scope", async () => {
    expect(registry.listTools().find(tool => tool.name === name)).toMatchObject({
      riskLevel: "safe", inputSchema: { type: "object", properties: {} },
    });
    expect(await registry.execute(name, {}, ctx)).toBe('{"chatId":"b","title":"New"}');
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(createChat).toHaveBeenCalledWith(ctx.invokingScope);
  });

  it("rejects missing prerequisites and all arguments before dispatch", async () => {
    await expect(makeRegistry().execute(name, {}, ctx)).rejects.toThrow(/not bound/);
    await expect(registry.execute(name, {})).rejects.toThrow(/invoking chat scope/);
    for (const args of [null, [], "", { chatId: "a" }, { kind: "item" },
      { projectHash: "x" }, { itemId: "x" }, { title: "New" }]) {
      await expect(registry.execute(name, args as Record<string, unknown>, ctx))
        .rejects.toThrow(/empty argument object/);
    }
    expect(createChat).not.toHaveBeenCalled();
  });
});

describe("canopy_stop_chat", () => {
  const name = "canopy_stop_chat";
  const invokingScope: ChatScope = { kind: "general", chatId: "caller" };
  const port = stubPort({ listThreads: vi.fn(), getActiveChatId: vi.fn() });
  const registry = makeRegistry(port);

  beforeEach(() => vi.clearAllMocks());

  it("advertises a safe tool requiring a chat id", () => {
    expect(registry.listTools().find(tool => tool.name === name)).toMatchObject({
      riskLevel: "safe",
      inputSchema: { properties: { chatId: { type: "string" } }, required: ["chatId"] },
    });
  });

  it.each(["stopped", "already idle"] as const)("returns %s for the explicit sibling", async status => {
    vi.mocked(port.stopChat).mockReturnValue(status);
    const result = await registry.execute(name, { chatId: " sibling " }, { invokingScope });
    expect(JSON.parse(result)).toEqual({ chatId: "sibling", status });
    expect(port.stopChat).toHaveBeenCalledWith(invokingScope, "sibling");
  });

  it("rejects unbound calls and missing caller ids", async () => {
    const args = { chatId: "target" };
    await expect(makeRegistry().execute(name, args, { invokingScope })).rejects.toThrow(/available/);
    await expect(registry.execute(name, args)).rejects.toThrow(/invoking/);
    await expect(registry.execute(name, args, { invokingScope: { kind: "general" } })).rejects.toThrow(/invoking/);
    expect(port.stopChat).not.toHaveBeenCalled();
  });

  it.each([{}, { chatId: 1 }, { chatId: " " }, { chatId: " caller " },
    { chatId: "target", contextId: "other" }, { chatId: "target", scope: invokingScope },
  ])("rejects invalid or self-directed arguments %j", async args => {
    await expect(registry.execute(name, args, { invokingScope })).rejects.toThrow(/chatId|invoking/);
    expect(port.stopChat).not.toHaveBeenCalled();
    expect(port.listThreads).not.toHaveBeenCalled();
  });
});

it("rejects explicit list overrides outside the invoking parent", async () => {
  const listThreads = vi.fn();
  const registry = makeRegistry(stubPort({ listThreads, getActiveChatId: vi.fn() }));
  const general: ChatScope = { kind: "general" };
  const project: ChatScope = { kind: "context", contextId: "proj", label: "Proj" };
  await expect(registry.execute("canopy_list_chats", { kind: "context", projectHash: "proj" },
    { invokingScope: general })).rejects.toThrow(/invoking/);
  await expect(registry.execute("canopy_list_chats", { kind: "general" },
    { invokingScope: project })).rejects.toThrow(/invoking/);
  await expect(registry.execute("canopy_list_chats", { kind: "context", projectHash: "other" },
    { invokingScope: project })).rejects.toThrow(/invoking/);
  expect(listThreads).not.toHaveBeenCalled();
});
