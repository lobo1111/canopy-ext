import * as vscode from "vscode";
import {
  chatParentKey,
  withoutChatId,
  type ChatScope,
  type ChatThreadSummary,
} from "@shared/protocol";
import { COMMANDS } from "../constants";
import type { Logger } from "../output/logger";
import type { ProjectService } from "../services/projectService";
import type { ProjectOverviewService } from "../services/projectOverviewService";
import { buildProjectSnapshotText } from "../skills/projectSnapshot";
import {
  formatSettingsSnapshot,
  getCanopySetting,
  listCanopySettings,
  setCanopySetting,
  type SettingsTarget,
} from "../services/extensionSettings";

export type RiskLevel = "safe" | "confirm";

export interface ToolExecuteContext {
  invokingScope?: ChatScope;
}

export interface ToolDefinition {
  name: string;
  description: string;
  riskLevel: RiskLevel;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; description?: string }>;
    required?: string[];
  };
  execute: (
    args: Record<string, unknown>,
    ctx?: ToolExecuteContext,
  ) => Promise<string>;
}

/** Narrow port so chat tools can act on tabs without a circular ChatService type. */
export interface ChatTabsPort {
  createChat(scope: ChatScope): { chatId: string; title: string };
  selectChat(scope: ChatScope, chatId: string): { chatId: string; title: string };
  closeOtherChats(
    scope: ChatScope,
    keepChatId?: string,
  ): { keptId: string; closedCount: number; message: string };
  stopChat(scope: ChatScope, chatId: string): "stopped" | "already idle";
  deleteChat(
    scope: ChatScope,
    chatId: string,
  ): { deletedId: string; activeId: string; title: string; message: string };
  listThreads(scope: ChatScope): ChatThreadSummary[];
  getActiveChatId(scope: ChatScope): string;
}

export interface ActionRegistryDeps {
  logger: Logger;
  projects: ProjectService;
  overview: ProjectOverviewService;
  revealTreeItem: (itemId: string) => Promise<void>;
  openWebview: (itemId: string) => Promise<void>;
  openContextChat: (itemId: string, label: string) => Promise<void>;
  refresh: () => Promise<void>;
  /** Late-bound after ChatService is constructed. */
  chatTabs?: ChatTabsPort;
}

