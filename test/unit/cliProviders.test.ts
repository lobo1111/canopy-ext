import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as runner from "../../src/services/ai/cliRunner";
import { HeadlessCliProvider } from "../../src/services/ai/headlessCliProvider";
import { describe, expect, it, vi } from "vitest";
import { buildCursorArgs, CursorCliProvider } from "../../src/services/ai/cursorCliProvider";
import { buildCodexArgs } from "../../src/services/ai/codexCliProvider";
import { buildCodexMcpConfigArgs } from "../../src/services/ai/chatToolBridgeMcp";
import {
  createStreamTextAccumulator,
  extractCodexAgentText,
  extractCursorAssistantText,
  isCursorThinkingCompleted,
  isCursorThinkingDelta,
  parseJsonLine,
} from "../../src/services/ai/streamParsers";
import { parseCursorModels } from "../../src/services/ai/modelCatalog";

const emptyFlags = {
  label: "test", headlessWords: [], yoloWords: [], modelFlag: "", cwdFlag: "",
};

describe("CLI argument builders", () => {
  it("builds Cursor CLI args for full-agent streaming", () => {
    const args = buildCursorArgs(
      {
        enabled: true,
        command: "/fixture/cursor",
        label: "Cursor",
        headlessWords: ["-p", "--trust", "--force"],
        yoloWords: [],
        modelFlag: "--model",
        cwdFlag: "--workspace",
        model: "gpt-5",
        extraArgs: ["--approve-mcps"],
      },
      "/tmp/ws",
      "hello world",
    );

    expect(args).toEqual([
      "-p",
      "--trust",
      "--force",
      "--output-format",
      "stream-json",
      "--stream-partial-output",
      "--model",
      "gpt-5",
      "--workspace",
      "/tmp/ws",
      "--approve-mcps",
      "hello world",
    ]);
  });

  it("builds Codex app-server args", () => {
    const args = buildCodexArgs(
      {
        enabled: true,
        command: "codex",
        ...emptyFlags,
        model: "o3",
        extraArgs: ["--ephemeral"],
      },
      "/tmp/ws",
    );

    expect(args).toEqual(["app-server", "--ephemeral"]);
  });

  it("keeps Codex image paths off app-server argv", () => {
    const args = buildCodexArgs(
      {
        enabled: true,
        command: "codex",
        ...emptyFlags,
        model: "",
        extraArgs: [],
      },
      "/tmp/ws",
      ["/tmp/a.png", "/tmp/b.jpg"],
    );
    expect(args).toEqual(["app-server"]);
    expect(args).not.toContain("-i");
    expect(args.join(" ")).not.toContain("/tmp/a.png");
  });

  it("strips Codex approval bypass flags and keeps mcp pairs ahead of extraArgs", () => {
    const bridge = {
      turnId: "t1",
      serverName: "canopy_ext_chat",
      cursorConfigDir: "/tmp/turn-home",
      stdio: {
        command: "node",
        args: ["/tmp/bridge.mjs"],
        env: { CANOPY_CHAT_BRIDGE_URL: "http://127.0.0.1:1", CANOPY_CHAT_BRIDGE_TOKEN: "x" },
      },
      live: true as const,
    };
    const mcp = buildCodexMcpConfigArgs(bridge.stdio);
    const args = buildCodexArgs(
      {
        enabled: true,
        command: "codex",
        ...emptyFlags,
        model: "o3",
        extraArgs: [
          "--trust",
          "--approve-for-me",
          "--dangerously-bypass-approvals-and-sandbox",
          "--ephemeral",
        ],
      },
      "/tmp/ws",
      ["/tmp/a.png"],
      bridge,
    );
    expect(args.slice(0, 1 + mcp.length)).toEqual(["app-server", ...mcp]);
    expect(args.at(-1)).toBe("--ephemeral");
    expect(args).not.toContain("--trust");
    expect(args).not.toContain("--approve-for-me");
    expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(args).not.toContain("exec");
    expect(args).not.toContain("-m");
    expect(args).not.toContain("-i");
  });
});

