import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { ChatScope, ExtToWebviewMessage, WebviewToExtMessage } from "@shared/protocol";
import { ChatService, DemoLlmProvider } from "../../src/services/chatService";
import { ChatWebviewViewProvider } from "../../src/views/webview/chatWebviewViewProvider";

const showWarningMessage = vi.fn();
const showInformationMessage = vi.fn();
const showErrorMessage = vi.fn();

vi.mock("vscode", () => ({
  Uri: { joinPath: vi.fn() },
  window: {
    showWarningMessage: (...args: unknown[]) => showWarningMessage(...args),
    showInformationMessage: (...args: unknown[]) => showInformationMessage(...args),
    showErrorMessage: (...args: unknown[]) => showErrorMessage(...args),
  },
  showWarningMessage: (...args: unknown[]) => showWarningMessage(...args),
  showInformationMessage: (...args: unknown[]) => showInformationMessage(...args),
  showErrorMessage: (...args: unknown[]) => showErrorMessage(...args),
}));
vi.mock("../../src/views/webview/webviewHtml", () => ({ buildWebviewHtml: () => "" }));

function openView(service: ChatService, scope: ChatScope | undefined) {
  const events: ExtToWebviewMessage[] = [];
  let receive!: (message: WebviewToExtMessage) => Promise<void>;
  const provider = new ChatWebviewViewProvider(
    {} as vscode.Uri, "test", service, {} as ConstructorParameters<typeof ChatService>[2], scope,
  );
  provider.resolveWebviewView({
    webview: {
      onDidReceiveMessage(handler: typeof receive) {
        receive = handler;
        return { dispose: vi.fn() };
      },
      postMessage(message: ExtToWebviewMessage) { events.push(message); },
    },
    onDidDispose: vi.fn(),
  } as unknown as vscode.WebviewView, {} as vscode.WebviewViewResolveContext, {} as vscode.CancellationToken);
  return { provider, events, receive };
}

