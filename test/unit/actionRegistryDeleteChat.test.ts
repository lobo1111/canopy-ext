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

function makeRegistry(chatTabs?: Partial<ChatTabsPort>) {
  const registry = new ActionRegistry({
    logger: mockLogger(),
    projects: {
      getProjects: () => [],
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
    registry.setChatTabs({
      closeOtherChats: vi.fn(),
      createChat: vi.fn(),
      stopChat: vi.fn(),
      selectChat: vi.fn(),
      listThreads: vi.fn().mockReturnValue([]),
      getActiveChatId: vi.fn().mockReturnValue(""),
      ...chatTabs,
    } as ChatTabsPort);
  }
  return registry;
}

const siblingThreads: ChatThreadSummary[] = [
  {
    id: "invoking",
    title: "Chat 1",
    createdAt: 1,
    updatedAt: 1,
    busy: false,
  },
  {
    id: "sibling",
    title: "Chat 2",
    createdAt: 2,
    updatedAt: 2,
    busy: false,
  },
];

describe("canopy_delete_chat", () => {
  const invokingScope: ChatScope = {
    kind: "context",
    contextId: "proj",
    label: "Proj",
    chatId: "invoking",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("is listed with riskLevel confirm and required chatId", () => {
    const tool = makeRegistry().getTool("canopy_delete_chat");
    expect(tool?.name).toBe("canopy_delete_chat");
    expect(tool?.riskLevel).toBe("confirm");
    expect(tool?.inputSchema.required).toEqual(["chatId"]);
    expect(tool?.description).toMatch(/permanently|history|cancelled/i);
    expect(
      makeRegistry()
        .listTools()
        .some((t) => t.name === "canopy_delete_chat"),
    ).toBe(true);
  });

  it("fails clearly without invokingScope", async () => {
    const deleteChat = vi.fn();
    const registry = makeRegistry({
      deleteChat,
      listThreads: vi.fn().mockReturnValue(siblingThreads),
    });
    await expect(
      registry.execute("canopy_delete_chat", { chatId: "sibling" }),
    ).rejects.toThrow(/invoking chat scope/);
    expect(deleteChat).not.toHaveBeenCalled();
  });

  it("fails when chat tabs are not bound", async () => {
    const registry = makeRegistry();
    await expect(
      registry.execute(
        "canopy_delete_chat",
        { chatId: "sibling" },
        { invokingScope },
      ),
    ).rejects.toThrow(/not bound/);
  });

  it("rejects empty chatId without mutating", async () => {
    const deleteChat = vi.fn();
    const listThreads = vi.fn().mockReturnValue(siblingThreads);
    const registry = makeRegistry({ deleteChat, listThreads });
    await expect(
      registry.execute(
        "canopy_delete_chat",
        { chatId: "   " },
        { invokingScope },
      ),
    ).rejects.toThrow(/requires chatId/);
    expect(deleteChat).not.toHaveBeenCalled();
    expect(listThreads).not.toHaveBeenCalled();
  });

  it("rejects self-delete without calling deleteChat", async () => {
    const deleteChat = vi.fn();
    const listThreads = vi.fn().mockReturnValue(siblingThreads);
    const registry = makeRegistry({ deleteChat, listThreads });
    await expect(
      registry.execute(
        "canopy_delete_chat",
        { chatId: "invoking" },
        { invokingScope },
      ),
    ).rejects.toThrow(/invoking chat tab/);
    expect(deleteChat).not.toHaveBeenCalled();
  });

  it("rejects unknown id without calling deleteChat", async () => {
    const deleteChat = vi.fn();
    const listThreads = vi.fn().mockReturnValue(siblingThreads);
    const registry = makeRegistry({ deleteChat, listThreads });
    await expect(
      registry.execute(
        "canopy_delete_chat",
        { chatId: "missing" },
        { invokingScope },
      ),
    ).rejects.toThrow(/Unknown or out-of-scope/);
    expect(deleteChat).not.toHaveBeenCalled();
    expect(listThreads).toHaveBeenCalledWith(invokingScope);
  });

  it("treats other-parent id as unknown (no mutate)", async () => {
    const deleteChat = vi.fn();
    const listThreads = vi.fn().mockReturnValue(siblingThreads);
    const registry = makeRegistry({ deleteChat, listThreads });
    await expect(
      registry.execute(
        "canopy_delete_chat",
        { chatId: "other-parent-tab" },
        { invokingScope },
      ),
    ).rejects.toThrow(/Unknown or out-of-scope/);
    expect(deleteChat).not.toHaveBeenCalled();
  });

  it("deletes sibling and returns deleted + active ids", async () => {
    const deleteChat = vi.fn().mockReturnValue({
      deletedId: "sibling",
      activeId: "invoking",
      title: "Chat 2",
      message: 'Deleted “Chat 2” (sibling). Active chat is now invoking.',
    });
    const listThreads = vi.fn().mockReturnValue(siblingThreads);
    const registry = makeRegistry({ deleteChat, listThreads });

    const message = await registry.execute(
      "canopy_delete_chat",
      { chatId: "sibling" },
      { invokingScope },
    );

    expect(deleteChat).toHaveBeenCalledWith(invokingScope, "sibling");
    expect(message).toContain("sibling");
    expect(message).toContain("invoking");
    expect(message).toMatch(/Chat 2/);
  });

  it("trims chatId before delete", async () => {
    const deleteChat = vi.fn().mockReturnValue({
      deletedId: "sibling",
      activeId: "invoking",
      title: "Chat 2",
      message: "ok",
    });
    const registry = makeRegistry({
      deleteChat,
      listThreads: vi.fn().mockReturnValue(siblingThreads),
    });
    await registry.execute(
      "canopy_delete_chat",
      { chatId: "  sibling  " },
      { invokingScope },
    );
    expect(deleteChat).toHaveBeenCalledWith(invokingScope, "sibling");
  });
});