export class ActionRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  constructor(private readonly deps: ActionRegistryDeps) {
    this.registerDefaults();
  }

  /** Wire ChatService after construction (ActionRegistry is created first). */
  setChatTabs(port: ChatTabsPort): void {
    this.deps.chatTabs = port;
  }

  listTools(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  getTool(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  async execute(
    name: string,
    args: Record<string, unknown>,
    ctx?: ToolExecuteContext,
  ): Promise<string> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Unknown tool: ${name}`);
    }
    this.deps.logger.info(`Tool invoke: ${name}`, args);
    try {
      const result = await tool.execute(args, ctx);
      this.deps.logger.info(`Tool completed: ${name}`, result);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.logger.error(`Tool failed: ${name}`, message);
      throw err;
    }
  }

  private registerDefaults(): void {
    this.register({
      name: "canopy_list_chats",
      description:
        "List chat tabs in a chat parent scope (chatId, title, active, busy). In chat, omit arguments. Only the invoking parent is available.",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            description: 'Parent kind: "general" | "context" | "item"',
          },
          projectHash: {
            type: "string",
            description: "Required when kind is context (maps to contextId)",
          },
          itemId: {
            type: "string",
            description: "Required when kind is item",
          },
        },
      },
      execute: async (args, ctx) => {
        const chatTabs = this.deps.chatTabs;
        if (!chatTabs) {
          throw new Error(
            "Chat tabs are not available — list-chats is not bound",
          );
        }
        const scope = this.resolveListChatsScope(args, ctx);
        if (ctx?.invokingScope && chatParentKey(scope) !== chatParentKey(ctx.invokingScope)) {
          throw new Error("canopy_list_chats must stay in the invoking chat parent");
        }
        const threads = chatTabs.listThreads(scope);
        const activeId = chatTabs.getActiveChatId(scope);
        return formatChatListSnapshot(scope, threads, activeId);
      },
    });

    this.register({
      name: "canopy_close_other_chats",
      description:
        "Close every other chat tab in the current chat parent scope, keeping one. Omit keepChatId to keep the invoking thread. Permanently deletes siblings (stops running turns).",
      riskLevel: "confirm",
      inputSchema: {
        type: "object",
        properties: {
          keepChatId: {
            type: "string",
            description:
              "Chat id to keep. When omitted, keeps the invoking chat thread.",
          },
        },
      },
      execute: async (args, ctx) => {
        const chatTabs = this.deps.chatTabs;
        if (!chatTabs) {
          throw new Error(
            "Chat tabs are not available — close-other-chats is not bound",
          );
        }
        const invokingScope = ctx?.invokingScope;
        if (!invokingScope) {
          throw new Error(
            "canopy_close_other_chats requires invoking chat scope",
          );
        }
        const keepChatId =
          typeof args.keepChatId === "string" && args.keepChatId.trim()
            ? args.keepChatId.trim()
            : undefined;
        const result = chatTabs.closeOtherChats(invokingScope, keepChatId);
        return result.message;
      },
    });

    this.register({
      name: "canopy_create_chat",
      description:
        "Create and activate an empty chat in the invoking parent scope. Returns its chatId and title. The current reply stays in the original tab.",
      riskLevel: "safe",
      inputSchema: { type: "object", properties: {} },
      execute: async (args, ctx) => {
        const chatTabs = this.deps.chatTabs;
        if (!chatTabs) {
          throw new Error("Chat tabs are not available — create-chat is not bound");
        }
        if (!ctx?.invokingScope) {
          throw new Error("canopy_create_chat requires invoking chat scope");
        }
        if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length) {
          throw new Error("canopy_create_chat requires an empty argument object");
        }
        return JSON.stringify(chatTabs.createChat(ctx.invokingScope));
      },
    });

    this.register({
      name: "canopy_select_chat",
      description:
        "Switch to a chat tab in the invoking parent scope using an ID from canopy_list_chats. Returns its chatId and title. Running replies stay in their original tabs.",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: { chatId: { type: "string" } },
        required: ["chatId"],
      },
      execute: async (args, ctx) => {
        const chatTabs = this.deps.chatTabs;
        if (!chatTabs) {
          throw new Error("Chat tabs are not available — select-chat is not bound");
        }
        if (!ctx?.invokingScope) {
          throw new Error("canopy_select_chat requires invoking chat scope");
        }
        const chatId = typeof args?.chatId === "string" ? args.chatId.trim() : "";
        if (!chatId || Object.keys(args).some((key) => key !== "chatId")) {
          throw new Error("canopy_select_chat requires only a nonempty chatId");
        }
        return JSON.stringify(chatTabs.selectChat(ctx.invokingScope, chatId));
      },
    });

    this.register({
      name: "canopy_stop_chat",
      description:
        "Stop a running sibling chat from canopy_list_chats in the invoking parent scope. Keeps history and selection. Cannot stop the invoking tab.",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: { chatId: { type: "string" } },
        required: ["chatId"],
      },
      execute: async (args, ctx) => {
        const tabs = this.deps.chatTabs;
        if (!tabs) throw new Error("Chat tabs are not available");
        const scope = ctx?.invokingScope;
        if (!scope?.chatId?.trim()) {
          throw new Error("canopy_stop_chat requires an invoking chat id");
        }
        const chatId = typeof args?.chatId === "string" ? args.chatId.trim() : "";
        if (!chatId || Object.keys(args).length !== 1 || !Object.hasOwn(args, "chatId")) {
          throw new Error("canopy_stop_chat requires only chatId");
        }
        if (chatId === scope.chatId) throw new Error("Cannot stop the invoking chat");
        return JSON.stringify({ chatId, status: tabs.stopChat(scope, chatId) });
      },
    });

    this.register({
      name: "canopy_delete_chat",
      description:
        "Permanently delete one chat tab in the invoking parent scope. History is lost and any running turn on that tab is cancelled. Cannot delete the invoking tab — pass a sibling chatId from canopy_list_chats.",
      riskLevel: "confirm",
      inputSchema: {
        type: "object",
        properties: {
          chatId: {
            type: "string",
            description:
              "Chat id of the tab to delete (must be a sibling in the invoking parent scope).",
          },
        },
        required: ["chatId"],
      },
      execute: async (args, ctx) => {
        const chatTabs = this.deps.chatTabs;
        if (!chatTabs) {
          throw new Error(
            "Chat tabs are not available — delete-chat is not bound",
          );
        }
        const invokingScope = ctx?.invokingScope;
        if (!invokingScope) {
          throw new Error(
            "canopy_delete_chat requires invoking chat scope",
          );
        }
        const chatId =
          typeof args.chatId === "string" ? args.chatId.trim() : "";
        if (!chatId) {
          throw new Error("canopy_delete_chat requires chatId");
        }
        if (chatId === invokingScope.chatId) {
          throw new Error(
            "Cannot delete the invoking chat tab — switch to another tab or use a sibling chatId",
          );
        }
        const threads = chatTabs.listThreads(invokingScope);
        if (!threads.some((t) => t.id === chatId)) {
          throw new Error(`Unknown or out-of-scope chat: ${chatId}`);
        }
        const result = chatTabs.deleteChat(invokingScope, chatId);
        return result.message;
      },
    });

    this.register({
      name: "canopy_refresh",
      description: "Refresh the Canopy projects list from the daemon",
      riskLevel: "safe",
      inputSchema: { type: "object", properties: {} },
      execute: async () => {
        await this.deps.refresh();
        return "Projects refreshed";
      },
    });

    this.register({
      name: "canopy_list_projects",
      description: "List registered Canopy projects with spec counts",
      riskLevel: "safe",
      inputSchema: { type: "object", properties: {} },
      execute: async () =>
        buildProjectSnapshotText(this.deps.projects, this.deps.overview, {
          detailed: false,
        }),
    });

    this.register({
      name: "canopy_project_summary",
      description:
        "Summarize one Canopy project (or all projects if projectHash is omitted)",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          projectHash: {
            type: "string",
            description: "Optional project workdir hash",
          },
        },
      },
      execute: async (args) => {
        const hash = args.projectHash ? String(args.projectHash) : "";
        if (!hash) {
          return buildProjectSnapshotText(
            this.deps.projects,
            this.deps.overview,
            { detailed: true },
          );
        }
        const project = this.deps.projects.getProject(hash);
        if (!project) {
          return `Unknown project hash: ${hash}`;
        }
        const overview = await this.deps.overview.getOverview(project.workdir_hash);
        if (!overview) {
          return `No overview for ${project.name}`;
        }
        const recent = overview.specs
          .slice(0, 8)
          .map((s) => `- ${s.name} [${s.status}]`)
          .join("\n");
        return [
          `${overview.name} (${overview.status})`,
          `path: ${overview.path}`,
          `hash: ${overview.projectHash}`,
          `daemon: ${overview.daemonLabel}`,
          `counts: active=${overview.counts.active} queued=${overview.counts.queued} done=${overview.counts.done} failed=${overview.counts.failed}`,
          `graphs: ${overview.graphs.length}, queues: ${overview.queues.length}`,
          overview.selectedQueueId && !overview.queueError ? `selected Dashboard queue ID: ${overview.selectedQueueId}` : undefined,
          overview.callout ? `note: ${overview.callout}` : undefined,
          recent ? `recent specs:\n${recent}` : "recent specs: none",
        ]
          .filter(Boolean)
          .join("\n");
      },
    });

    this.register({
      name: "canopy_add_project",
      description:
        "Register a local folder as a Canopy project. Omit path to open a folder picker.",
      riskLevel: "confirm",
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Absolute path to the project folder",
          },
        },
      },
      execute: async (args) => {
        let projectPath = args.path ? String(args.path).trim() : "";
        if (!projectPath) {
          const picked = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: "Add Canopy project",
            title: "Select a project folder to register",
          });
          projectPath = picked?.[0]?.fsPath ?? "";
        }
        if (!projectPath) {
          return "Add project cancelled — no folder selected";
        }
        const project = await this.deps.projects.addProject(projectPath);
        return `Registered ${project.name} (hash=${project.workdir_hash}) at ${project.path}`;
      },
    });

    this.register({
      name: "canopy_remove_project",
      description:
        "Unregister a Canopy project by workdir hash (keeps files on disk)",
      riskLevel: "confirm",
      inputSchema: {
        type: "object",
        properties: {
          projectHash: {
            type: "string",
            description: "Project workdir hash",
          },
        },
        required: ["projectHash"],
      },
      execute: async (args) => {
        const projectHash = String(args.projectHash);
        const project = this.deps.projects.getProject(projectHash);
        await this.deps.projects.removeProject(projectHash);
        return project
          ? `Removed ${project.name} (${projectHash}) from the Canopy registry`
          : `Removed project ${projectHash} from the Canopy registry`;
      },
    });

    this.register({
      name: "canopy_open_item",
      description: "Open a Canopy project in the editor webview panel",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          itemId: {
            type: "string",
            description: "Project workdir hash to open",
          },
        },
        required: ["itemId"],
      },
      execute: async (args) => {
        const itemId = String(args.itemId);
        await this.deps.openWebview(itemId);
        return `Opened project ${itemId}`;
      },
    });

    this.register({
      name: "canopy_reveal_item",
      description: "Reveal and highlight a project in the Canopy Projects view",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          itemId: {
            type: "string",
            description: "Project workdir hash to reveal",
          },
        },
        required: ["itemId"],
      },
      execute: async (args) => {
        const itemId = String(args.itemId);
        await this.deps.revealTreeItem(itemId);
        return `Revealed project ${itemId}`;
      },
    });

    this.register({
      name: "canopy_show_output",
      description: "Show the Canopy Output channel",
      riskLevel: "safe",
      inputSchema: { type: "object", properties: {} },
      execute: async () => {
        await vscode.commands.executeCommand(COMMANDS.showOutput);
        return "Output channel shown";
      },
    });

    this.register({
      name: "canopy_open_context_chat",
      description:
        "Focus Project Chat for the currently open Canopy project (canopy.contextChat)",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          itemId: { type: "string", description: "Project workdir hash" },
          label: { type: "string", description: "Display label" },
        },
        required: ["itemId"],
      },
      execute: async (args) => {
        const itemId = String(args.itemId);
        const project = this.deps.projects.getProject(itemId);
        const label = String(args.label ?? project?.name ?? itemId);
        await this.deps.openContextChat(itemId, label);
        return `Opened context chat for ${label}`;
      },
    });

    this.register({
      name: "canopy_focus_general_chat",
      description: "Focus General Chat in the Activity Bar (canopy.generalChat)",
      riskLevel: "safe",
      inputSchema: { type: "object", properties: {} },
      execute: async () => {
        await vscode.commands.executeCommand(COMMANDS.focusGeneralChat);
        return "General chat focused";
      },
    });

    this.register({
      name: "canopy_list_settings",
      description: "List Canopy extension settings with current values",
      riskLevel: "safe",
      inputSchema: { type: "object", properties: {} },
      execute: async () => formatSettingsSnapshot(listCanopySettings()),
    });

    this.register({
      name: "canopy_get_setting",
      description: "Get one Canopy extension setting by key (canopy.*)",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          key: {
            type: "string",
            description: "Setting key, e.g. canopy.ai.provider or ai.provider",
          },
        },
        required: ["key"],
      },
      execute: async (args) => {
        const entry = getCanopySetting(String(args.key));
        return [
          `${entry.key} = ${JSON.stringify(entry.value)}`,
          entry.defaultValue !== undefined
            ? `default = ${JSON.stringify(entry.defaultValue)}`
            : undefined,
          entry.enum ? `allowed = ${JSON.stringify(entry.enum)}` : undefined,
          entry.description ? `description: ${entry.description}` : undefined,
        ]
          .filter(Boolean)
          .join("\n");
      },
    });

    this.register({
      name: "canopy_set_setting",
      description:
        "Update one Canopy extension setting. Keys must be under canopy.*.",
      riskLevel: "confirm",
      inputSchema: {
        type: "object",
        properties: {
          key: {
            type: "string",
            description: "Setting key, e.g. canopy.ai.provider",
          },
          value: {
            type: "string",
            description:
              "New value (JSON-compatible: string/number/boolean/array). Booleans and numbers may be plain strings.",
          },
          target: {
            type: "string",
            description: 'Scope: "global" (default) or "workspace"',
          },
        },
        required: ["key", "value"],
      },
      execute: async (args) => {
        const key = String(args.key);
        const target =
          args.target === "workspace" ? "workspace" : ("global" as SettingsTarget);
        let value: unknown = args.value;
        if (typeof value === "string") {
          const trimmed = value.trim();
          if (
            (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
            (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
            trimmed === "true" ||
            trimmed === "false" ||
            /^-?\d+(\.\d+)?$/.test(trimmed)
          ) {
            try {
              value = JSON.parse(trimmed) as unknown;
            } catch {
              // keep string
            }
          }
        }
        const updated = await setCanopySetting(key, value, target);
        return `Updated ${updated.key} (${target}) = ${JSON.stringify(updated.value)}`;
      },
    });

    this.register({
      name: "canopy_open_settings",
      description: "Open the VS Code Settings UI focused on Canopy",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Optional settings search query (default: canopy)",
          },
        },
      },
      execute: async (args) => {
        const query = String(args.query ?? "canopy");
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          query,
        );
        return `Opened Settings for “${query}”`;
      },
    });

    this.register({
      name: "vscode_open_file",
      description: "Open a workspace file in the editor",
      riskLevel: "safe",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Absolute or workspace-relative path" },
        },
        required: ["path"],
      },
      execute: async (args) => {
        const path = String(args.path);
        const uri = vscode.Uri.file(path);
        await vscode.commands.executeCommand("vscode.open", uri);
        return `Opened ${path}`;
      },
    });
  }

  private register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  private resolveListChatsScope(
    args: Record<string, unknown>,
    ctx?: ToolExecuteContext,
  ): ChatScope {
    const kindRaw =
      typeof args.kind === "string" && args.kind.trim()
        ? args.kind.trim()
        : undefined;
    const projectHash =
      typeof args.projectHash === "string" && args.projectHash.trim()
        ? args.projectHash.trim()
        : undefined;
    const itemId =
      typeof args.itemId === "string" && args.itemId.trim()
        ? args.itemId.trim()
        : undefined;

    if (!kindRaw) {
      if (projectHash || itemId) {
        throw new Error(
          'canopy_list_chats: projectHash/itemId require kind ("context" or "item")',
        );
      }
      const invokingScope = ctx?.invokingScope;
      if (!invokingScope) {
        throw new Error(
          "canopy_list_chats requires invoking chat scope when kind is omitted",
        );
      }
      return withoutChatId(invokingScope);
    }

    switch (kindRaw) {
      case "general":
        return { kind: "general" };
      case "context": {
        if (!projectHash) {
          throw new Error(
            'canopy_list_chats kind "context" requires projectHash',
          );
        }
        const project = this.deps.projects.getProject(projectHash);
        return {
          kind: "context",
          contextId: projectHash,
          label: project?.name ?? projectHash,
        };
      }
      case "item": {
        if (!itemId) {
          throw new Error('canopy_list_chats kind "item" requires itemId');
        }
        const project = this.deps.projects.getProject(itemId);
        return {
          kind: "item",
          itemId,
          label: project?.name ?? itemId,
        };
      }
      default:
        throw new Error(
          `canopy_list_chats: unknown kind "${kindRaw}" (expected general|context|item)`,
        );
    }
  }
}

function formatChatListSnapshot(
  scope: ChatScope,
  threads: ChatThreadSummary[],
  activeId: string,
): string {
  const parent = chatParentKey(scope);
  const header = `Chats in ${parent} (${threads.length}):`;
  const lines = threads.map((t) => {
    const title = t.title.replace(/"/g, "'");
    const active = t.id === activeId ? "yes" : "no";
    const busy = t.busy ? "yes" : "no";
    return `chatId=${t.id} title="${title}" active=${active} busy=${busy}`;
  });
  return [header, ...lines].join("\n");
}