describe("chat view synchronization", () => {
  it.each([true, false])("stops only the sibling with target selected = %s", async targetSelected => {
    const signals = new Map<string, AbortSignal>();
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      { complete: async ({ scope, signal, onChunk }) => {
        signals.set(scope!.chatId!, signal!);
        onChunk?.("partial");
        await Promise.race([gate, new Promise<void>((_, reject) => {
          signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
        })]);
        return { content: "done", providerId: "demo" };
      } },
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const caller = service.ensureScope({ kind: "general" });
    const target = service.createChat(caller);
    const selected = targetSelected ? target : caller;
    service.selectChat(caller, selected.chatId!);
    const view = openView(service, selected);
    const other = openView(service, { kind: "item", itemId: "x", label: "X" });
    const running = service.sendUserMessage(caller, "keep");
    const stopping = service.sendUserMessage(target, "cancel");
    await vi.waitFor(() => expect(signals.size).toBe(2));
    expect(service.listThreads(caller).map(t => t.busy)).toEqual([true, true]);
    view.events.length = other.events.length = 0;
    expect(service.stopChatForTool(caller, target.chatId!)).toBe("stopped");
    expect(signals.get(target.chatId!)?.aborted).toBe(true);
    expect(signals.get(caller.chatId!)?.aborted).toBe(false);
    await stopping;
    expect(service.isBusy(caller)).toBe(true);
    expect(service.isBusy(target)).toBe(false);
    expect(service.getActiveChatId(caller)).toBe(selected.chatId);
    expect(view.provider.getScope()).toEqual(selected);
    expect(service.getHistory(caller).map(m => m.content)).toEqual(["keep", "partial"]);
    expect(service.getHistory(target).map(m => m.content)).toEqual(["cancel", "partial\n\n(Stopped)"]);
    expect(view.events.filter(e => e.type === "chatBusy" || e.type === "chatList" || e.type === "chatHistory")).toMatchObject([
      { type: "chatBusy", scope: target, chatId: target.chatId, busy: false },
      { type: "chatList", activeChatId: selected.chatId, threads: [
        { id: caller.chatId, busy: true }, { id: target.chatId, busy: false },
      ] },
    ]);
    view.events.length = 0;
    expect(service.stopChatForTool(caller, target.chatId!)).toBe("already idle");
    expect(view.events).toEqual([]);
    expect(other.events).toEqual([]);
    finish();
    await running;
    expect(service.getHistory(caller).map(m => m.content)).toEqual(["keep", "done"]);
  });

  it("upserts progress in the active context and cleans the final message", async () => {
    const service = new ChatService(
      { listTools: () => [], execute: vi.fn(), getTool: () => undefined } as unknown as ConstructorParameters<typeof ChatService>[0],
      { complete: async ({ onChunk, onReplace }) => {
        onChunk?.("Looking");
        onReplace?.("Found");
        onChunk?.("!");
        return { content: 'Done <<<TOOL {"name":"canopy_refresh"} TOOL>>>', providerId: "cursor" };
      } },
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const scope = service.ensureScope({ kind: "item", itemId: "a", label: "A" });
    const view = openView(service, scope);
    const other = openView(service, service.ensureScope({ kind: "general" }));
    await service.sendUserMessage(scope, "hi");
    const assistant = service.getHistory(scope)[1];
    expect(assistant.content).toBe("Done");
    const updates = view.events.filter(e =>
      (e.type === "chatMessage" && e.message.id === assistant.id) ||
      (e.type === "chatChunk" && e.messageId === assistant.id));
    expect(updates).toMatchObject([
      { type: "chatMessage", message: { content: "" } },
      { type: "chatChunk", chunk: "Looking" },
      { type: "chatMessage", message: { content: "Found" } },
      { type: "chatChunk", chunk: "!" },
      { type: "chatMessage", message: { content: "Done" } },
    ]);
    expect(other.events.filter(e => e.type === "chatMessage" || e.type === "chatChunk")).toEqual([]);
  });

  it.each<ChatScope>([
    { kind: "general" },
    { kind: "context", contextId: "x", label: "X" },
    { kind: "item", itemId: "x", label: "X" },
  ])("publishes an empty created tab and isolates late replies for %j", async parent => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      { complete: async () => {
        await gate;
        return { content: "done", providerId: "demo" };
      } },
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const a = service.ensureScope(parent);
    const pending = service.sendUserMessage(a, "create");
    await vi.waitFor(() => expect(service.isBusy(a)).toBe(true));
    const matching = [openView(service, a), openView(service, a)];
    const other = openView(service, { kind: "context", contextId: "other", label: "Other" });
    for (const view of [...matching, other]) {
      await view.receive({ type: "ready" });
      view.events.length = 0;
    }
    const { chatId } = service.createChatForTool(a);
    const b = { ...a, chatId };
    for (const view of matching) {
      expect(view.provider.getScope()).toEqual(b);
      expect(view.events).toMatchObject([
        { type: "chatList", scope: b, activeChatId: chatId, threads: [{ busy: true }, { busy: false }] },
        { type: "chatHistory", scope: b, messages: [] },
        { type: "chatBusy", scope: b, chatId, busy: false },
        { type: "chatStorage" },
      ]);
      view.events.length = 0;
    }
    finish();
    await pending;
    for (const view of matching) {
      expect(view.events).toMatchObject([
        { type: "chatBusy", scope: a, chatId: a.chatId, busy: false },
        { type: "chatList", scope: b, activeChatId: chatId, threads: [{ busy: false }, { busy: false }] },
      ]);
    }
    service.selectChat(b, a.chatId!);
    for (const view of matching) {
      expect(view.events).toContainEqual(expect.objectContaining({
        type: "chatHistory", scope: a, messages: service.getHistory(a),
      }));
    }
    expect(other.events).toEqual([]);
  });

  it("publishes the selected busy tab and its transcript only to matching views", async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      { complete: async () => {
        await gate;
        return { content: "done", providerId: "demo" };
      } },
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const a = service.ensureScope({ kind: "context", contextId: "x", label: "X" });
    const b = service.createChat(a);
    const pending = service.sendUserMessage(b, "second");
    await vi.waitFor(() => expect(service.getHistory(b).length).toBeGreaterThan(0));
    service.selectChat(b, a.chatId!);
    const matching = [openView(service, a), openView(service, a)];
    const others = [
      openView(service, { kind: "general" }),
      openView(service, { kind: "item", itemId: "x", label: "X" }),
      openView(service, { kind: "context", contextId: "y", label: "Y" }),
    ];
    for (const view of [...matching, ...others]) {
      await view.receive({ type: "ready" });
      view.events.length = 0;
    }
    expect(() => service.selectChatForTool(a, "unknown")).toThrow();
    service.selectChatForTool(a, b.chatId!);
    service.selectChatForTool(a, b.chatId!);
    for (const view of matching) {
      expect(view.provider.getScope()).toEqual(b);
      expect(view.events).toMatchObject([
        { type: "chatList", scope: b, activeChatId: b.chatId },
        { type: "chatHistory", scope: b, messages: service.getHistory(b) },
        { type: "chatBusy", scope: b, chatId: b.chatId, busy: true },
        { type: "chatStorage" },
      ]);
    }
    for (const view of others) expect(view.events).toEqual([]);
    finish();
    await pending;
  });

  it("publishes coherent selections to matching views and ignores stale sends", async () => {
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(), {} as ConstructorParameters<typeof ChatService>[2],
    );
    const first = service.ensureScope({ kind: "general" });
    await service.sendUserMessage(first, "hello");
    const a = openView(service, first);
    const b = openView(service, first);
    const other = openView(service, { kind: "item", itemId: "a", label: "A" });
    for (const view of [a, b, other]) {
      await view.receive({ type: "ready" });
      expect(view.events.map(e => e.type)).toContain("chatHistory");
      view.events.length = 0;
    }
    await a.receive({ type: "createChat", scope: first });
    const second = service.ensureScope(first);
    await b.receive({ type: "sendChat", scope: first, text: "obsolete" });
    expect(service.getHistory(second)).toEqual([]);
    expect(service.getHistory(first)).toHaveLength(2);
    await b.receive({ type: "selectChat", scope: second, chatId: first.chatId! });
    for (const view of [a, b]) {
      expect(view.provider.getScope()).toEqual(first);
      expect(view.events.filter(e => e.type === "chatHistory")).toEqual([
        { type: "chatHistory", scope: second, messages: [] },
        { type: "chatHistory", scope: first, messages: service.getHistory(first) },
      ]);
      expect(view.events.map(e => e.type)).toEqual([
        "chatList", "chatHistory", "chatBusy", "chatStorage",
        "chatList", "chatHistory", "chatBusy", "chatStorage",
      ]);
    }
    expect(other.events).toEqual([]);
  });

  it("emits sendChatResult on accept and on busy reject", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      {
        complete: async () => {
          await gate;
          return { content: "ok", providerId: "demo" };
        },
      },
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const scope = service.ensureScope({ kind: "general" });
    const view = openView(service, scope);
    await view.receive({ type: "ready" });
    view.events.length = 0;

    const first = view.receive({ type: "sendChat", scope, text: "hi" });
    await vi.waitFor(() =>
      expect(view.events.some((e) => e.type === "sendChatResult" && e.ok)).toBe(
        true,
      ),
    );

    view.events.length = 0;
    showErrorMessage.mockClear();
    await view.receive({ type: "sendChat", scope, text: "again" });
    const fail = view.events.find((e) => e.type === "sendChatResult");
    expect(fail).toEqual(
      expect.objectContaining({ type: "sendChatResult", ok: false }),
    );
    expect(showErrorMessage).toHaveBeenCalledWith(
      "Assistant is already working in this chat",
    );

    release();
    await first;
  });

  it("routes notifyUser levels to matching workbench toasts", async () => {
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(),
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const scope = service.ensureScope({ kind: "general" });
    const view = openView(service, scope);
    showErrorMessage.mockClear();
    showWarningMessage.mockClear();
    showInformationMessage.mockClear();
    await view.receive({ type: "notifyUser", level: "error", message: "paste failed" });
    await view.receive({ type: "notifyUser", level: "warn", message: "soft" });
    await view.receive({ type: "notifyUser", level: "info", message: "note" });
    expect(showErrorMessage).toHaveBeenCalledWith("paste failed");
    expect(showWarningMessage).toHaveBeenCalledWith("soft");
    expect(showInformationMessage).toHaveBeenCalledWith("note");
  });
});

