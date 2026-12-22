import { withDaemonWrites } from "./daemonWrite";
import {
  selectedQueue,
  hideQueueBlockReason,
  type ProjectQueueRequest,
  isTerminalSpec,
  queueProcessor,
  processorBusy,
  isAwaitingApprovalGraphStatus,
  liveStep,
  type QueueRequest,
  PROJECT_HIDDEN_QUEUE_REASON,
} from "@shared/protocol";
import { applyQueueChange } from "./queueMembershipService";
import type {
  GraphPendingApproval,
  ProjectOverviewActivity,
  ProjectOverviewGraph,
  ProjectOverviewQueue,
  ProjectOverviewSignal,
  ProjectOverviewSnapshot,
  ProjectOverviewSpec,
  ProjectOverviewStatus,
} from "@shared/protocol";
import type { CanopyClient, CanopyGraphDetail } from "./canopyClient";
import { clean } from "./conversation/sanitize";
import type { Logger } from "../output/logger";
import type { ProjectService } from "./projectService";
import { accumulateSpecCounts, emptyCounts } from "./specCounts";
import { specBelongsToProject } from "./projectService";
import {
  CANOPY_EXT_EXTRA_VISIBLE_QUEUE_ID,
  CANOPY_EXT_PROJECT_HASH,
  exclusiveSameNamedQueues,
  graphMatchesProject,
  hiddenProjectLocalBind,
  isBusyPairingGraph,
  pairGraphQueue,
  usableProjectLocalBind,
  type QueueClaimContext,
  type QueueIdentityGraph,
} from "./projectQueueIdentity";

interface QueuePrefs {
  selected?: string;
  optedIn: string[];
  hidden: string[];
}

const DUPLICATE_QUEUE_NAME_REASON = (name: string) =>
  `Multiple queues named "${name}". Rename or remove duplicates before adding.`;

function mappedPendingApproval(pending?: GraphPendingApproval): GraphPendingApproval | undefined {
  if (!pending) return undefined;
  return {
    ...pending,
    prompt: typeof pending.prompt === "string" ? clean(pending.prompt) : undefined,
  };
}

export class ProjectOverviewService {
  private readonly preferences = new Map<string, QueuePrefs>();
  private readonly graphQueueLocks = new Map<string, Promise<void>>();

  private prefs(hash: string): QueuePrefs {
    return this.preferences.get(hash) ?? this.state?.get<QueuePrefs>("ops.queues." + hash)
      ?? { optedIn: [], hidden: [] };
  }

  /** Read-only queue visibility prefs for FEAT-69 lifecycle scans. */
  queuePrefs(projectHash: string): { optedIn: readonly string[]; hidden: readonly string[] } {
    const prefs = this.prefs(projectHash);
    return { optedIn: prefs.optedIn, hidden: prefs.hidden };
  }

  private async save(hash: string, prefs: QueuePrefs) {
    this.preferences.set(hash, prefs);
    await this.state?.update("ops.queues." + hash, prefs);
  }

  /**
   * Gather daemon queues, unfiltered graphs, tracked projects, and per-hash
   * prefs so same-named identity is scoped to one project.
   */
  async queueClaimContext(
    projectHash: string,
    scopedGraphs?: readonly { id: string }[],
  ): Promise<QueueClaimContext> {
    const project = this.projects.getProject(projectHash);
    if (!project) throw new Error("Project unavailable");
    const [queues, allGraphs, scoped] = await Promise.all([
      this.client.listQueues(),
      this.client.listGraphs(),
      scopedGraphs ? Promise.resolve(scopedGraphs) : this.client.listGraphs(project.path),
    ]);
    return {
      projectHash,
      projectPath: project.path,
      queues,
      allGraphs,
      scopedGraphIds: new Set(scoped.map(graph => graph.id).filter(Boolean)),
      tracked: this.projects.trackedProjects(),
      optedInFor: (hash) => this.queuePrefs(hash).optedIn,
      hiddenFor: (hash) => this.queuePrefs(hash).hidden,
    };
  }

