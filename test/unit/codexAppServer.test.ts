import { EventEmitter } from "events";
import { spawn } from "child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { version } from "../../package.json";
import {
  applyCodexApprovalStatus,
  CodexCliProvider,
  createCodexAppServerSession,
  type CodexAppServerSession,
} from "../../src/services/ai/codexCliProvider";
import type {
  CodexApprovalDecision,
  CodexApprovalPrompt,
} from "../../src/services/ai/types";
import type { Logger } from "../../src/output/logger";

vi.mock("child_process", async () => {
  const actual = await vi.importActual<typeof import("child_process")>("child_process");
  return {
    ...actual,
    spawn: vi.fn(() => {
      throw new Error("spawn should be stubbed");
    }),
  };
});

interface Card {
  status: string;
  error?: string;
}

interface Started {
  session: CodexAppServerSession;
  lines: string[];
  chunks: string[];
  done: Promise<string>;
  settled: Promise<void>;
  card: Card;
  decide: (decision: CodexApprovalDecision) => void;
  prompts: CodexApprovalPrompt[];
}

function start(options: {
  model?: string;
  prompt?: string;
  imagePaths?: string[];
  withCard?: boolean;
} = {}): Started {
  const lines: string[] = [];
  const chunks: string[] = [];
  const prompts: CodexApprovalPrompt[] = [];
  const card: Card = { status: "idle" };
  let decide: (decision: CodexApprovalDecision) => void = () => undefined;
  const session = createCodexAppServerSession({
    cwd: "/tmp/ws",
    model: options.model ?? "",
    prompt: options.prompt ?? "Hello",
    imagePaths: options.imagePaths ?? [],
    clientVersion: version,
    writeLine: (line) => lines.push(line),
    onChunk: (delta) => chunks.push(delta),
    onCodexApproval: options.withCard === false
      ? undefined
      : (prompt) => {
          prompts.push(prompt);
          card.status = "awaiting_approval";
          return new Promise<CodexApprovalDecision>((resolve) => {
            decide = (decision) => {
              applyCodexApprovalStatus(card, prompt.replyKind, decision);
              resolve(decision);
            };
          });
        },
  });
  const done = session.run();
  const settled = done.then(
    () => undefined,
    () => undefined,
  );
  return { session, lines, chunks, done, settled, card, decide: (decision) => decide(decision), prompts };
}