describe("closeOtherChats host confirm", () => {
  beforeEach(() => {
    showWarningMessage.mockReset();
    showInformationMessage.mockReset();
  });

  it("shows one WarningMessage with count and deletes on Delete", async () => {
    showWarningMessage.mockResolvedValueOnce("Delete");
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(),
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const first = service.ensureScope({ kind: "general" });
    service.createChat(first);
    service.createChat(first);
    service.createChat(first);
    service.selectChat(first, first.chatId!);
    expect(service.listThreads(first)).toHaveLength(4);

    const view = openView(service, first);
    await view.receive({ type: "closeOtherChats", scope: first });

    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    const [title, options, action] = showWarningMessage.mock.calls[0];
    expect(title).toContain("3 other chat tab");
    expect(title).toContain("General");
    expect(options).toMatchObject({ modal: true });
    expect(String(options.detail)).toMatch(/will remain/);
    expect(action).toBe("Delete");
    expect(service.listThreads(first)).toHaveLength(1);
    expect(service.getActiveChatId(first)).toBe(first.chatId);
  });

  it("cancels without deletes", async () => {
    showWarningMessage.mockResolvedValueOnce(undefined);
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(),
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const first = service.ensureScope({ kind: "general" });
    service.createChat(first);
    service.createChat(first);
    const view = openView(service, first);
    await view.receive({ type: "closeOtherChats", scope: first });
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(service.listThreads(first)).toHaveLength(3);
  });

  it("no-ops with information message when only one tab", async () => {
    showInformationMessage.mockResolvedValueOnce(undefined);
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(),
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const first = service.ensureScope({ kind: "general" });
    const view = openView(service, first);
    await view.receive({ type: "closeOtherChats", scope: first });
    expect(showWarningMessage).not.toHaveBeenCalled();
    expect(showInformationMessage).toHaveBeenCalledWith(
      "No other chats to close — only one tab is open.",
    );
    expect(service.listThreads(first)).toHaveLength(1);
  });
});

