import * as vscode from "vscode";
import { COMMANDS, VIEWS } from "../constants";
import { notify } from "../notifications/notify";
import type { Logger } from "../output/logger";
import type { ProjectService } from "../services/projectService";
import type { CanopyTreeDataProvider } from "../views/tree/canopyTreeDataProvider";
import type { CanopyTreeItem } from "../views/tree/canopyTreeItem";
import type { ExplorerTreeItem } from "../views/tree/canopyTreeDataProvider";
import type { WebviewPanelManager } from "../views/webview/webviewPanelManager";
import type { ChatWebviewViewProvider } from "../views/webview/chatWebviewViewProvider";

export interface CommandDeps {
  logger: Logger;
  projects: ProjectService;
  treeProvider: CanopyTreeDataProvider;
  treeView: vscode.TreeView<ExplorerTreeItem>;
  panelManager: WebviewPanelManager;
  contextChat: ChatWebviewViewProvider;
}

export async function openProjectChat(
  panelManager: Pick<WebviewPanelManager, "getActiveProject">,
  contextChat: ChatWebviewViewProvider,
  requestedHash?: string,
): Promise<void> {
  const project = panelManager.getActiveProject();
  if (!project || (requestedHash !== undefined && requestedHash !== project.hash)) {
    throw new Error("Open the requested Canopy project first to use Project Chat.");
  }
  contextChat.setScope({ kind: "context", contextId: project.hash, label: project.name });
  await contextChat.show();
}

export function registerCommands(deps: CommandDeps): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand(COMMANDS.refresh, async () => {
      await deps.projects.refresh();
      deps.treeProvider.refresh();
      deps.logger.info("Projects refreshed from Canopy daemon");
    }),

    vscode.commands.registerCommand(COMMANDS.addProject, async () => {
      const uris = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: "Add Canopy Project",
        title: "Select a project folder to register",
      });
      const folder = uris?.[0];
      if (!folder) {
        return;
      }
      try {
        const project = await deps.projects.addProject(folder.fsPath);
        notify.info(`Registered ${project.name}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        deps.logger.error("Failed to add project", message);
        notify.error(`Add project failed: ${message}`);
      }
    }),

    vscode.commands.registerCommand(
      COMMANDS.removeProject,
      async (item?: CanopyTreeItem) => {
        const target =
          item ??
          (deps.treeView.selection.find(
            (row): row is CanopyTreeItem => "project" in row,
          ) as CanopyTreeItem | undefined);

        if (!target?.project) {
          notify.info("Select a Canopy project to remove");
          return;
        }

        const confirm = await vscode.window.showWarningMessage(
          `Unregister “${target.project.name}” from Canopy? The folder on disk is kept.`,
          { modal: true },
          "Remove",
        );
        if (confirm !== "Remove") {
          return;
        }

        try {
          await deps.projects.removeProject(target.project.workdir_hash);
          notify.info(`Removed ${target.project.name}`);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          deps.logger.error("Failed to remove project", message);
          notify.error(`Remove project failed: ${message}`);
        }
      },
    ),

    vscode.commands.registerCommand(COMMANDS.filterProjects, async () => {
      const value = await vscode.window.showInputBox({
        title: "Filter Canopy projects",
        prompt: "Match against project name, path, or description",
        value: deps.projects.getFilter(),
        placeHolder: "e.g. csc",
      });
      if (value === undefined) {
        return;
      }
      deps.projects.setFilter(value);
    }),

    vscode.commands.registerCommand(COMMANDS.clearFilter, () => {
      deps.projects.setFilter("");
    }),

    vscode.commands.registerCommand(
      COMMANDS.openWebview,
      async (item?: CanopyTreeItem | string) => {
        const itemId =
          typeof item === "string"
            ? item
            : item?.project?.workdir_hash ?? item?.id;
        if (!itemId || itemId.startsWith("__canopy_")) {
          notify.info("Select a Canopy project first");
          return;
        }
        await deps.panelManager.openItem(itemId);
      },
    ),

    vscode.commands.registerCommand(COMMANDS.showOutput, () => {
      deps.logger.show(false);
    }),

    vscode.commands.registerCommand(COMMANDS.focusGeneralChat, async () => {
      await vscode.commands.executeCommand(`${VIEWS.generalChat}.focus`);
    }),

    vscode.commands.registerCommand(COMMANDS.openItemChat, async (arg?: CanopyTreeItem) => {
      const selected = arg ?? deps.treeView.selection[0];
      const id = selected && "project" in selected ? selected.project.workdir_hash : undefined;
      const matches = deps.projects.getItems().filter(item => item.id === id);
      if (!id || matches.length !== 1) {
        notify.warn("Select a Canopy project with a unique item ID first.");
        return;
      }
      deps.contextChat.setScope({ kind: "item", itemId: id, label: matches[0].label });
      await vscode.commands.executeCommand(`${VIEWS.contextChat}.focus`);
    }),

    vscode.commands.registerCommand(
      COMMANDS.openContextChat,
      async (
        item?: CanopyTreeItem | { itemId: string; label: string },
      ) => {
        const hash = item && ("project" in item ? item.project.workdir_hash : item.itemId);
        try {
          await openProjectChat(deps.panelManager, deps.contextChat, hash);
        } catch (error) {
          // Keep info severity (do not upgrade soft open failures to error).
          notify.info(error instanceof Error ? error.message : String(error));
        }
      },
    ),
  ];
}
