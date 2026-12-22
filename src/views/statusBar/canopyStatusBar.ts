import * as vscode from "vscode";
import { COMMANDS } from "../../constants";
import type { ProjectService } from "../../services/projectService";
import type { WebviewPanelManager } from "../webview/webviewPanelManager";

function refreshAge(at: number | undefined): string {
  if (at === undefined) return "never";
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}

export function createCanopyStatusBar(
  projects: ProjectService,
  panels: Pick<WebviewPanelManager, "getActiveProject" | "onActiveProjectChanged">,
): vscode.Disposable {
  // Place Canopy left of lower-priority built-ins on the right side.
  const priority = 50;
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priority);
  item.name = "Canopy Projects";
  item.command = COMMANDS.refresh;

  let lastSuccess: number | undefined;
  let icon: string;
  let details: string;

  function updateText() {
    const text = `${icon} Canopy · ${refreshAge(lastSuccess)} · ${details}`;
    if (item.text !== text) item.text = text;
  }

  function update() {
    lastSuccess = projects.getLastSuccessfulRefreshAt();
    const refreshing = projects.isRefreshing();
    const connection = projects.getConnection();
    const state = connection === "disconnected" ? "offline" : connection;
    const error = projects.getRefreshError() ?? projects.getConnectionError();
    const { version, port, host, local } = projects.getDaemonStatus() ?? {};
    const active = panels.getActiveProject();
    const path = active && projects.getProject(active.hash)?.path;
    const timestamp = lastSuccess === undefined ? "never" : new Date(lastSuccess).toLocaleString();

    icon = refreshing ? "$(sync~spin)" : "$(refresh)";
    details = state;
    if (state === "connected") {
      if (version) details += ` · ${version}`;
      if (local === false && host) details += ` · ${host}`;
      else if (port !== undefined) details += ` · :${port}`;
    }
    updateText();

    item.tooltip = [
      "Refresh Canopy projects",
      `Last successful refresh: ${timestamp}`,
      `Connection: ${state}`,
      error && `Last error: ${error}`,
      `Daemon version: ${version ?? "unknown"}`,
      local === false && host ? `Host: ${host}` : `Port: ${port ?? "unknown"}`,
      path && `Project: ${path}`,
    ].filter(Boolean).join("\n");
    item.accessibilityInformation = {
      role: "button",
      label: `Refresh Canopy projects, ${refreshing ? "refreshing, " : ""}${state}, last successful refresh: ${timestamp}${error ? `, Last error: ${error}` : ""}`,
    };
  }

  const stopRefresh = projects.onRefreshStateChanged(update);
  const stopConnection = projects.onConnectionChanged(update);
  const focus = panels.onActiveProjectChanged(update);
  update();
  item.show();
  const timer = setInterval(updateText, 1000);
  return {
    dispose() {
      clearInterval(timer);
      stopRefresh();
      stopConnection();
      focus.dispose();
      item.dispose();
    },
  };
}
