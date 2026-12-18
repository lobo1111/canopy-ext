import { describe, expect, it, vi } from "vitest";
import { BlockedChatInvestigator } from "../../src/services/blockedChatInvestigator";
import type { CanopyGraphRecord } from "../../src/services/canopyClient";

function graph(partial: Partial<CanopyGraphRecord> & Pick<CanopyGraphRecord, "id">): CanopyGraphRecord {
  return {
    name: partial.name ?? partial.id,
    status: partial.status ?? "running",
    blocked: partial.blocked ?? false,
    blocker: partial.blocker ?? null,
    current_node: partial.current_node ?? null,
    current_spec: partial.current_spec ?? null,
    workdir: partial.workdir ?? "/proj",
    archived: partial.archived ?? false,
    queue: partial.queue ?? null,
    ...partial,
  };
}

function setup(opts?: {
  enabled?: boolean;
  graphs?: CanopyGraphRecord[];
  createChat?: () => { kind: "context"; contextId: string; label: string; chatId: string };
  sendUserMessage?: () => Promise<void>;
}) {
  const listeners = new Set<() => void>();
  const listGraphs = vi.fn(async () => opts?.graphs ?? []);
  const createChat = vi.fn(
    opts?.createChat ??
      (() => ({
        kind: "context" as const,
        contextId: "hash",
        label: "Proj",
        chatId: "chat-1",
      })),
  );
  const sendUserMessage = vi.fn(
    opts?.sendUserMessage ?? (async () => undefined),
  );
  const setScope = vi.fn();
  const show = vi.fn(async () => undefined);
  const notify = { info: vi.fn(), warn: vi.fn() };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };

  const investigator = new BlockedChatInvestigator({
    projects: {
      getConnection: () => "connected" as const,
      trackedProjects: () => [
        { workdir_hash: "hash", path: "/proj", name: "Proj" },
      ],
      onChanged: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    client: { listGraphs },
    chatService: { createChat, sendUserMessage },
    contextChat: { setScope, show },
    logger,
    isEnabled: () => opts?.enabled ?? true,
    notify,
  });

  return {
    investigator,
    listGraphs,
    createChat,
    sendUserMessage,
    setScope,
    show,
    notify,
    logger,
    emitChanged: () => {
      for (const listener of listeners) listener();
    },
  };
}

describe("BlockedChatInvestigator", () => {
  it("opens Project Chat + info toast on rising edge", async () => {
    const ctx = setup({
      graphs: [graph({ id: "g1", name: "Feature", blocked: true, blocker: "x" })],
    });
    await ctx.investigator.pollOnce();
    expect(ctx.setScope).toHaveBeenCalledWith({
      kind: "context",
      contextId: "hash",
      label: "Proj",
    });
    expect(ctx.createChat).toHaveBeenCalledWith(
      { kind: "context", contextId: "hash", label: "Proj" },
      { title: "Blocked: Feature" },
    );
    expect(ctx.sendUserMessage).toHaveBeenCalledTimes(1);
    const sendArgs = ctx.sendUserMessage.mock.calls[0] as unknown as [unknown, string];
    expect(sendArgs[1]).toContain("Graph `Feature` (`g1`) is blocked.");
    expect(sendArgs[1]).toContain("Blocker: x");
    expect(ctx.show).toHaveBeenCalled();
    expect(ctx.notify.info).toHaveBeenCalledWith(
      "Blocked: Feature — investigating in Project Chat",
    );

    await ctx.investigator.pollOnce();
    expect(ctx.createChat).toHaveBeenCalledTimes(1);
    expect(ctx.notify.info).toHaveBeenCalledTimes(1);
    ctx.investigator.dispose();
  });

  it("suppresses chat and toast when setting is false; enabling later does not backfill", async () => {
    const enabled = { value: false };
    const listeners = new Set<() => void>();
    const listGraphs = vi.fn(async () => [
      graph({ id: "g1", name: "Feature", blocked: true, blocker: "x" }),
    ]);
    const createChat = vi.fn(() => ({
      kind: "context" as const,
      contextId: "hash",
      label: "Proj",
      chatId: "chat-1",
    }));
    const sendUserMessage = vi.fn(async () => undefined);
    const notify = { info: vi.fn(), warn: vi.fn() };
    const investigator = new BlockedChatInvestigator({
      projects: {
        getConnection: () => "connected" as const,
        trackedProjects: () => [
          { workdir_hash: "hash", path: "/proj", name: "Proj" },
        ],
        onChanged: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      client: { listGraphs },
      chatService: { createChat, sendUserMessage },
      contextChat: { setScope: vi.fn(), show: vi.fn(async () => undefined) },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      isEnabled: () => enabled.value,
      notify,
    });

    await investigator.pollOnce();
    expect(createChat).not.toHaveBeenCalled();
    expect(notify.info).not.toHaveBeenCalled();

    enabled.value = true;
    await investigator.pollOnce();
    expect(createChat).not.toHaveBeenCalled();
    expect(notify.info).not.toHaveBeenCalled();
    investigator.dispose();
  });

  it("warns once when open/seed fails", async () => {
    const ctx = setup({
      graphs: [graph({ id: "g1", name: "Feature", blocked: true, blocker: "x" })],
      createChat: () => {
        throw new Error("boom");
      },
    });
    await ctx.investigator.pollOnce();
    expect(ctx.notify.warn).toHaveBeenCalledTimes(1);
    expect(ctx.notify.warn.mock.calls[0][0]).toContain("failed to open Project Chat");
    expect(ctx.logger.warn).toHaveBeenCalled();
    expect(ctx.notify.info).not.toHaveBeenCalled();

    await ctx.investigator.pollOnce();
    expect(ctx.notify.warn).toHaveBeenCalledTimes(1);
    ctx.investigator.dispose();
  });

  it("ignores graphs whose workdir does not match the project", async () => {
    const ctx = setup({
      graphs: [
        graph({
          id: "g1",
          name: "Other",
          blocked: true,
          blocker: "x",
          workdir: "/other",
        }),
      ],
    });
    await ctx.investigator.pollOnce();
    expect(ctx.createChat).not.toHaveBeenCalled();
    ctx.investigator.dispose();
  });
});
