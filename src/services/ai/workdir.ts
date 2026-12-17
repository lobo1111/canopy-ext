import { realpathSync } from "fs";
import { isAbsolute, relative, sep } from "path";
import type { ChatScope } from "@shared/protocol";

export interface CanopyProjectPath {
  path: string;
  workdir_hash: string;
}

/**
 * Resolve the workdir both Cursor and Codex CLIs should use.
 * Prefer the Canopy project for the chat scope; otherwise match the
 * editor workspace to a registered Canopy project (or the sole project).
 */
export function resolveCanopyWorkdir(input: {
  scope: ChatScope;
  projects: CanopyProjectPath[];
  workspaceFolders: string[];
  fallbackCwd: string;
}): string {
  const { scope, projects, workspaceFolders, fallbackCwd } = input;

  if (scope.kind === "context") {
    const matches = projects.filter((p) => p.workdir_hash === scope.contextId);
    if (!scope.contextId || matches.length !== 1 || !matches[0].path?.trim()) {
      throw new Error("Missing or ambiguous Canopy project. Refresh and select the project again.");
    }
    return normalize(matches[0].path);
  }

  if (scope.kind === "item") {
    const id = scope.itemId;
    const project = projects.find((p) => p.workdir_hash === id);
    if (project?.path) {
      return normalize(project.path);
    }
  }

  const matched = matchWorkspaceToProject(projects, workspaceFolders);
  if (matched) {
    return matched;
  }

  if (projects.length === 1 && projects[0]?.path) {
    return normalize(projects[0].path);
  }

  if (workspaceFolders[0]) {
    return normalize(workspaceFolders[0]);
  }

  return normalize(fallbackCwd);
}

function matchWorkspaceToProject(
  projects: CanopyProjectPath[],
  workspaceFolders: string[],
): string | undefined {
  if (projects.length === 0 || workspaceFolders.length === 0) {
    return undefined;
  }

  const normalizedProjects = projects
    .filter((p) => Boolean(p.path))
    .map((p) => ({ ...p, path: normalize(p.path) }));

  for (const folder of workspaceFolders.map(normalize)) {
    const exact = normalizedProjects.find((p) => p.path === folder);
    if (exact) {
      return exact.path;
    }
  }

  for (const folder of workspaceFolders.map(normalize)) {
    const nested = normalizedProjects.find(
      (p) => folder.startsWith(`${p.path}/`) || p.path.startsWith(`${folder}/`),
    );
    if (nested) {
      // Prefer the registered Canopy project path as the agent workdir.
      return nested.path;
    }
  }

  return undefined;
}

function normalize(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "") || value;
}

export function assertTrustedProject(cwd: string, trusted: boolean, folders: string[]): void {
  if (trusted && isAbsolute(cwd)) {
    const root = realpathSync(cwd);
    for (const folder of folders) {
      let base: string;
      try {
        base = realpathSync(folder);
      } catch {
        continue; // An unavailable workspace folder cannot establish trust.
      }
      const path = relative(base, root);
      if (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)) return;
    }
  }
  throw new Error("Open the selected Canopy project in a trusted workspace to chat.");
}
