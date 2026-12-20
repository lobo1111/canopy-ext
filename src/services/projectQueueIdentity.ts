/**
 * Project-local same-named queue identity (FIX-33).
 * A graph queue is (project, graph.name), never graph.name alone.
 * Pure: no vscode / daemon writes.
 */

export const CANOPY_EXT_PROJECT_HASH = "66a74fbd";
export const CANOPY_EXT_EXTRA_VISIBLE_QUEUE_ID = "19725fcf-72c5-4679-9c0a-7cd38531bc2f";

export interface QueueIdentityProject {
  workdir_hash: string;
  path: string;
}

export interface QueueIdentityGraph {
  id?: string;
  name: string;
  workdir?: string | null;
  archived?: boolean;
  queue?: { id?: string; name?: string } | null;
}

export interface QueueIdentityQueue {
  id: string;
  name: string;
}

export interface QueueClaimContext {
  projectHash: string;
  projectPath: string;
  queues: readonly QueueIdentityQueue[];
  /** Unfiltered `listGraphs()` result used for foreign binds. */
  allGraphs: readonly QueueIdentityGraph[];
  /** Graph ids from `listGraphs(P.path)`; empty workdir matches only these. */
  scopedGraphIds: ReadonlySet<string>;
  tracked: readonly QueueIdentityProject[];
  optedInFor: (hash: string) => readonly string[];
  /** Hidden queue ids for `hash`. Empty when the caller has no prefs. */
  hiddenFor: (hash: string) => readonly string[];
}

export interface GraphQueueRef {
  name: string;
  queueId?: string;
  queueName?: string;
  status?: string;
  blocked?: boolean;
}

