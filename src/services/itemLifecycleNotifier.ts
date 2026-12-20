import type { Logger } from "../output/logger";
import type {
  CanopyClient,
  CanopyGraphRecord,
  CanopyQueueRecord,
} from "./canopyClient";
import type { ProjectService } from "./projectService";
import { specBelongsToProject } from "./projectService";
import {
  createEmptyPrior,
  detectItemLifecycleTransitions,
  type LifecycleEdge,
  type LifecycleGraph,
  type LifecycleSnapshot,
  type ProjectLifecyclePrior,
} from "./itemLifecycleNotify";
import {
  pairGraphQueue,
  usableProjectLocalBind,
  type QueueClaimContext,
} from "./projectQueueIdentity";

export interface LifecycleNotifierProject {
  workdir_hash: string;
  path: string;
  name: string;
}

export interface ItemLifecycleNotifierDeps {
  projects: {
    getConnection(): ReturnType<ProjectService["getConnection"]>;
    trackedProjects(): readonly LifecycleNotifierProject[];
    onChanged(listener: () => void): () => void;
  };
  client: Pick<
    CanopyClient,
    "listGraphs" | "listQueues" | "listAllSpecs" | "listQueueMembers"
  >;
  /** Queue visibility prefs matching ProjectOverviewService (optedIn − hidden). */
  getQueuePrefs: (projectHash: string) => {
    optedIn: readonly string[];
    hidden: readonly string[];
  };
  /** Read `canopy.autoInvestigateBlockers` (default true). */
  isAutoInvestigateEnabled: () => boolean;
  /** FEAT-53 native notify; injected so unit tests stay vscode-free. */
  notify: {
    info(message: string): void;
    warn(message: string): void;
  };
  logger: Pick<Logger, "info" | "warn" | "error" | "debug">;
}

/**
 * Host glue: on projects.onChanged, scan tracked projects for queue-item
 * Working / Blocked / Done rising edges and toast via FEAT-53 notify.
 */
export class ItemLifecycleNotifier implements DisposableLike {
  private readonly priorByProject = new Map<string, ProjectLifecyclePrior>();
  private readonly firedKeys = new Set<string>();
  private readonly unsub: () => void;
  private refreshInFlight: Promise<void> | undefined;
  private pendingRescan = false;
  private disposed = false;

  constructor(private readonly deps: ItemLifecycleNotifierDeps) {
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
    const autoInvestigate = this.deps.isAutoInvestigateEnabled();
    const projects = this.deps.projects.trackedProjects();
    await Promise.allSettled(
      projects.map((project) => this.scanProject(project, autoInvestigate)),
    );
  }

  private async scanProject(
    project: LifecycleNotifierProject,
    autoInvestigateEnabled: boolean,
  ): Promise<void> {
    const projectHash = project.workdir_hash;
    let snapshot: LifecycleSnapshot;
    try {
      snapshot = await this.fetchSnapshot(project);
    } catch (err) {
      this.deps.logger.debug(
        `Item-lifecycle scan failed for ${projectHash}`,
        err instanceof Error ? err.message : String(err),
      );
      // Leave prior unchanged so a transient error does not re-seed as cold start.
      return;
    }

    let prior = this.priorByProject.get(projectHash);
    if (!prior) {
      prior = createEmptyPrior();
      this.priorByProject.set(projectHash, prior);
    }

    const edges = detectItemLifecycleTransitions(
      projectHash,
      snapshot,
      prior,
      this.firedKeys,
      { autoInvestigateEnabled },
    );

    for (const edge of edges) {
      this.emit(edge);
    }
  }

  private emit(edge: LifecycleEdge): void {
    const message = messageFor(edge);
    if (edge.kind === "blocked") {
      this.deps.notify.warn(message);
    } else {
      this.deps.notify.info(message);
    }
  }