describe("deleteChat host confirm", () => {
  beforeEach(() => {
    showWarningMessage.mockReset();
  });

  it("cancels without deleting and leaves threads intact", async () => {
    showWarningMessage.mockResolvedValueOnce(undefined);
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(),
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const first = service.ensureScope({ kind: "general" });
    const sibling = service.createChat(first);
    await service.sendUserMessage(sibling, "keep");
    const before = service.listThreads(first).map((t) => t.id);
    const history = service.getHistory(sibling);

    const view = openView(service, first);
    await view.receive({
      type: "deleteChat",
      scope: first,
      chatId: sibling.chatId!,
    });

    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    const [title, options] = showWarningMessage.mock.calls[0];
    expect(String(title)).toMatch(/Permanently delete/);
    expect(options).toMatchObject({ modal: true });
    expect(String(options.detail)).toMatch(/All messages will be lost/);
    expect(service.listThreads(first).map((t) => t.id)).toEqual(before);
    expect(service.getHistory(sibling)).toEqual(history);
  });

  it("confirm deletes target and publishes chatList", async () => {
    showWarningMessage.mockResolvedValueOnce("Delete");
    const service = new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(),
      {} as ConstructorParameters<typeof ChatService>[2],
    );
    const first = service.ensureScope({ kind: "general" });
    const sibling = service.createChat(first);
    const deletedId = sibling.chatId!;
    service.selectChat(first, first.chatId!);

    const view = openView(service, first);
    await view.receive({ type: "ready" });
    view.events.length = 0;

    await view.receive({
      type: "deleteChat",
      scope: first,
      chatId: deletedId,
    });

    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(service.listThreads(first).map((t) => t.id)).toEqual([first.chatId]);
    expect(service.listThreads(first).some((t) => t.id === deletedId)).toBe(
      false,
    );
    const lists = view.events.filter((e) => e.type === "chatList");
    expect(lists.length).toBeGreaterThan(0);
    const lastList = lists.at(-1)!;
    expect(lastList).toMatchObject({ type: "chatList" });
    if (lastList.type === "chatList") {
      expect(lastList.threads.map((t) => t.id)).toEqual([first.chatId]);
    }
  });
});