describe("stream parsers", () => {
  it("parses Cursor assistant and result events", () => {
    const assistant = parseJsonLine(
      JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "hello" }],
        },
      }),
    );
    expect(extractCursorAssistantText(assistant)).toBe("hello");

    const result = parseJsonLine(
      JSON.stringify({
        type: "result",
        subtype: "success",
        result: "hello",
        is_error: false,
      }),
    );
    expect(extractCursorAssistantText(result)).toBe("hello");
  });

  it("detects Cursor thinking events and keeps them out of assistant text", () => {
    const delta = parseJsonLine(
      JSON.stringify({ type: "thinking", subtype: "delta", text: "The user wants hello." }),
    );
    expect(isCursorThinkingDelta(delta)).toBe(true);
    expect(extractCursorAssistantText(delta)).toBeUndefined();

    const completed = parseJsonLine(
      JSON.stringify({ type: "thinking", subtype: "completed" }),
    );
    expect(isCursorThinkingCompleted(completed)).toBe(true);
    expect(extractCursorAssistantText(completed)).toBeUndefined();
    expect(isCursorThinkingDelta({ type: "thinking", subtype: "delta" })).toBe(false);
  });

  it("parses Codex agent_message events", () => {
    const event = parseJsonLine(
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "item_2",
          type: "agent_message",
          text: "hello",
          phase: "final_answer",
        },
      }),
    );
    expect(extractCodexAgentText(event)).toBe("hello");
  });

  it("emits only new deltas for cumulative text", () => {
    const chunks: string[] = [];
    const onChunk = (chunk: string) => chunks.push(chunk);
    const acc = createStreamTextAccumulator();

    acc.emit("Hel", onChunk);
    acc.emit("Hello", onChunk);
    acc.emit("Hello!", onChunk);

    expect(chunks).toEqual(["Hel", "lo", "!"]);
    expect(acc.content).toBe("Hello!");
  });

  it("replaces rewritten snapshots once and resumes suffixes", () => {
    const acc = createStreamTextAccumulator();
    const changes: string[] = [];
    for (const text of ["A", "B", "B", "C", "C", "Cat", "Ca", ""]) {
      acc.emit(text, chunk => changes.push("+" + chunk), value => changes.push("=" + value));
    }
    expect(changes).toEqual(["+A", "=B", "=C", "+at"]);
    expect(acc.content).toBe("Cat");
  });

  it("ignores invalid JSON lines", () => {
    expect(parseJsonLine("not-json")).toBeUndefined();
    expect(parseJsonLine("{broken")).toBeUndefined();
  });
});

describe("stream timeout messaging", () => {
  it("keeps CliRunnerError distinguishable via message", async () => {
    const { CliRunnerError } = await import("../../src/services/ai/cliRunner");
    const err = new CliRunnerError("Command timed out after 1000ms: agent", {
      timedOut: true,
    });
    expect(err.message).toContain("timed out");
    expect(err.result?.timedOut).toBe(true);
  });
});

describe("parseCursorModels", () => {
  it("parses agent models output", () => {
    const models = parseCursorModels(
      ["Available models", "auto - Auto (current, default)", "gpt-5.2 - GPT-5.2"].join(
        "\n",
      ),
    );
    expect(models).toEqual([
      { id: "auto", label: "Auto (current, default)" },
      { id: "gpt-5.2", label: "GPT-5.2" },
    ]);
  });
});

