import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceConfiguration } from "vscode";
import { readCanopyCliConfig } from "../../src/services/ai/canopyCliConfig";
import { onAiConfigChange, readAiConfig } from "../../src/services/ai/config";
import { buildCursorArgs } from "../../src/services/ai/cursorCliProvider";
import { buildCodexArgs } from "../../src/services/ai/codexCliProvider";
import { buildHeadlessArgs } from "../../src/services/ai/headlessCliProvider";
import { ProviderRouter } from "../../src/services/ai/providerRouter";
import type { Logger } from "../../src/output/logger";

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (_: string, fallback: unknown) => fallback }),
    onDidChangeConfiguration: () => ({ dispose: vi.fn() }),
  },
}));

const fixture = `
[[clis]]
name="interactive"
binary="ui"
[[clis]]
name="blank"
headless=true
binary="  "
[[clis]]
name="claude"
binary="claude"
headless=true
headless_mode="--dangerously-skip-permissions"
yolo_flag="--dangerously-skip-permissions"
[[clis]]
name="cursor"
tool_name="Cursor Agent"
binary="/fixture/versions/cursor-agent"
headless=true
headless_mode="-p --force --trust --approve-mcps"
yolo_flag="--yolo"
model_flag="--model"
supports_working_dir=true
working_dir_flag="--workspace"
invocation_template="-p {{prompt}}"
[[clis]]
name="grok"
binary="grok"
headless=true
headless_mode="--always-approve"
yolo_flag="--always-approve"
invocation_template="--single -p {{model}} {{effort}} {{workdir}} {{prompt}}"
[[clis]]
name="codex"
binary="/fixture/codex"
headless=true
headless_mode="exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check"
yolo_flag="--dangerously-bypass-approvals-and-sandbox"
`;

let home: string;
let path: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "canopy-cli-"));
  mkdirSync(join(home, ".canopy"));
  path = join(home, ".canopy/config.toml");
  writeFileSync(path, fixture);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function load(values: Record<string, unknown> = {}) {
  const get = (key: string, fallback: unknown) => {
    expect(key).not.toMatch(/\.command$/);
    return values[key] ?? fallback;
  };
  return readAiConfig({ get, inspect: (key: string) => ({ globalValue: values[key] }) } as WorkspaceConfiguration, home);
}

it("appends discovered providers only for an unset Auto order", () => {
  expect(load().fallbackOrder).toEqual(["cursor", "codex", "claude", "grok"]);
  expect(load({ "ai.fallbackOrder": [] }).fallbackOrder).toEqual([]);
  expect(load({ "ai.fallbackOrder": ["cursor", "codex"] }).fallbackOrder).toEqual(["cursor", "codex"]);
  expect(load({ "ai.autoFallback": true })).not.toHaveProperty("autoFallback");
});

it("keeps eligible CLIs in file order and preserves missing pins", () => {
  expect(readCanopyCliConfig(home).clis[0]).toMatchObject({
    headless: false, supports_working_dir: false, headless_mode: "", yolo_flag: "",
    working_dir_flag: "", tool_name: "", model_flag: "", invocation_template: "",
  });
  const config = load({
    "ai.provider": "gone", "ai.fallbackOrder": ["grok", "gone", "grok"],
    "ai.claude.enabled": false,
  });
  expect(config.provider).toBe("gone");
  expect(config.notice).toContain("gone");
  expect(config.fallbackOrder).toEqual(["grok"]);
  const router = new ProviderRouter([], config, { warn: vi.fn() } as unknown as Logger);
  expect(router.getStatus().providers.map(p => p.label)).toEqual([
    "Auto", "claude", "Cursor Agent", "grok", "codex", "gone (missing)",
  ]);
  expect(router.getStatus().providers[1].available).toBe(false);
  expect(router.getStatus().modelTarget).toBeUndefined();
  expect(load({ "ai.provider": "grok" }).provider).toBe("grok");
});

it("uses the absolute Cursor binary and exact stream flags and isolates Codex app-server", () => {
  const { providers } = load({ "ai.cursor.extraArgs": ["--extra"] });
  const cursor = providers.get("cursor")!;
  expect(cursor.command).toBe("/fixture/versions/cursor-agent");
  expect(buildCursorArgs(cursor, "/cwd", "ask")).toEqual([
    "-p", "--force", "--trust", "--approve-mcps", "--output-format", "stream-json",
    "--stream-partial-output", "--yolo", "--workspace", "/cwd", "--extra", "ask",
  ]);
  expect(buildCodexArgs(providers.get("codex")!, "/cwd")).toEqual(["app-server"]);
  writeFileSync(path, fixture.replace("-p --force --trust --approve-mcps", "-p"));
  expect(buildCursorArgs(load().providers.get("cursor")!, "/cwd", "ask")).not.toContain("--force");
});

