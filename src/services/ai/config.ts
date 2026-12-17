import * as vscode from "vscode";
import { existsSync, watch, type FSWatcher } from "fs";
import { homedir } from "os";
import { dirname, relative, sep } from "path";
import { cliConfigPath, cliFlags, readCanopyCliConfig } from "./canopyCliConfig";
import type { AiConfig, AiProviderCliConfig } from "./types";

export function readAiConfig(
  config: vscode.WorkspaceConfiguration = vscode.workspace.getConfiguration("canopy"),
  home = homedir(),
): AiConfig {
  const { clis, notice } = readCanopyCliConfig(home);
  const notices = notice ? [notice] : [];
  const providers = new Map<string, AiProviderCliConfig>();
  for (const cli of clis) {
    const id = cli.name;
    if (!cli.headless || !cli.binary.trim() || !id || id === "auto") continue;
    const special = id === "cursor" || id === "codex";
    const { valid, ...flags } = cliFlags(cli, notices);
    const extras = special ? config.get<string[]>(`ai.${id}.extraArgs`, []) : [];
    providers.set(id, {
      ...flags,
      label: cli.tool_name || id,
      enabled: valid && config.get<boolean>(`ai.${id}.enabled`, true),
      command: cli.binary,
      model: special ? config.get<string>(`ai.${id}.model`, "").trim() : "",
      extraArgs: Array.isArray(extras) ? extras.map(String).filter(Boolean) : [],
    });
  }
  const choice = config.get<string>("ai.provider", "auto");
  const order = config.get<string[]>("ai.fallbackOrder", ["cursor", "codex"]);
  if (choice !== "auto" && !providers.has(choice)) {
    notices.push(`Provider "${choice}" is missing. Using Auto.`);
  }
  return {
    enabled: config.get<boolean>("ai.enabled", true),
    provider: providers.has(choice) ? choice : "auto",
    autoFallback: config.get<boolean>("ai.autoFallback", true),
    fallbackOrder: [...new Set([...order, ...providers.keys()])].filter(id => providers.has(id)),
    timeoutMs: Math.max(1000, config.get<number>("ai.timeoutMs", 120_000)),
    providers,
    notice: notices.join(" ") || undefined,
  };
}

export function onAiConfigChange(
  listener: (config: AiConfig) => void,
  home = homedir(),
): vscode.Disposable {
  const reload = () => listener(readAiConfig(undefined, home));
  const subscription = vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration("canopy.ai")) reload();
  });
  const path = cliConfigPath(home);
  let watcher: FSWatcher | undefined;
  let timer: NodeJS.Timeout | undefined;
  let disposed = false;

  function schedule() {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      arm();
      reload();
    }, 300);
  }

  function arm() {
    watcher?.close();
    // Follow atomic replacements and creation of a missing config directory.
    let target = path;
    while (!existsSync(target) && dirname(target) !== target) target = dirname(target);
    const expected = relative(target, path).split(sep)[0];
    try {
      watcher = watch(target, (_, file) => {
        if (!expected || !file || file === expected) schedule();
      });
      watcher.on("error", schedule);
    } catch {
      // An inaccessible file must not prevent activation or settings changes.
    }
  }
  arm();
  return { dispose() {
    disposed = true;
    subscription.dispose();
    clearTimeout(timer);
    watcher?.close();
  } };
}