describe("Activity Bar chat isolation", () => {
  const a: ChatScope = { kind: "context", contextId: "a", label: "A" };
  const b: ChatScope = { kind: "context", contextId: "b", label: "B" };
  function chats() {
    return new ChatService(
      { listTools: () => [] } as unknown as ConstructorParameters<typeof ChatService>[0],
      new DemoLlmProvider(), {} as ConstructorParameters<typeof ChatService>[2],
    );
  }

  it("unbound Project Chat sends only a null reset and ignores actions and events", async () => {
    const service = chats();
    const general = service.ensureScope({ kind: "general" });
    const ensure = vi.spyOn(service, "ensureScope");
    const storage = vi.spyOn(service, "storageStatus");
    const project = openView(service, undefined);
    await project.receive({ type: "ready" });
    await project.receive({ type: "createChat", scope: general });
    expect(ensure).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    service.createChat(general);
    expect(project.events).toEqual([{ type: "scopeChanged", scope: null }]);
  });

  it("General Chat publishes and creates only general threads while Project Chat restores A after B and closure", async () => {
    const service = chats();
    const first = service.ensureScope(a);
    const general = service.ensureScope({ kind: "general" });
    const view = openView(service, general);
    const project = openView(service, undefined);
    await view.receive({ type: "ready" });
    project.provider.setScope(a);
    await project.receive({ type: "createChat", scope: first });
    const second = project.provider.getScope()!;
    expect(second.chatId).not.toBe(first.chatId);
    await view.receive({ type: "createChat", scope: second });
    await project.receive({ type: "createChat", scope: general });
    await view.receive({ type: "createChat", scope: general });
    await project.receive({ type: "selectChat", scope: second, chatId: first.chatId! });
    project.provider.setScope(b);
    expect(service.listThreads(b)).toHaveLength(1);
    project.provider.setScope(undefined);
    expect(project.events.at(-1)).toEqual({ type: "scopeChanged", scope: null });
    project.provider.setScope(a);
    expect(project.provider.getScope()).toEqual(first);
    expect(service.listThreads(a)).toHaveLength(2);
    expect(service.listThreads(general)).toHaveLength(2);
    const ids = service.listThreads(general).map(t => t.id);
    expect(view.events.flatMap(e => e.type === "chatList" ? [e.threads.map(t => t.id)] : []))
      .toEqual([[general.chatId], ids]);
    showWarningMessage.mockResolvedValueOnce("Delete");
    await project.receive({ type: "deleteChat", scope: first, chatId: second.chatId! });
    expect(service.listThreads(a).map(t => t.id)).toEqual([first.chatId]);
  });

  it("keeps a late send failure from appearing in the next project", async () => {
    const service = chats();
    const scope = service.ensureScope(a);
    const view = openView(service, scope);
    const send = vi.spyOn(service, "sendUserMessage").mockRejectedValueOnce(new Error("A failed"));
    const pending = view.receive({ type: "sendChat", scope, text: "hello" });
    expect(send).toHaveBeenCalledOnce();
    view.provider.setScope(b);
    view.events.length = 0;
    await pending;
    service.createChat(a);
    expect(view.events).toEqual([]);
  });

  it("discards a pending delete confirmation after rebinding", async () => {
    const service = chats();
    const first = service.ensureScope(a);
    const active = service.createChat(a);
    const view = openView(service, active);
    showWarningMessage.mockResolvedValueOnce("Delete");
    const pending = view.receive({ type: "deleteChat", scope: active, chatId: first.chatId! });
    view.provider.setScope(b);
    await pending;
    expect(service.listThreads(a)).toHaveLength(2);
    expect(view.provider.getScope()).toMatchObject(b);
  });
});
