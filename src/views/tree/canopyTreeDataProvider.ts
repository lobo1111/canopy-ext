import * as vscode from "vscode";
import type { ProjectService } from "../../services/projectService";
import {
  CanopyFilterTreeItem,
  CanopyStatusTreeItem,
  CanopyTreeItem,
} from "./canopyTreeItem";

export type ExplorerTreeItem =
  | CanopyTreeItem
  | CanopyFilterTreeItem
  | CanopyStatusTreeItem;

export class CanopyTreeDataProvider
  implements vscode.TreeDataProvider<ExplorerTreeItem>, vscode.Disposable
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    ExplorerTreeItem | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private readonly unsubscribers: Array<() => void> = [];

  constructor(private readonly projects: ProjectService) {
    this.unsubscribers.push(
      this.projects.onChanged(() => this.refresh()),
      this.projects.onConnectionChanged(() => this.refresh()),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: ExplorerTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: ExplorerTreeItem): Thenable<ExplorerTreeItem[]> {
    if (element) {
      return Promise.resolve([]);
    }

    const rows: ExplorerTreeItem[] = [];
    const filter = this.projects.getFilter();
    rows.push(new CanopyFilterTreeItem(filter));

    if (this.projects.getConnection() !== "connected") {
      const err = this.projects.getConnectionError();
      rows.push(
        new CanopyStatusTreeItem(
          err
            ? `Daemon offline — ${err}`
            : "Daemon offline — start with `canopy daemon start`",
          true,
        ),
      );
      return Promise.resolve(rows);
    }

    const projects = this.projects.getProjects();
    const refreshError = this.projects.getRefreshError();
    if (refreshError) {
      rows.push(new CanopyStatusTreeItem(refreshError, false));
      if (projects.length > 0) {
        rows.push(...projects.map((project) => new CanopyTreeItem(project)));
      }
      return Promise.resolve(rows);
    }

    if (projects.length === 0) {
      rows.push(
        new CanopyStatusTreeItem(
          filter
            ? `No projects match “${filter}”`
            : "No projects registered — use + to add one",
          false,
        ),
      );
      return Promise.resolve(rows);
    }

    rows.push(...projects.map((project) => new CanopyTreeItem(project)));
    return Promise.resolve(rows);
  }

  getParent(_element: ExplorerTreeItem): ExplorerTreeItem | undefined {
    return undefined;
  }

  findById(id: string): CanopyTreeItem | undefined {
    const project = this.projects.getProject(id);
    return project ? new CanopyTreeItem(project) : undefined;
  }

  dispose(): void {
    for (const off of this.unsubscribers) {
      off();
    }
    this._onDidChangeTreeData.dispose();
  }
}
