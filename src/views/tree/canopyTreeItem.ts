import * as vscode from "vscode";
import type { CanopyProject } from "../../services/projectService";
import { COMMANDS } from "../../constants";

export class CanopyTreeItem extends vscode.TreeItem {
  constructor(public readonly project: CanopyProject) {
    super(project.name, vscode.TreeItemCollapsibleState.None);
    this.id = project.workdir_hash;
    const { active, queued, done, failed, total } = project.counts;
    this.description = `${active} / ${queued} / ${done}`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**${project.name}**`,
        "",
        `\`${project.path}\``,
        "",
        `| Specs | Count |`,
        `| --- | ---: |`,
        `| Active (running) | ${active} |`,
        `| Queued (pending) | ${queued} |`,
        `| Done (completed/skipped) | ${done} |`,
        `| Failed | ${failed} |`,
        `| Total | ${total} |`,
        "",
        `Hash: \`${project.workdir_hash}\``,
      ].join("\n"),
    );
    this.contextValue = "canopyProject";
    this.iconPath = new vscode.ThemeIcon("root-folder");
    this.resourceUri = vscode.Uri.file(project.path);
    this.command = {
      command: COMMANDS.openWebview,
      title: "Open",
      arguments: [this],
    };
  }
}

export class CanopyFilterTreeItem extends vscode.TreeItem {
  constructor(filter: string) {
    super(
      filter ? `Filter: ${filter}` : "Filter projects by name…",
      vscode.TreeItemCollapsibleState.None,
    );
    this.id = "__canopy_filter__";
    this.contextValue = "canopyFilter";
    this.iconPath = new vscode.ThemeIcon("filter");
    this.description = filter ? "click to change" : "";
    this.command = {
      command: COMMANDS.filterProjects,
      title: "Filter",
    };
  }
}

export class CanopyStatusTreeItem extends vscode.TreeItem {
  constructor(message: string, offline: boolean) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.id = "__canopy_status__";
    this.contextValue = "canopyStatus";
    this.tooltip = message;
    this.iconPath = new vscode.ThemeIcon(
      offline ? "debug-disconnect" : "info",
    );
  }
}
