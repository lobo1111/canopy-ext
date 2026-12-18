import type { ChatScope } from "@shared/protocol";
import type { Logger } from "../output/logger";
import type { CanopyClient, CanopyGraphRecord } from "./canopyClient";
import type { ChatService } from "./chatService";
import type { ProjectService } from "./projectService";
import {
  blockedTabTitle,
  buildInvestigatePrompt,
  detectBlockedTransitions,
  type BlockedGraphInput,
  type BlockedRisingEdge,
} from "./blockedChatTrigger";

export interface BlockedChatProject {
  workdir_hash: string;
  path: string;
  name: string;
}

export interface BlockedChatInvestigatorDeps {
  projects: {
    getConnection(): ReturnType<ProjectService["getConnection"]>;
    trackedProjects(): readonly BlockedChatProject[];
    onChanged(listener: () => void): () => void;
  };
  client: Pick<CanopyClient, "listGraphs">;
  chatService: Pick<ChatService, "createChat" | "sendUserMessage">;
  contextChat: {
    setScope(scope: ChatScope | undefined): void;
    show(): Promise<void>;
  };
  logger: Pick<Logger, "info" | "warn" | "error" | "debug">;
  /** Read `canopy.autoInvestigateBlockers` (default true). */
  isEnabled: () => boolean;
  /** FEAT-53 native notify; injected so unit tests stay vscode-free. */
  notify: {
    info(message: string): void;
    warn(message: string): void;
  };
}

/**
 * Host glue: on projects.onChanged, listGraphs per tracked project and open
 * Project Chat on rising blocked edges. No second poller.
 */
export class BlockedChatInvestigator implements DisposableLike {
  private readonly prevByProject = new Map<string, Map<string, boolean>>();
  private readonly firedKeys = new Set<string>();
  private readonly failNotified = new Set<string>();
  private readonly unsub: () => void;
  private readonly notify: BlockedChatInvestigatorDeps["notify"];
  private readonly isEnabled: () => boolean;
  private refreshInFlight: Promise<void> | undefined;
  private pendingRescan = false;
  private disposed = false;

  constructor(private readonly deps: BlockedChatInvestigatorDeps) {
    this.notify = deps.notify;
    this.isEnabled = deps.isEnabled;
    this.unsub = deps.projects.onChanged(() => {
      void this.onProjectsChanged();
    });
  }

  dispose(): void {
    this.disposed = true;
    this.unsub();
  }

  /** Exposed for tests. */
  async pollOnce(): Promise<void> {
    await this.onProjectsChanged();
  }

  private async onProjectsChanged(): Promise<void> {
    if (this.disposed) return;
    if (this.deps.projects.getConnection() !== "connected") return;
    if (this.refreshInFlight) {
      this.pendingRescan = true;
      return;
    }
    this.refreshInFlight = this.scanAllProjects().finally(() => {
      this.refreshInFlight = undefined;
    });
    await this.refreshInFlight;
    if (this.pendingRescan && !this.disposed) {
      this.pendingRescan = false;
      await this.onProjectsChanged();
    }
  }

  private async scanAllProjects(): Promise<void> {
    const enabled = this.isEnabled();
    const projects = this.deps.projects.trackedProjects();
    await Promise.allSettled(
      projects.map((project) => this.scanProject(project, enabled)),
    );
  }

  private async scanProject(
    project: { workdir_hash: string; path: string; name: string },
    enabled: boolean,
  ): Promise<void> {
    const projectHash = project.workdir_hash;
    let graphs: CanopyGraphRecord[];
    try {
      graphs = await this.deps.client.listGraphs(project.path);
    } catch (err) {
      this.deps.logger.debug(
        `Blocked-chat listGraphs failed for ${projectHash}`,
        err instanceof Error ? err.message : String(err),
      );
      return;
    }

    let prev = this.prevByProject.get(projectHash);
    if (!prev) {
      prev = new Map();
      this.prevByProject.set(projectHash, prev);
    }

    const inputs: BlockedGraphInput[] = graphs
      .filter((g) => g.id && !g.archived)
      .filter((g) => workdirMatches(g.workdir, project.path))
      .map((g) => ({
        id: g.id,
        name: g.name,
        blocked: Boolean(g.blocked),
        blocker: g.blocker,
        currentNode: g.current_node,
        currentSpec: g.current_spec,
        queueId: g.queue?.id,
        queueName: g.queue?.name,
      }));

    const edges = detectBlockedTransitions(
      projectHash,
      inputs,
      prev,
      this.firedKeys,
    );
    // Drop failure-toast dedup when the graph unblocked (fired key cleared).
    for (const key of [...this.failNotified]) {
      if (!this.firedKeys.has(key)) {
        this.failNotified.delete(key);
      }
    }

    if (!enabled || edges.length === 0) {
      return;
    }

    for (const edge of edges) {
      await this.openInvestigation(project, edge);
    }
  }

  private async openInvestigation(
    project: { workdir_hash: string; path: string; name: string },
    edge: BlockedRisingEdge,
  ): Promise<void> {
    const { graph, dedupKey } = edge;
    const graphName = graph.name || graph.id;
    try {
      const scope: ChatScope = {
        kind: "context",
        contextId: project.workdir_hash,
        label: project.name,
      };
      this.deps.contextChat.setScope(scope);
      const title = blockedTabTitle(graphName);
      const chatScope = this.deps.chatService.createChat(scope, { title });
      const prompt = buildInvestigatePrompt({
        graphName,
        graphId: graph.id,
        workdir: project.path,
        queueName: graph.queueName,
        queueId: graph.queueId,
        currentSpec: graph.currentSpec,
        currentNode: graph.currentNode,
        blocker: graph.blocker,
      });
      // Kick off without awaiting the full assistant turn so the poll loop stays responsive.
      void this.deps.chatService.sendUserMessage(chatScope, prompt).catch((err) => {
        this.handleOpenFailure(dedupKey, graphName, err);
      });
      await this.deps.contextChat.show();
      this.notify.info(
        `Blocked: ${graphName} — investigating in Project Chat`,
      );
      this.deps.logger.info(
        `Opened blocked-graph investigation for ${graph.id} (${graphName})`,
      );
    } catch (err) {
      this.handleOpenFailure(dedupKey, graphName, err);
    }
  }

  private handleOpenFailure(
    dedupKey: string,
    graphName: string,
    err: unknown,
  ): void {
    const message = err instanceof Error ? err.message : String(err);
    this.deps.logger.warn(
      `Failed to open blocked-graph investigation for ${graphName}`,
      message,
    );
    if (this.failNotified.has(dedupKey)) return;
    this.failNotified.add(dedupKey);
    this.notify.warn(
      `Blocked: ${graphName} — failed to open Project Chat (${message})`,
    );
  }
}

interface DisposableLike {
  dispose(): void;
}

/** listGraphs(workdir) already scopes; still ignore clear mismatches. */
function workdirMatches(
  graphWorkdir: string | null | undefined,
  projectPath: string,
): boolean {
  if (graphWorkdir == null || graphWorkdir === "") return true;
  return normalizePath(graphWorkdir) === normalizePath(projectPath);
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}