  private async fetchSnapshot(
    project: LifecycleNotifierProject,
  ): Promise<LifecycleSnapshot> {
    const [graphs, queues, allSpecs, allGraphs] = await Promise.all([
      this.deps.client.listGraphs(project.path),
      this.deps.client.listQueues(),
      this.deps.client.listAllSpecs(),
      this.deps.client.listGraphs(),
    ]);

    const prefs = this.deps.getQueuePrefs(project.workdir_hash);
    const claimContext: QueueClaimContext = {
      projectHash: project.workdir_hash,
      projectPath: project.path,
      queues,
      allGraphs,
      scopedGraphIds: new Set(graphs.map(g => g.id).filter(Boolean)),
      tracked: this.deps.projects.trackedProjects(),
      optedInFor: (hash) => this.deps.getQueuePrefs(hash).optedIn,
      hiddenFor: (hash) => this.deps.getQueuePrefs(hash).hidden,
    };
    const { lifecycleGraphs, visibleQueueIds } = resolveVisibleQueues(
      graphs,
      queues,
      prefs,
      project.path,
      claimContext,
    );

    const projectGraphIds = new Set(
      lifecycleGraphs.map((g) => g.id).filter(Boolean),
    );
    const specs = allSpecs
      .filter((spec) =>
        specBelongsToProject(spec, project.path, projectGraphIds),
      )
      .map((spec) => ({
        id: spec.id,
        code: spec.code,
        name: spec.name,
        status: spec.status,
      }));

    const membersByQueue = new Map<
      string,
      Awaited<ReturnType<CanopyClient["listQueueMembers"]>>
    >();
    const targets = [...visibleQueueIds];
    await Promise.all(
      Array.from({ length: Math.min(4, targets.length) }, async () => {
        for (let id = targets.pop(); id; id = targets.pop()) {
          try {
            const rows = await this.deps.client.listQueueMembers(id);
            membersByQueue.set(id, rows);
          } catch (err) {
            this.deps.logger.debug(
              `Item-lifecycle listQueueMembers failed for ${id}`,
              err instanceof Error ? err.message : String(err),
            );
          }
        }
      }),
    );

    return {
      graphs: lifecycleGraphs,
      specs,
      membersByQueue,
    };
  }
}

export function messageFor(edge: LifecycleEdge): string {
  switch (edge.kind) {
    case "working":
      return `Working: ${edge.featureLabel}`;
    case "blocked":
      return `Blocked: ${edge.featureLabel}`;
    case "done":
      return `Done: ${edge.featureLabel}`;
  }
}

/**
 * Graph↔queue bindings + optedIn + usable binds − hidden (same visibility as overview).
 * Busy graphs pair to a usable daemon bind; idle graphs keep FIX-33 same-named preference.
 */
export function resolveVisibleQueues(
  graphs: readonly CanopyGraphRecord[],
  queues: readonly CanopyQueueRecord[],
  prefs: { optedIn: readonly string[]; hidden: readonly string[] },
  projectPath: string,
  claimContext: QueueClaimContext,
): { lifecycleGraphs: LifecycleGraph[]; visibleQueueIds: Set<string> } {
  const lifecycleGraphs: LifecycleGraph[] = graphs
    .filter((g) => g.id && !g.archived)
    .filter((g) => workdirMatches(g.workdir, projectPath))
    .map((g) => ({
      id: g.id,
      name: g.name,
      status: g.status,
      blocked: Boolean(g.blocked),
      queueId: g.queue?.id,
      currentSpec: g.current_spec,
    }));

  const bindings = new Map<string, string>();
  const usableBindIds = new Set<string>();
  for (const graph of lifecycleGraphs) {
    const record = graphs.find(g => g.id === graph.id);
    const usable = usableProjectLocalBind(claimContext, { queueId: graph.queueId ?? undefined });
    if (usable) usableBindIds.add(usable.id);
    const paired = pairGraphQueue(claimContext, {
      name: graph.name,
      queueId: graph.queueId ?? undefined,
      queueName: record?.queue?.name,
      status: graph.status,
      blocked: graph.blocked,
    });
    if (!paired.queueId) {
      graph.queueId = undefined;
      continue;
    }
    graph.queueId = paired.queueId;
    bindings.set(paired.queueId, graph.name);
  }

  const visible = new Set<string>([...bindings.keys(), ...prefs.optedIn, ...usableBindIds]);
  for (const id of prefs.hidden) visible.delete(id);
  // Only keep ids that still exist as daemon queues.
  for (const id of [...visible]) {
    if (!queues.some((q) => q.id === id)) visible.delete(id);
  }

  return { lifecycleGraphs, visibleQueueIds: visible };
}

interface DisposableLike {
  dispose(): void;
}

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