function messages(lines: string[]): Array<Record<string, unknown>> {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function finish(ctx: Started): Promise<void> {
  if (!ctx.session.hasSettled()) {
    ctx.session.abort(new Error("test cleanup"));
  }
  await ctx.settled;
}

async function handshake(ctx: Started, threadId = "th-1"): Promise<void> {
  await vi.waitFor(() => expect(ctx.lines.length).toBeGreaterThan(0));
  const init = JSON.parse(ctx.lines[0]) as { id: string };
  ctx.session.handleLine(JSON.stringify({ jsonrpc: "2.0", id: init.id, result: {} }));
  await vi.waitFor(() => {
    expect(messages(ctx.lines).some((message) => message.method === "thread/start")).toBe(true);
  });
  const thread = messages(ctx.lines).find((message) => message.method === "thread/start");
  ctx.session.handleLine(JSON.stringify({
    jsonrpc: "2.0",
    id: thread?.id,
    result: { thread: { id: threadId } },
  }));
  await vi.waitFor(() => {
    expect(messages(ctx.lines).some((message) => message.method === "turn/start")).toBe(true);
  });
}

describe("codexAppServer", () => {
  const open: Started[] = [];

  afterEach(async () => {
    const pending = open.splice(0);
    await Promise.all(pending.map((ctx) => finish(ctx)));
  });

  function boot(options?: Parameters<typeof start>[0]): Started {
    const ctx = start(options);
    open.push(ctx);
    return ctx;
  }

  it("performs the handshake, omits an empty model, and keeps localImage order", async () => {
    const ctx = boot({
      model: "  ",
      prompt: "Hello",
      imagePaths: ["/tmp/a.png", "/tmp/b.jpg"],
      withCard: false,
    });
    await handshake(ctx, "th-1");
    const sent = messages(ctx.lines);
    expect(sent.map((message) => message.method)).toEqual([
      "initialize",
      "initialized",
      "thread/start",
      "turn/start",
    ]);
    expect(sent[0]?.id).toBe("c1");
    expect(sent[0]?.params).toEqual({
      clientInfo: { name: "canopy-ext", version },
      capabilities: { experimentalApi: true, requiredHumanApproval: true },
    });
    expect(sent[1]).toEqual({ jsonrpc: "2.0", method: "initialized" });
    expect(sent[1]?.id).toBeUndefined();
    expect(sent[2]).toMatchObject({
      id: "c2",
      method: "thread/start",
      params: {
        cwd: "/tmp/ws",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
      },
    });
    const turn = sent[3];
    expect(turn).toMatchObject({
      id: "c3",
      method: "turn/start",
      params: {
        threadId: "th-1",
        cwd: "/tmp/ws",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: {
          type: "workspaceWrite",
          networkAccess: false,
          writableRoots: [],
        },
      },
    });
    const params = turn?.params as { model?: string; input: unknown[] };
    expect(params.model).toBeUndefined();
    expect(params.input).toEqual([
      { type: "text", text: "Hello", text_elements: [] },
      { type: "localImage", path: "/tmp/a.png" },
      { type: "localImage", path: "/tmp/b.jpg" },
    ]);
  });

  it("sends the configured model on turn/start", async () => {
    const ctx = boot({ model: "o3", withCard: false });
    await handshake(ctx);
    const turn = messages(ctx.lines).find((message) => message.method === "turn/start");
    expect((turn?.params as { model?: string }).model).toBe("o3");
  });

  it("skips thread/start when initialize fails", async () => {
    const ctx = boot({ withCard: false });
    await vi.waitFor(() => expect(ctx.lines.length).toBe(1));
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: "c1",
      error: { code: 1, message: "nope" },
    }));
    await expect(ctx.done).rejects.toThrow("nope");
    expect(messages(ctx.lines).map((message) => message.method)).toEqual(["initialize"]);
  });

  it("skips turn/start when thread/start fails", async () => {
    const ctx = boot({ withCard: false });
    await vi.waitFor(() => expect(ctx.lines.length).toBe(1));
    ctx.session.handleLine(JSON.stringify({ jsonrpc: "2.0", id: "c1", result: {} }));
    await vi.waitFor(() => {
      expect(messages(ctx.lines).some((message) => message.method === "thread/start")).toBe(true);
    });
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: "c2",
      error: { code: 1, message: "thread failed" },
    }));
    await expect(ctx.done).rejects.toThrow("thread failed");
    expect(messages(ctx.lines).some((message) => message.method === "turn/start")).toBe(false);
  });

  it("surfaces a command approval before the response and accepts", async () => {
    const ctx = boot();
    await handshake(ctx);
    const before = ctx.lines.length;
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: "srv-1",
      method: "item/commandExecution/requestApproval",
      params: {
        command: "rm -rf build",
        itemId: "item-1",
        threadId: "th-1",
        turnId: "tu-1",
      },
    }));
    await vi.waitFor(() => expect(ctx.card.status).toBe("awaiting_approval"));
    expect(ctx.lines).toHaveLength(before);
    expect(ctx.prompts[0]).toEqual({
      method: "item/commandExecution/requestApproval",
      threadId: "th-1",
      turnId: "tu-1",
      itemId: "item-1",
      title: "rm -rf build",
      replyKind: "decision",
    });
    ctx.decide("accept");
    await vi.waitFor(() => expect(ctx.lines.length).toBe(before + 1));
    expect(JSON.parse(ctx.lines.at(-1) ?? "")).toEqual({
      jsonrpc: "2.0",
      id: "srv-1",
      result: { decision: "accept" },
    });
    expect(ctx.card.status).toBe("completed");
    expect(ctx.card.error).toBeUndefined();
  });

  it("declines a command approval", async () => {
    const ctx = boot();
    await handshake(ctx);
    const before = ctx.lines.length;
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: 8,
      method: "item/commandExecution/requestApproval",
      params: { command: "rm -rf build", itemId: "item-1", threadId: "th-1", turnId: "tu-1" },
    }));
    await vi.waitFor(() => expect(ctx.card.status).toBe("awaiting_approval"));
    ctx.decide("decline");
    await vi.waitFor(() => expect(ctx.lines.length).toBe(before + 1));
    expect(JSON.parse(ctx.lines.at(-1) ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 8,
      result: { decision: "decline" },
    });
    expect(ctx.card.status).toBe("denied");
    expect(ctx.card.error).toBeUndefined();
  });

  it("cancels an in-flight command approval on abort and writes one reply", async () => {
    const ctx = boot();
    await handshake(ctx);
    const before = ctx.lines.length;
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: "srv-abort",
      method: "item/fileChange/requestApproval",
      params: { itemId: "item-1", threadId: "th-1", turnId: "tu-1" },
    }));
    await vi.waitFor(() => expect(ctx.card.status).toBe("awaiting_approval"));
    expect(ctx.prompts[0]?.title).toBe("File change");
    expect(ctx.lines).toHaveLength(before);
    const error = new Error("Aborted");
    error.name = "AbortError";
    ctx.session.abort(error);
    await vi.waitFor(() => expect(ctx.lines.length).toBe(before + 1));
    expect(JSON.parse(ctx.lines.at(-1) ?? "")).toEqual({
      jsonrpc: "2.0",
      id: "srv-abort",
      result: { decision: "cancel" },
    });
    ctx.decide("accept");
    await Promise.resolve();
    expect(ctx.lines).toHaveLength(before + 1);
    await expect(ctx.done).rejects.toThrow("Aborted");
  });

  it("uses a file-change reason as the title", async () => {
    const ctx = boot();
    await handshake(ctx);
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: "file-1",
      method: "item/fileChange/requestApproval",
      params: { reason: "edit readme", itemId: "item-2", threadId: "th-1", turnId: "tu-1" },
    }));
    await vi.waitFor(() => expect(ctx.prompts[0]?.title).toBe("edit readme"));
    ctx.decide("decline");
  });

  it("denies a permissions request with -32000 even when approved", async () => {
    const ctx = boot();
    await handshake(ctx);
    const before = ctx.lines.length;
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "item/permissions/requestApproval",
      params: { reason: "network", itemId: "item-1", threadId: "th-1", turnId: "tu-1" },
    }));
    await vi.waitFor(() => expect(ctx.card.status).toBe("awaiting_approval"));
    expect(ctx.lines).toHaveLength(before);
    ctx.decide("accept");
    await vi.waitFor(() => expect(ctx.lines.length).toBe(before + 1));
    expect(JSON.parse(ctx.lines.at(-1) ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32000, message: "Denied by user" },
    });
    expect(ctx.card.status).toBe("denied");
    expect(ctx.card.error).toBe("Denied by user");
  });

  it("rejects elicitation and user-input requests without a second reply", async () => {
    const ctx = boot();
    await handshake(ctx);
    for (const method of ["mcpServer/elicitation/request", "item/tool/requestUserInput"]) {
      const before = ctx.lines.length;
      ctx.session.handleLine(JSON.stringify({
        jsonrpc: "2.0",
        id: method,
        method,
        params: { itemId: "item-1", threadId: "th-1", turnId: "tu-1" },
      }));
      await vi.waitFor(() => expect(ctx.card.status).toBe("awaiting_approval"));
      ctx.decide("decline");
      await vi.waitFor(() => expect(ctx.lines.length).toBe(before + 1));
      expect(JSON.parse(ctx.lines.at(-1) ?? "")).toEqual({
        jsonrpc: "2.0",
        id: method,
        error: { code: -32000, message: "Denied by user" },
      });
      expect(ctx.card.status).toBe("denied");
    }
  });

  it("rejects an unknown server request immediately", async () => {
    const ctx = boot();
    await handshake(ctx);
    const before = ctx.lines.length;
    ctx.session.handleLine(JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "item/other/request",
      params: {},
    }));
    await vi.waitFor(() => expect(ctx.lines.length).toBe(before + 1));
    expect(ctx.prompts).toHaveLength(0);
    expect(ctx.card.status).toBe("idle");
    expect(JSON.parse(ctx.lines.at(-1) ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 4,
      error: { code: -32000, message: "Denied by user" },
    });
  });

  it("appends agent message deltas and ends on turn/completed", async () => {
    const ctx = boot({ withCard: false });
    await handshake(ctx);
    ctx.session.handleLine(JSON.stringify({
      method: "item.completed",
      params: { item: { type: "agent_message", text: "hidden" } },
    }));
    ctx.session.handleLine(JSON.stringify({
      method: "item/agentMessage/delta",
      params: { delta: "Hi" },
    }));
    await vi.waitFor(() => expect(ctx.chunks).toEqual(["Hi"]));
    ctx.session.handleLine(JSON.stringify({ method: "turn/completed" }));
    await expect(ctx.done).resolves.toBe("Hi");
  });

  it("throws when the turn completes with no text", async () => {
    const ctx = boot({ withCard: false });
    await handshake(ctx);
    ctx.session.handleLine(JSON.stringify({
      method: "item/agentMessage/delta",
      params: { delta: "   " },
    }));
    ctx.session.handleLine(JSON.stringify({ method: "turn/completed" }));
    await expect(ctx.done).rejects.toThrow("Codex CLI returned empty output");
  });

  it("marks error-method cards denied for approve, deny, and cancel", () => {
    for (const decision of ["accept", "decline", "cancel"] as const) {
      const card: Card = { status: "awaiting_approval" };
      applyCodexApprovalStatus(card, "error", decision);
      expect(card).toEqual({ status: "denied", error: "Denied by user" });
    }
    const accepted: Card = { status: "awaiting_approval" };
    applyCodexApprovalStatus(accepted, "decision", "accept");
    expect(accepted).toEqual({ status: "completed" });
    const declined: Card = { status: "awaiting_approval" };
    applyCodexApprovalStatus(declined, "decision", "decline");
    expect(declined).toEqual({ status: "denied" });
  });
});