describe("CLI progress JSONL", () => {
  async function replay(Provider: typeof CursorCliProvider, events: unknown[]) {
    const cli = { enabled: true, command: "test", ...emptyFlags, model: "", extraArgs: [] };
    const provider = new Provider(() => ({
      enabled: true, provider: "cursor", fallbackOrder: [],
      timeoutMs: 1000, providers: new Map([["cursor", cli]]),
    }), { debug: vi.fn() } as unknown as ConstructorParameters<typeof CursorCliProvider>[1]);
    const runner = await import("../../src/services/ai/cliRunner");
    const spy = vi.spyOn(runner, "runCli").mockImplementationOnce(async ({ onStdoutLine }) => {
      for (const event of events) onStdoutLine?.(JSON.stringify(event));
      return { stdout: "", stderr: "", exitCode: 0, signal: null, timedOut: false };
    });
    const changes: string[] = [];
    try {
      const result = await provider.complete({
        messages: [], scope: { kind: "general" }, tools: [], cwd: "/tmp", timeoutMs: 1000,
        onChunk: text => changes.push("+" + text),
        onReplace: text => changes.push("=" + text),
      });
      return { changes, content: result.content, toolCalls: result.toolCalls };
    } finally {
      spy.mockRestore();
    }
  }

  it("streams Cursor parts once across full echoes and model calls", async () => {
    const part = (text: string) => ({
      type: "assistant", session_id: "s", timestamp_ms: 123,
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
    expect(await replay(CursorCliProvider, [
      part("ha"), part("ha"), { ...part("haha"), model_call_id: "1" },
      { type: "tool_call", subtype: "started" },
      part("ha"), { ...part("ignored"), subtype: "delta", text: "!" },
      { ...part("ha!"), timestamp_ms: undefined },
      { type: "result", result: "Done" },
    ])).toEqual({ changes: ["+ha", "+ha", "=ha", "+!"], content: "Done" });
  });

  it("passes CURSOR_CONFIG_DIR and --approve-mcps when toolBridge is live", async () => {
    const cli = { enabled: true, command: "test", ...emptyFlags, model: "", extraArgs: [] };
    const provider = new CursorCliProvider(
      () => ({
        enabled: true,
        provider: "cursor",
        fallbackOrder: [],
        timeoutMs: 1000,
        providers: new Map([["cursor", cli]]),
      }),
      { debug: vi.fn() } as unknown as ConstructorParameters<typeof CursorCliProvider>[1],
    );
    const runner = await import("../../src/services/ai/cliRunner");
    const spy = vi.spyOn(runner, "runCli").mockImplementationOnce(async (opts) => {
      expect(opts.env?.CURSOR_CONFIG_DIR).toBe("/tmp/turn-home");
      expect(opts.args).toContain("--approve-mcps");
      opts.onStdoutLine?.(
        JSON.stringify({ type: "result", result: "ok", is_error: false }),
      );
      return { stdout: "", stderr: "", exitCode: 0, signal: null, timedOut: false };
    });
    try {
      await provider.complete({
        messages: [],
        scope: { kind: "general" },
        tools: [],
        cwd: "/tmp",
        timeoutMs: 1000,
        toolBridge: {
          turnId: "t1",
          serverName: "canopy_ext_chat",
          cursorConfigDir: "/tmp/turn-home",
          stdio: {
            command: "node",
            args: ["/tmp/bridge.mjs"],
            env: { CANOPY_CHAT_BRIDGE_URL: "http://127.0.0.1:1", CANOPY_CHAT_BRIDGE_TOKEN: "x" },
          },
          live: true,
        },
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("propagates Cursor error results after a rewrite", async () => {
    await expect(replay(CursorCliProvider, [
      { type: "assistant", text: "A" }, { type: "assistant", text: "B" },
      { type: "result", is_error: true, result: "unavailable" },
    ])).rejects.toThrow("unavailable");
  });
});

describe("HeadlessCliProvider", () => {
  const request = {
    scope: { kind: "general" as const }, messages: [], tools: [], cwd: "/tmp", timeoutMs: 1000,
  };
  const provider = new HeadlessCliProvider("custom", {
    label: "Custom", enabled: true, command: "fixture", headlessWords: ["--run"],
    yoloWords: ["--approve", "all"], modelFlag: "-m", model: "test",
    cwdFlag: "--dir", extraArgs: ["--extra"], singleTurn: "--single",
  });

  it("streams raw partial stdout without waiting for a newline", async () => {
    const onChunk = vi.fn();
    const spy = vi.spyOn(runner, "runCli").mockImplementationOnce(async opts => {
      expect(opts.command).toBe("fixture");
      expect(opts.args.slice(0, -1)).toEqual([
        "--run", "--approve", "all", "-m", "test", "--dir", "/tmp", "--extra", "--single",
      ]);
      opts.onStdoutChunk?.("{");
      expect(onChunk).toHaveBeenCalledWith("{");
      opts.onStdoutChunk?.("text}");
      return { stdout: "{text}", stderr: "", exitCode: 0, signal: null, timedOut: false };
    });
    try {
      expect(await provider.complete({ ...request, onChunk })).toEqual({
        content: "{text}", providerId: "custom",
      });
      expect(onChunk.mock.calls).toEqual([["{"], ["text}"]]);
    } finally {
      spy.mockRestore();
    }
  });

  it("names the provider on empty output and includes the stderr tail on failure", async () => {
    const spy = vi.spyOn(runner, "runCli")
      .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0, signal: null, timedOut: false })
      .mockRejectedValueOnce(new runner.CliRunnerError("exit 2", {
        exitCode: 2, stderr: "x".repeat(900) + "last error",
      }));
    try {
      await expect(provider.complete(request)).rejects.toThrow(/custom.*empty/);
      await expect(provider.complete(request)).rejects.toThrow(/custom.*last error/);
    } finally {
      spy.mockRestore();
    }
  });
});

it("isolates fresh project rules across Claude attempts and leaves native loading to Grok", async () => {
  const root = mkdtempSync(join(tmpdir(), "chat-rules-"));
  const spy = vi.spyOn(runner, "runCli").mockResolvedValue({
    stdout: "ok", stderr: "", exitCode: 0, signal: null, timedOut: false,
  });
  const provider = (command: string) => new HeadlessCliProvider(command, {
    ...emptyFlags, command, enabled: true, model: "", extraArgs: [],
  });
  const request = (id: string) => ({
    scope: { kind: "context" as const, contextId: id, label: id },
    cwd: join(root, id), messages: [], tools: [], timeoutMs: 1000, skillContext: "CUSTOM",
  });
  try {
    for (const id of ["A", "B", "C"]) {
      mkdirSync(request(id).cwd);
      if (id !== "B") writeFileSync(join(root, id, "AGENTS.md"), "RULE_" + id);
    }
    const claude = provider("claude");
    for (const id of ["A", "B", "C", "A"]) {
      await claude.complete(request(id));
      const call = spy.mock.calls.at(-1)![0];
      expect(call.cwd).toBe(request(id).cwd);
      const prompt = call.args.at(-1)!;
      expect(prompt.match(/RULE_./g) ?? []).toEqual(id === "B" ? [] : ["RULE_" + id]);
      expect(prompt).toContain("CUSTOM");
    }
    await provider("grok").complete(request("A"));
    expect(spy.mock.calls.at(-1)![0].args.at(-1)).not.toContain("RULE_A");
    symlinkSync(join(root, "A", "AGENTS.md"), join(root, "B", "AGENTS.md"));
    await expect(claude.complete(request("B"))).rejects.toThrow();
    expect(spy).toHaveBeenCalledTimes(5);
  } finally {
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