export interface GraphQueuePairing {
  queueId?: string;
  queueName?: string;
  queueIdInferred?: boolean;
  cannotIdentify?: boolean;
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

export function graphMatchesProject(
  graph: QueueIdentityGraph,
  project: QueueIdentityProject,
  scopedGraphIds?: ReadonlySet<string>,
): boolean {
  const workdir = graph.workdir;
  if (workdir == null || workdir === "") {
    return Boolean(graph.id && scopedGraphIds?.has(graph.id));
  }
  return normalizePath(workdir) === normalizePath(project.path);
}

function graphBoundToQueue(graph: QueueIdentityGraph, queueId: string): boolean {
  return !graph.archived && graph.queue?.id === queueId;
}

export function queueBelongsToProject(
  ctx: QueueClaimContext,
  queueId: string,
): boolean {
  if (ctx.optedInFor(ctx.projectHash).includes(queueId)) return true;
  if (
    ctx.projectHash === CANOPY_EXT_PROJECT_HASH &&
    queueId === CANOPY_EXT_EXTRA_VISIBLE_QUEUE_ID
  ) {
    return true;
  }
  const project = { workdir_hash: ctx.projectHash, path: ctx.projectPath };
  return ctx.allGraphs.some(
    (graph) =>
      graphBoundToQueue(graph, queueId) &&
      graphMatchesProject(graph, project, ctx.scopedGraphIds),
  );
}

export function queueClaimedByProject(
  ctx: QueueClaimContext,
  queueId: string,
  project: QueueIdentityProject,
): boolean {
  if (ctx.optedInFor(project.workdir_hash).includes(queueId)) return true;
  const scoped =
    project.workdir_hash === ctx.projectHash ? ctx.scopedGraphIds : undefined;
  return ctx.allGraphs.some(
    (graph) =>
      graphBoundToQueue(graph, queueId) &&
      graphMatchesProject(graph, project, scoped),
  );
}

export function queueClaimedByOtherTrackedProject(
  ctx: QueueClaimContext,
  queueId: string,
): boolean {
  return ctx.tracked.some(
    (project) =>
      project.workdir_hash !== ctx.projectHash &&
      queueClaimedByProject(ctx, queueId, project),
  );
}

export function exclusiveSameNamedQueues(
  ctx: QueueClaimContext,
  name: string,
): QueueIdentityQueue[] {
  return ctx.queues.filter(
    (queue) =>
      queue.name === name &&
      queueBelongsToProject(ctx, queue.id) &&
      !queueClaimedByOtherTrackedProject(ctx, queue.id),
  );
}

export function daemonBindClaimedByOtherSameNamedGraph(
  ctx: QueueClaimContext,
  graphName: string,
  queueId: string,
): boolean {
  return ctx.tracked.some((project) => {
    if (project.workdir_hash === ctx.projectHash) return false;
    return ctx.allGraphs.some(
      (graph) =>
        !graph.archived &&
        graph.name === graphName &&
        graph.queue?.id === queueId &&
        graphMatchesProject(graph, project),
    );
  });
}

function hiddenIds(ctx: QueueClaimContext, hash = ctx.projectHash): readonly string[] {
  return ctx.hiddenFor?.(hash) ?? [];
}

function resolveDaemonBind(
  queues: readonly QueueIdentityQueue[],
  graph: GraphQueueRef,
): GraphQueuePairing {
  if (!graph.queueId && !graph.queueName) return {};
  const matches = queues.filter((queue) =>
    graph.queueId ? queue.id === graph.queueId : queue.name === graph.queueName,
  );
  if (matches.length !== 1 || !matches[0].id) {
    return { cannotIdentify: true };
  }
  return {
    queueId: matches[0].id,
    queueName: matches[0].name,
    queueIdInferred: !graph.queueId,
  };
}

/**
 * Busy for FIX-47 pairing: running, paused, blocked, awaiting_approval, or
 * `graph.blocked`. Do not reuse `isBusyGraphStatus` — that helper omits paused.
 * Missing status is idle so older callers keep FIX-33.
 */
export function isBusyPairingGraph(graph: { status?: string; blocked?: boolean }): boolean {
  if (graph.blocked) return true;
  const status = (graph.status ?? "").trim().toLowerCase();
  return status === "running" || status === "paused" || status === "blocked" ||
    status === "awaiting_approval";
}

/** Project-local bind that exists, belongs here, and is not claimed by another tracked project. */
export function projectLocalBindQueue(
  ctx: QueueClaimContext,
  queueId: string | undefined,
): QueueIdentityQueue | undefined {
  if (!queueId) return undefined;
  const queue = ctx.queues.find((row) => row.id === queueId);
  if (!queue) return undefined;
  if (!queueBelongsToProject(ctx, queueId)) return undefined;
  if (queueClaimedByOtherTrackedProject(ctx, queueId)) return undefined;
  return queue;
}

export function usableProjectLocalBind(
  ctx: QueueClaimContext,
  graph: { queueId?: string; queue?: { id?: string } | null },
): QueueIdentityQueue | undefined {
  const queue = projectLocalBindQueue(ctx, graph.queueId ?? graph.queue?.id);
  if (!queue) return undefined;
  if (hiddenIds(ctx).includes(queue.id)) return undefined;
  return queue;
}

export function hiddenProjectLocalBind(
  ctx: QueueClaimContext,
  graph: { queueId?: string; queue?: { id?: string } | null },
): QueueIdentityQueue | undefined {
  const queue = projectLocalBindQueue(ctx, graph.queueId ?? graph.queue?.id);
  if (!queue) return undefined;
  if (!hiddenIds(ctx).includes(queue.id)) return undefined;
  return queue;
}

/**
 * Pair a graph to this project's queue.
 * Busy graphs prefer a usable project-local daemon bind. Idle/completed keep
 * FIX-33: unique exclusive same-named queue, then the daemon bind unless
 * exclusive count is 0 and the bind is claimed by another tracked project's
 * same-named graph. Omitted status is idle.
 */
export function pairGraphQueue(
  ctx: QueueClaimContext,
  graph: GraphQueueRef,
): GraphQueuePairing {
  if (isBusyPairingGraph(graph)) {
    const usable = usableProjectLocalBind(ctx, graph);
    if (usable) {
      return {
        queueId: usable.id,
        queueName: usable.name,
        queueIdInferred: false,
      };
    }
  }

  const exclusive = exclusiveSameNamedQueues(ctx, graph.name);
  if (exclusive.length === 1 && exclusive[0].id) {
    const queueIdInferred = !graph.queueId || graph.queueId !== exclusive[0].id;
    return {
      queueId: exclusive[0].id,
      queueName: exclusive[0].name,
      queueIdInferred: queueIdInferred || undefined,
    };
  }

  const bind = resolveDaemonBind(ctx.queues, graph);
  if (bind.cannotIdentify || !bind.queueId) return bind;

  if (
    exclusive.length === 0 &&
    daemonBindClaimedByOtherSameNamedGraph(ctx, graph.name, bind.queueId)
  ) {
    return {};
  }
  return bind;
}