describe("CodexCliProvider app-server process", () => {
  afterEach(() => {
    vi.mocked(spawn).mockReset();
  });

  it("spawns one app-server process, streams deltas, and kills it", async () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    Object.assign(stdout, { setEncoding: () => stdout });
    Object.assign(stderr, { setEncoding: () => stderr });
    const stdin = { write: vi.fn((_chunk: string) => true), end: vi.fn() };
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      stdin,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      killed: false,
      kill: vi.fn((signal?: NodeJS.Signals) => {
        if (signal === "SIGTERM") {
          child.killed = true;
          child.exitCode = 0;
        }
        return true;
      }),
    });
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    const cli = {
      enabled: true,
      command: "codex",
      label: "test", headlessWords: [], yoloWords: [], modelFlag: "", cwdFlag: "",
      model: "o3",
      extraArgs: ["--ephemeral"],
    };
    const provider = new CodexCliProvider(
      () => ({
        enabled: true,
        provider: "codex",
        autoFallback: false,
        fallbackOrder: [],
        timeoutMs: 30_000,
        providers: new Map([["codex", cli]]),
      }),
      { debug: vi.fn() } as unknown as Logger,
    );
    const chunks: string[] = [];
    const pending = provider.complete({
      messages: [{ id: "u", role: "user", content: "hi", timestamp: 1 }],
      scope: { kind: "general" },
      tools: [],
      cwd: "/tmp/ws",
      timeoutMs: 30_000,
      attachmentFiles: [{
        id: "img",
        name: "a.png",
        mime: "image/png",
        absolutePath: "/tmp/a.png",
        kind: "image",
      }],
      onChunk: (chunk) => chunks.push(chunk),
    });

    const written = () =>
      stdin.write.mock.calls.map((call) => JSON.parse(String(call[0]).trim()) as {
        id?: string;
        method?: string;
        params?: { model?: string; input?: Array<{ type: string; path?: string; text?: string }> };
      });

    await vi.waitFor(() => expect(stdin.write).toHaveBeenCalled());
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(
      "codex",
      ["app-server", "--ephemeral"],
      expect.objectContaining({ cwd: "/tmp/ws", shell: false }),
    );
    expect(written()[0]).toMatchObject({
      method: "initialize",
      id: "c1",
      params: {
        clientInfo: { name: "canopy-ext", version },
        capabilities: { experimentalApi: true, requiredHumanApproval: true },
      },
    });

    const reply = (payload: unknown) => {
      const raw = `${JSON.stringify(payload)}\n`;
      stdout.emit("data", raw.slice(0, 5));
      stdout.emit("data", raw.slice(5));
    };
    reply({ jsonrpc: "2.0", id: "c1", result: {} });
    await vi.waitFor(() => expect(written().some((message) => message.method === "thread/start")).toBe(true));
    const thread = written().find((message) => message.method === "thread/start");
    reply({ jsonrpc: "2.0", id: thread?.id, result: { thread: { id: "th-9" } } });
    await vi.waitFor(() => expect(written().some((message) => message.method === "turn/start")).toBe(true));
    const turn = written().find((message) => message.method === "turn/start");
    expect(turn?.params?.model).toBe("o3");
    expect(turn?.params?.input?.[1]).toEqual({ type: "localImage", path: "/tmp/a.png" });
    expect(turn?.params?.input?.[0]?.text).toContain("hi");
    expect(stdin.end).not.toHaveBeenCalled();

    reply({ method: "item/agentMessage/delta", params: { delta: "Hi" } });
    reply({ method: "turn/completed" });
    await expect(pending).resolves.toEqual({ content: "Hi", providerId: "codex" });
    expect(chunks).toEqual(["Hi"]);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(stdin.end).not.toHaveBeenCalled();
  });
});