  /**
   * Serialize exclusive same-named queue writes for one project so ensure
   * and first-use resolve cannot create two queues for the same graph name.
   */
  private async withGraphQueueLock<T>(projectHash: string, work: () => Promise<T>): Promise<T> {
    const previous = this.graphQueueLocks.get(projectHash) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => held, () => held);
    this.graphQueueLocks.set(projectHash, tail);
    await previous.then(() => undefined, () => undefined);
    try {
      return await work();
    } finally {
      release();
      if (this.graphQueueLocks.get(projectHash) === tail) {
        this.graphQueueLocks.delete(projectHash);
      }
    }
  }

  private requireConnectedProject(projectHash: string) {
    const project = this.projects.getProject(projectHash);
    if (!project || this.projects.getConnection() !== "connected") {
      throw new Error("Project unavailable");
    }
    return project;
  }

  /**
   * Resolve the unique exclusive daemon queue for `(project, graph.name)`,
   * creating and opting it in on first use. `getOverview` must never call
   * this. Overview load/refresh uses `ensureGraphQueues` before the snapshot.
   */
  async resolveOrCreateSameNamedQueue(
    projectHash: string,
    graph: { id: string; name: string },
  ): Promise<{ queueId: string }> {
    return this.withGraphQueueLock(projectHash, async () => {
      this.requireConnectedProject(projectHash);
      const ctx = await this.queueClaimContext(projectHash);
      const resolved = await this.resolveExclusiveFromContext(projectHash, graph.name, ctx, graph.id);
      return { queueId: resolved.queueId };
    });
  }

  /**
   * Create or restore the exclusive same-named queue for every non-archived
   * graph in a connected project. Idempotent. Does not enqueue or start graphs.
   */
  async ensureGraphQueues(projectHash: string): Promise<void> {
    await this.withGraphQueueLock(projectHash, async () => {
      const project = this.requireConnectedProject(projectHash);
      const scoped = await this.client.listGraphs(project.path);
      let ctx = await this.queueClaimContext(projectHash, scoped);
      const names = [...new Set(
        scoped
          .filter((graph) => !graph.archived)
          .map((graph) => graph.name.trim())
          .filter(Boolean),
      )];
      let firstError: Error | undefined;
      for (const name of names) {
        try {
          const resolved = await this.resolveExclusiveFromContext(projectHash, name, ctx);
          ctx = resolved.ctx;
        } catch (error) {
          firstError ??= error instanceof Error ? error : new Error(String(error));
        }
      }
      if (firstError) throw firstError;
    });
  }

  private graphsForName(
    ctx: QueueClaimContext,
    name: string,
    graphId?: string,
  ): QueueIdentityGraph[] {
    const project = { workdir_hash: ctx.projectHash, path: ctx.projectPath };
    return ctx.allGraphs.filter((graph) => {
      if (graph.archived) return false;
      if (graphId && graph.id !== graphId) return false;
      if (!graphId && graph.name.trim() !== name) return false;
      return graphMatchesProject(graph, project, ctx.scopedGraphIds);
    });
  }

  private async optInQueue(projectHash: string, queueId: string): Promise<void> {
    const prefs = this.prefs(projectHash);
    if (prefs.optedIn.includes(queueId)) return;
    await this.save(projectHash, {
      ...prefs,
      optedIn: [...prefs.optedIn, queueId],
    });
  }

  /**
   * Bind-first `(project, graph)` queue: adopt a usable daemon bind, refuse a
   * hidden bind when no exclusive same-named queue exists, otherwise reuse,
   * refuse hidden/duplicates, or create, re-list, and opt in.
   */
  private async resolveExclusiveFromContext(
    projectHash: string,
    name: string,
    ctx: QueueClaimContext,
    graphId?: string,
  ): Promise<{ queueId: string; ctx: QueueClaimContext }> {
    const named = this.graphsForName(ctx, name, graphId);
    const usableIds: string[] = [];
    let hiddenBind = false;
    for (const graph of named) {
      const usable = usableProjectLocalBind(ctx, graph);
      if (usable && !usableIds.includes(usable.id)) usableIds.push(usable.id);
      if (hiddenProjectLocalBind(ctx, graph)) hiddenBind = true;
    }
    if (usableIds.length > 0) {
      for (const queueId of usableIds) {
        await this.optInQueue(projectHash, queueId);
      }
      return { queueId: usableIds[0], ctx };
    }
    const matches = exclusiveSameNamedQueues(ctx, name);
    if (hiddenBind && matches.length === 0) {
      throw new Error(PROJECT_HIDDEN_QUEUE_REASON);
    }
    if (matches.length > 1) {
      throw new Error(DUPLICATE_QUEUE_NAME_REASON(name));
    }
    if (matches.length === 1) {
      const queueId = matches[0].id;
      const prefs = this.prefs(projectHash);
      if (prefs.hidden.includes(queueId)) {
        throw new Error(PROJECT_HIDDEN_QUEUE_REASON);
      }
      if (!prefs.optedIn.includes(queueId)) {
        await this.save(projectHash, {
          ...prefs,
          optedIn: [...prefs.optedIn, queueId],
        });
      }
      return { queueId, ctx };
    }
    const createdId = await this.client.createQueue(name);
    const queues = await this.client.listQueues();
    const next = { ...ctx, queues };
    const after = exclusiveSameNamedQueues(next, name);
    if (after.length > 1) {
      throw new Error(DUPLICATE_QUEUE_NAME_REASON(name));
    }
    if (after.length === 1) {
      const queueId = after[0].id;
      const prefs = this.prefs(projectHash);
      if (prefs.hidden.includes(queueId)) {
        throw new Error(PROJECT_HIDDEN_QUEUE_REASON);
      }
      if (!prefs.optedIn.includes(queueId)) {
        await this.save(projectHash, {
          ...prefs,
          optedIn: [...prefs.optedIn, queueId],
        });
      }
      return { queueId, ctx: next };
    }
    const prefs = this.prefs(projectHash);
    await this.save(projectHash, {
      ...prefs,
      selected: createdId,
      optedIn: [...new Set([...prefs.optedIn, createdId])],
    });
    return { queueId: createdId, ctx: next };
  }

  async manageProjectQueue(request: ProjectQueueRequest) {
    const hash = request.projectHash;
    if (!this.projects.getProject(hash) || this.projects.getConnection() !== "connected")
      throw new Error("Project unavailable");
    if (request.action === "create") {
      const name = request.name.trim();
      if (!name) throw new Error("Enter a queue name.");
      return withDaemonWrites(this.projects, async committed => {
        const selected = await this.client.createQueue(name);
        committed();
        const prefs = this.prefs(hash);
        await this.save(hash, { ...prefs, selected, optedIn: [...prefs.optedIn, selected] });
      });
    }
    const id = request.queueId;
    if (request.action === "show") {
      const queues = await this.client.listQueues();
      const prefs = this.prefs(hash);
      if (!prefs.hidden.includes(id) || !queues.some(queue => queue.id === id))
        throw new Error("Queue unavailable. Refresh and try again.");
      return this.save(hash, {
        selected: id,
        hidden: prefs.hidden.filter(hidden => hidden !== id),
        optedIn: [...new Set([...prefs.optedIn, id])],
      });
    }
    // Validate the destination before saving it. A failed switch leaves the current tab intact.
    const snapshot = await this.getOverview(hash, id);
    if (!snapshot || snapshot.queueError || !snapshot.queues.some(q => q.id === id))
      throw new Error("Queue unavailable. Refresh and try again.");
    const prefs = this.prefs(hash);
    if (request.action === "select") {
      await this.save(hash, { ...prefs, selected: id });
      return;
    }
    if (request.action !== "hide") throw new Error("Queue changed");
    const reason = hideQueueBlockReason(snapshot);
    if (reason) throw new Error(reason);
    await this.save(hash, { ...prefs, hidden: [...prefs.hidden, id],
      selected: snapshot.queues.find(q => q.id !== id && q.id === prefs.selected)?.id
        ?? snapshot.queues.find(q => q.id !== id)?.id });
  }

  constructor(
    private readonly client: CanopyClient,
    private readonly projects: ProjectService,
    private readonly logger: Logger,
    private readonly state?: import("vscode").Memento,
  ) {}

  async removeFinished(queueId: string, specId: string): Promise<void> {
    await this.client.queueRemoveSpec(queueId, specId);
    await this.projects.refreshAfterWrite();
  }

  async changeQueue(change: QueueRequest): Promise<string | undefined> {
    return withDaemonWrites(this.projects, committed => this.applyChange(change, committed));
  }

  private async applyChange(change: QueueRequest, committed: () => void): Promise<string | undefined> {
    let request = change;
    if (change.action === "add" && change.graphId) {
      const preview = await this.getOverview(change.projectHash);
      if (!preview) throw new Error("Project unavailable");
      const target = preview.graphs.find(item => item.id === change.graphId);
      if (!target) throw new Error("Graph unavailable. Refresh and try again.");
      const before = await this.client.listQueues();
      const { queueId } = await this.resolveOrCreateSameNamedQueue(change.projectHash, target);
      if (!before.some(queue => queue.id === queueId)) committed();
      request = { ...change, queueId };
    }
    const queueId = request.queueId;
    const append = request.action === "add" && request.beforeSpecId === null;
    const snapshot = await this.getOverview(request.projectHash, append ? queueId : undefined);
    if (append && snapshot?.selectedQueueId !== queueId) {
      throw new Error("Queue unavailable. Refresh and try again.");
    }
    if (!snapshot) throw new Error("Project unavailable");
    if (request.action === "add" || request.action === "move" || request.action === "remove") {
      await applyQueueChange(this.client, snapshot, request, committed);
      return queueId;
    }
    const graph = queueProcessor(snapshot, "preferredId" in request ? request.preferredId : undefined);
    if (snapshot.queueError || snapshot.projectHash !== request.projectHash || snapshot.status === "offline" ||
        selectedQueue(snapshot)?.id !== request.queueId || !graph || graph.id !== request.graphId ||
        isAwaitingApprovalGraphStatus(graph.status) ||
        processorBusy(graph) !== (request.action === "stop")) {
      throw new Error("Queue graph changed or unavailable. Refresh and try again.");
    }
    if (request.action === "start") {
      const needsReset = /^(completed|failed)$/i.test(graph.status);
      if (needsReset) {
        try {
          await this.client.graphControlReset(graph.id);
          committed();
        } catch (error) {
          throw new Error(`Queue reset failed. ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      try {
        await this.client.graphControlRun(graph.id, { queueId: request.queueId });
      } catch (error) {
        if (!needsReset) throw error;
        throw new Error(`Queue reset succeeded but run failed. ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      await this.client.graphControlPause(graph.id);
    }
    committed();
    return queueId;
  }

  async getOverview(projectHash: string, requestedId?: string): Promise<ProjectOverviewSnapshot | undefined> {
    const project = this.projects.getProject(projectHash);
    if (!project) {
      return undefined;
    }

    const connected = this.projects.getConnection() === "connected";
    const daemon = this.projects.getDaemonStatus();
    const daemonLabel = connected
      ? [
          "connected",
          daemon?.version ? `canopy ${daemon.version}` : undefined,
          daemon?.local === false && daemon.host
            ? daemon.host
            : daemon?.port
              ? `:${daemon.port}`
              : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
      : `offline${this.projects.getConnectionError() ? ` — ${this.projects.getConnectionError()}` : ""}`;

    if (!connected) {
      return {
        projectHash: project.workdir_hash,
        name: project.name,
        path: project.path,
        status: "offline",
        daemonLabel,
        callout:
          "Daemon offline — start with `canopy daemon start` to load live overview data.",
        counts: emptyCounts(),
        specs: [],
        specsByScope: [],
        graphs: [],
        queues: [],
        hiddenQueues: [],
        activity: [],
        signalsUnavailable: true,
        signals: [],
        updatedAt: Date.now(),
      };
    }

    const prefs = this.prefs(projectHash);
    const [specsResult, graphsResult, queuesResult, contextResult, allGraphsResult] =
      await Promise.allSettled([
        this.client.listAllSpecs(),
        this.client.listGraphs(project.path),
        this.client.listQueues(),
        this.client.getProjectContext(project.workdir_hash),
        this.client.listGraphs(),
      ]);

    const allSpecs =
      specsResult.status === "fulfilled" ? specsResult.value : [];
    const graphs =
      graphsResult.status === "fulfilled" ? graphsResult.value : [];
    const queues =
      queuesResult.status === "fulfilled" ? queuesResult.value : [];
    const allGraphs =
      allGraphsResult.status === "fulfilled" ? allGraphsResult.value : graphs;
    const context =
      contextResult.status === "fulfilled"
        ? contextResult.value
        : { activity: [], project_knowledge: [] };

    for (const result of [specsResult, graphsResult, queuesResult, contextResult, allGraphsResult]) {
      if (result.status === "rejected") {
        this.logger.debug(
          "Overview partial fetch failed",
          result.reason instanceof Error
            ? result.reason.message
            : String(result.reason),
        );
      }
    }

    const projectGraphIds = new Set(
      graphs.map((g) => g.id).filter(Boolean),
    );
    const graphNameById = new Map(graphs.map((g) => [g.id, g.name]));

    const projectSpecs = allSpecs.filter((spec) =>
      specBelongsToProject(spec, project.path, projectGraphIds),
    );

    const counts = emptyCounts();
    for (const spec of projectSpecs) {
      accumulateSpecCounts(counts, spec.status);
    }

    const scopeMap = new Map<string, number>();
    for (const spec of projectSpecs) {
      const scope = spec.scope?.trim() || "unscoped";
      scopeMap.set(scope, (scopeMap.get(scope) ?? 0) + 1);
    }
    const specsByScope = [...scopeMap.entries()]
      .map(([scope, count]) => ({ scope, count }))
      .sort((a, b) => b.count - a.count || a.scope.localeCompare(b.scope));

    const specs: ProjectOverviewSpec[] = projectSpecs
      .map((spec) => ({
        id: spec.id,
        code: spec.code ?? undefined,
        name: spec.name,
        scope: spec.scope ?? undefined,
        status: spec.status,
        graphId: spec.graph_id ?? undefined,
        graphName: spec.graph_id
          ? graphNameById.get(spec.graph_id)
          : undefined,
      }))
      .sort((a, b) => (a.code ?? a.name).localeCompare(b.code ?? b.name));

    const overviewGraphs: ProjectOverviewGraph[] = graphs
      .filter((g) => !g.archived)
      .map((g) => ({
        id: g.id,
        name: g.name,
        status: g.status,
        queueId: g.queue?.id,
        queueName: g.queue?.name,
        currentNode: g.current_node ?? undefined,
        currentSpec: g.current_spec ?? undefined,
        blocked: Boolean(g.blocked),
        blocker: g.blocker ?? undefined,
        createdAt: formatCreatedAt(g.created_at),
        pendingApproval: mappedPendingApproval(g.pendingApproval),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const bindings = new Map<string, string>();
    let queueError = graphsResult.status === "rejected" || queuesResult.status === "rejected"
      ? "Queue bindings unavailable" : undefined;
    const claimContext: QueueClaimContext = {
      projectHash,
      projectPath: project.path,
      queues,
      allGraphs,
      scopedGraphIds: new Set(graphs.map(g => g.id).filter(Boolean)),
      tracked: this.projects.trackedProjects(),
      optedInFor: (hash) => this.queuePrefs(hash).optedIn,
      hiddenFor: (hash) => this.queuePrefs(hash).hidden,
    };
    const usableBindIds = new Set<string>();
    for (const graph of graphs) {
      if (graph.archived) continue;
      const usable = usableProjectLocalBind(claimContext, { queueId: graph.queue?.id });
      if (usable) usableBindIds.add(usable.id);
    }
    for (const graph of overviewGraphs) {
      const paired = pairGraphQueue(claimContext, {
        name: graph.name,
        queueId: graph.queueId,
        queueName: graph.queueName,
        status: graph.status,
        blocked: graph.blocked,
      });
      if (paired.cannotIdentify) {
        queueError = "Cannot identify the current queue";
        continue;
      }
      if (!paired.queueId) {
        graph.queueId = undefined;
        graph.queueName = undefined;
        graph.queueIdInferred = undefined;
        continue;
      }
      if (paired.queueIdInferred) graph.queueIdInferred = true;
      else graph.queueIdInferred = undefined;
      graph.queueId = paired.queueId;
      graph.queueName = paired.queueName;
      bindings.set(paired.queueId, graph.name);
    }
    const visible = new Set([...bindings.keys(), ...prefs.optedIn, ...usableBindIds]);
    if (project.workdir_hash === CANOPY_EXT_PROJECT_HASH) visible.add(CANOPY_EXT_EXTRA_VISIBLE_QUEUE_ID);
    for (const id of prefs.hidden) visible.delete(id);
    const overviewQueues: ProjectOverviewQueue[] = queues
      .filter(q => visible.has(q.id))
      .map(q => ({ id: q.id, name: q.name, graphName: bindings.get(q.id) }));
    let selectedQueueId = requestedId === undefined
      ? overviewQueues.find(q => q.id === prefs.selected)?.id ?? overviewQueues[0]?.id
      : overviewQueues.find(q => q.id === requestedId)?.id;
    const membersByQueue = new Map<string, ProjectOverviewSnapshot["members"]>();
    // Ordinary refresh: empty leftover same-named tab yields to a busy bind with unfinished members.
    if (
      requestedId === undefined &&
      !queueError &&
      selectedQueueId &&
      prefs.selected === selectedQueueId
    ) {
      const selectedQueue = overviewQueues.find(q => q.id === selectedQueueId);
      const busy = graphs.find((graph) =>
        !graph.archived &&
        graph.name === selectedQueue?.name &&
        isBusyPairingGraph({ status: graph.status, blocked: Boolean(graph.blocked) }),
      );
      const bind = busy ? usableProjectLocalBind(claimContext, { queueId: busy.queue?.id }) : undefined;
      if (bind && bind.id !== selectedQueueId && overviewQueues.some(q => q.id === bind.id)) {
        try {
          const leftoverRows = await this.client.listQueueMembers(selectedQueueId);
          const bindRows = await this.client.listQueueMembers(bind.id);
          membersByQueue.set(selectedQueueId, leftoverRows);
          membersByQueue.set(bind.id, bindRows);
          const leftoverUnfinished = leftoverRows.filter(member => !isTerminalSpec(member.status)).length;
          const bindUnfinished = bindRows.filter(member => !isTerminalSpec(member.status)).length;
          if (leftoverUnfinished === 0 && bindUnfinished > 0) {
            selectedQueueId = bind.id;
          }
        } catch {
          // Keep the current selected tab; selected membership is read below.
        }
      }
    }
    // A slower refresh must never overwrite a newer explicit selection.
    if (requestedId === undefined && !queueError && selectedQueueId !== prefs.selected && this.prefs(projectHash).selected === prefs.selected) {
      await this.save(projectHash, { ...prefs, selected: selectedQueueId });
    }
    let members: ProjectOverviewSnapshot["members"];
    if (!queueError && selectedQueueId) {
      try {
        members = membersByQueue.get(selectedQueueId) ?? await this.client.listQueueMembers(selectedQueueId);
      } catch (error) {
        queueError = "Cannot read queue. " + String(error);
      }
    }

    if (selectedQueueId) membersByQueue.set(selectedQueueId, members);
    const otherQueueMemberIds: Record<string, string[]> = Object.create(null);
    for (const [id, rows] of membersByQueue) {
      if (id !== selectedQueueId && rows) otherQueueMemberIds[id] = rows.map(member => member.id);
    }
    const destinations = new Set(overviewQueues.map(queue => queue.id));
    for (const graph of overviewGraphs) {
      if (graph.queueId && !graph.queueIdInferred && bindings.has(graph.queueId)) destinations.add(graph.queueId);
    }
    const targets = [...destinations].filter(id => id !== selectedQueueId && !membersByQueue.has(id));
    // Limit concurrent reads even on projects with many independent processors.
    await Promise.all(Array.from({ length: Math.min(4, targets.length) }, async () => {
      for (let id = targets.pop(); id; id = targets.pop()) {
        try {
          const rows = await this.client.listQueueMembers(id);
          membersByQueue.set(id, rows);
          otherQueueMemberIds[id] = rows.map(member => member.id);
        } catch {
          // Leave only this destination unavailable until the next refresh.
        }
      }
    }));

    const graphDetails = new Map<string, Promise<CanopyGraphDetail | undefined>>();
    const loadGraphDetail = (graphId: string) => {
      const cached = graphDetails.get(graphId);
      if (cached) return cached;
      const pending = Promise.resolve()
        .then(() => this.client.getGraph(graphId))
        .then(
          detail => detail,
          error => {
            this.logger.debug("Queue step unavailable", String(error));
            return undefined;
          },
        );
      graphDetails.set(graphId, pending);
      return pending;
    };
    const copyPendingApproval = (graph: ProjectOverviewGraph, detail?: CanopyGraphDetail) => {
      if (graph.pendingApproval || !isAwaitingApprovalGraphStatus(graph.status) || !detail) return;
      if (detail.id !== graph.id || (detail.workdir && detail.workdir !== project.path)) return;
      graph.pendingApproval = mappedPendingApproval(detail.pendingApproval);
    };

    const runningMember = members?.find(member => !isTerminalSpec(member.status));
    if (runningMember?.status === "running") {
      // The preferred processor is selected locally in the webview.
      await Promise.all(overviewGraphs.map(async graph => {
        const current = graph.currentNode?.trim();
        if (!current || graph.queueId !== selectedQueueId) return;
        graph.currentNodeName = null;
        const detail = await loadGraphDetail(graph.id);
        if (!detail || detail.id !== graph.id || (detail.workdir && detail.workdir !== project.path)) return;
        copyPendingApproval(graph, detail);
        const byId = detail.nodes.find(node => node.id === current);
        const matches = byId ? [byId] : detail.nodes.filter(node => node.name.trim() === current);
        const name = matches.length === 1 ? matches[0].name.trim() : "";
        if (name && !detail.nodes.some(node => node.id === name)) graph.currentNodeName = name;
        const specId = graph.currentSpec?.trim() || runningMember.id;
        // Live-set joining stays running-only. Name resolution above still runs for awaiting_approval.
        if (graph.status !== "running" || !specId) return;
        try {
          const page = await this.client.listGraphNodeRuns(graph.id, { specId, limit: 50 });
          const latest = new Map<string, string>();
          for (const run of page.runs) {
            if (!latest.has(run.node_id)) latest.set(run.node_id, run.status);
          }
          const live = detail.nodes
            .slice()
            .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
            .filter(node => liveStep(latest.get(node.id) ?? ""));
          if (live.length > 1) {
            const names = live.map(node => node.name.trim()).filter(Boolean);
            if (names.length > 1 && names.every(label => !detail.nodes.some(node => node.id === label))) {
              graph.currentNodeName = names.join(" · ");
            }
          }
        } catch (error) {
          this.logger.debug("Queue live steps unavailable", String(error));
        }
      }));
    }

    await Promise.all(overviewGraphs.map(async graph => {
      if (!isAwaitingApprovalGraphStatus(graph.status) || graph.pendingApproval) return;
      copyPendingApproval(graph, await loadGraphDetail(graph.id));
    }));

    const activity: ProjectOverviewActivity[] = [...context.activity]
      .sort((a, b) => activityTime(b.created_at) - activityTime(a.created_at))
      .slice(0, 10)
      .map((entry) => ({
        id: String(entry.id),
        when: formatActivityWhen(entry.created_at),
        source: entry.source ?? "canopy",
        message: entry.message,
        kind: entry.kind,
      }));

    const signals: ProjectOverviewSignal[] = context.project_knowledge
      .slice(0, 6)
      .map((node) => ({
        id: node.id,
        title: node.title,
        body: truncate(node.body, 220),
      }));

    const feedsOffline = specsResult.status === "rejected" && graphsResult.status === "rejected" &&
      queuesResult.status === "rejected" && contextResult.status === "rejected";
    const status = deriveStatus({
      connected: !feedsOffline,
      counts,
      graphs: overviewGraphs,
    });

    const snapshot: ProjectOverviewSnapshot = {
      projectHash: project.workdir_hash,
      name: project.name,
      path: project.path,
      status,
      daemonLabel: feedsOffline ? "offline" : daemonLabel,
      callout: buildCallout(status, counts, overviewGraphs),
      counts,
      specs,
      specsByScope,
      graphs: overviewGraphs,
      queues: overviewQueues,
      hiddenQueues: queues.filter(q => prefs.hidden.includes(q.id)).map(({ id, name }) => ({ id, name })),
      selectedQueueId,
      members,
      otherQueueMemberIds,
      queueError,
      specsUnavailable: specsResult.status === "rejected",
      graphsUnavailable: graphsResult.status === "rejected",
      activity,
      signalsUnavailable: contextResult.status === "rejected",
      signals,
      updatedAt: Date.now(),
    };
    for (const queue of overviewQueues) {
      const rows = membersByQueue.get(queue.id);
      if (rows !== undefined) {
        queue.activeCount = rows.filter(member => !isTerminalSpec(member.status)).length;
      }
      queue.hideBlockReason = hideQueueBlockReason({
        ...snapshot, selectedQueueId: queue.id, members: rows,
      });
    }
    return snapshot;
  }
}

export function deriveStatus(input: {
  connected: boolean;
  counts: { active: number; queued: number };
  graphs: Array<{ status: string; blocked: boolean }>;
}): ProjectOverviewStatus {
  if (!input.connected) {
    return "offline";
  }
  if (
    input.counts.active > 0 ||
    input.graphs.some((g) => g.status === "running" || g.blocked)
  ) {
    return "active";
  }
  if (
    input.counts.queued > 0 ||
    input.graphs.some((g) => g.status === "pending" || g.status === "paused")
  ) {
    return "queued";
  }
  return "idle";
}

function buildCallout(
  status: ProjectOverviewStatus,
  counts: { active: number; queued: number; done: number; total: number },
  graphs: Array<{ status: string; blocked: boolean; name: string; blocker?: string }>,
): string | undefined {
  const blocked = graphs.find((g) => g.blocked);
  if (blocked) {
    return `Graph ${blocked.name} is blocked${blocked.blocker ? `: ${blocked.blocker}` : "."}`;
  }
  if (status === "active") {
    return `${counts.active} spec(s) running.`;
  }
  if (status === "queued") {
    return `${counts.queued} spec(s) queued.`;
  }
  if (status === "idle") {
    return `Nothing is running. ${counts.done}/${counts.total || counts.done} specs done across ${graphs.length} graphs.`;
  }
  return undefined;
}

function activityTime(value: number | string | undefined): number {
  if (typeof value === "number") {
    return value > 1_000_000_000_000 ? value : value * 1000;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function formatActivityWhen(value: number | string | undefined): string {
  const ms = activityTime(value);
  if (!ms) {
    return "—";
  }
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCreatedAt(value: string | null | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    return value.slice(0, 10);
  }
  return new Date(ms).toISOString().slice(0, 10);
}

function truncate(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) {
    return normalized;
  }
  return `${normalized.slice(0, max - 1)}…`;
}