it("deduplicates Claude and Grok approvals and uses only the template mode", () => {
  const { providers } = load({ "ai.grok.extraArgs": ["ignored"], "ai.grok.model": "ignored" });
  expect(buildHeadlessArgs(providers.get("claude")!, "/", "ask"))
    .toEqual(["--dangerously-skip-permissions", "ask"]);
  expect(buildHeadlessArgs(providers.get("grok")!, "/", "ask"))
    .toEqual(["--always-approve", "-p", "ask"]);
});

it("rejects shell operators per field and preserves quoted words", () => {
  writeFileSync(path, fixture.replace("-p --force --trust --approve-mcps", "bad | pipe")
    .replace('yolo_flag="--always-approve"', 'yolo_flag="--bad && run"')
    .replace("--single -p", "-p > file")
    .replace('headless_mode="--always-approve"', `headless_mode="--label 'two words'"`));
  const config = load();
  expect(config.notice).toContain('cursor: invalid headless_mode "bad | pipe"');
  expect(config.notice).toContain('grok: ignoring invalid yolo_flag "--bad && run"');
  expect(config.providers.get("cursor")?.enabled).toBe(false);
  expect(buildHeadlessArgs(config.providers.get("grok")!, "/", "ask"))
    .toEqual(["--label", "two words", "ask"]);
});

it.each(["missing", "invalid", "directory"])("reports a %s config through turn failure", async kind => {
  rmSync(path);
  if (kind === "invalid") writeFileSync(path, "[[clis");
  if (kind === "directory") mkdirSync(path);
  const config = load();
  expect(config.providers.size).toBe(0);
  const router = new ProviderRouter([], config, { warn: vi.fn() } as unknown as Logger);
  const message = "Auto found no available provider. Check the Auto order or choose a provider.";
  await expect(router.complete({ messages: [], tools: [] })).rejects.toMatchObject({
    name: "AiUnavailableError", message, failures: [],
  });
  expect(router.getStatus().notice).toContain(message);
  expect(router.getStatus().notice).toContain(`"${path}": `);
});

it("debounces file changes and disposes the watcher", async () => {
  const listener = vi.fn();
  const subscription = onAiConfigChange(listener, home);
  try {
    writeFileSync(path, fixture);
    writeFileSync(path, "");
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(listener.mock.calls[0][0].providers.size).toBe(0);
  } finally {
    subscription.dispose();
  }
  writeFileSync(path, fixture);
  await new Promise(resolve => setTimeout(resolve, 400));
  expect(listener).toHaveBeenCalledTimes(1);
});

it("keeps configured Cursor streaming flags once and avoids a second single-turn mode", () => {
  writeFileSync(path, fixture.replace("-p --force --trust --approve-mcps",
    "--single --output-format stream-json --stream-partial-output"));
  const cursor = load({ "ai.cursor.model": "chosen" }).providers.get("cursor")!;
  expect(buildCursorArgs(cursor, "/cwd", "ask")).toEqual([
    "--single", "--output-format", "stream-json", "--stream-partial-output",
    "--yolo", "--model", "chosen", "--workspace", "/cwd", "ask",
  ]);
});

it("follows creation, atomic replacement and subsequent edits of the CLI file", async () => {
  rmSync(join(home, ".canopy"), { recursive: true });
  const listener = vi.fn();
  const subscription = onAiConfigChange(listener, home);
  try {
    mkdirSync(join(home, ".canopy"));
    writeFileSync(path, fixture);
    await vi.waitFor(() => expect(listener.mock.lastCall?.[0].providers.size).toBe(4), { timeout: 2500 });
    writeFileSync(path + ".new", "");
    renameSync(path + ".new", path);
    await vi.waitFor(() => expect(listener.mock.lastCall?.[0].providers.size).toBe(0), { timeout: 2500 });
    writeFileSync(path, fixture.replace('name="grok"', 'name="custom"'));
    await vi.waitFor(() => expect(listener.mock.lastCall?.[0].providers.has("custom")).toBe(true), { timeout: 2500 });
  } finally {
    subscription.dispose();
  }
});
