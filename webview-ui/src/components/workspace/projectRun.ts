import {
  effectiveGraphStatus,
  liveStep,
  processorBusy,
  runningStep,
  type GraphDagNode,
  type ProjectOverviewGraph,
  type StepAttempt,
  type StepSnapshot,
} from "@shared/protocol";

/** Undefined follows the processor. Empty string denotes an unidentified execution. */
export type RunProgressScope = { executionId?: string; specId?: string; attemptIds?: string[] };

export type RunNodeHistoryRow = {
  id: string;
  node_id: string;
  node_name: string;
  status: string;
  started_at?: string | null;
};

/**
 * DAG and detail projection for Graph.
 * Scope priority (never invent IDs):
 * 1. execution_id / activeExecutionId when present
 * 2. else activeSpecId (graph.specs or newest attempt.spec_id)
 * 3. else honest empty / pending — no cross-spec legacy paint
 */
export function runProgress(
  graph: ProjectOverviewGraph,
  data?: StepSnapshot,
  scope?: RunProgressScope,
) {
  const busy = processorBusy(graph);
  const status = effectiveGraphStatus(graph.status, graph.blocked);
  const attempts = data?.attempts ?? [];
  const nodes = data?.topology.nodes ?? [];
  const override = scope?.executionId;
  // Ignore unscoped rows, but never skip a newer legacy spec to reach an older execution.
  const newest = attempts.find(a => a.execution_id || a.spec_id);
  const autoId = busy ? data?.activeExecutionId : newest?.execution_id;
  const execution = override === undefined ? autoId : (override || undefined);
  // Older callers used the empty sentinel alone. A pin with attempt IDs is always strict.
  const legacyOnly = override === "" && !scope?.attemptIds;
  const pinnedSpec = scope?.specId ?? (legacyOnly ? data?.activeSpecId : undefined);
  const fallbackSpec = override !== undefined ? pinnedSpec : busy ? data?.activeSpecId : newest?.spec_id;

  const linked = scope?.attemptIds && new Set(scope.attemptIds);
  const scoped = override === ""
    ? attempts.filter(a => !a.execution_id && (linked ? linked.has(a.id) : fallbackSpec && a.spec_id === fallbackSpec))
    : override !== undefined
    ? attempts.filter(a => a.execution_id === override)
    : filterScopedAttempts(attempts, {
        execution,
        activeSpecId: fallbackSpec,
        busy,
      });

  const activeSpecId = scoped.find(a => a.spec_id)?.spec_id ?? fallbackSpec;
  const statuses = new Map<string, string>();
  // History is newest first, including retries. First wins per node_id for DAG pills.
  for (const attempt of scoped) {
    if (!statuses.has(attempt.node_id)) statuses.set(attempt.node_id, attempt.status);
  }

  const fromAttempts = new Set(statuses.keys());
  const hasScope = !!execution || !!activeSpecId || scoped.length > 0;
  // Busy without a scope still gets a clean pending baseline (no foreign pass/fail).
  const runContext = hasScope || busy || override === "";
  if (runContext) {
    for (const node of nodes) {
      if (!statuses.has(node.id)) statuses.set(node.id, "pending");
    }
  }

  const historyRows: RunNodeHistoryRow[] = scoped.map(a => ({
    id: a.id,
    node_id: a.node_id,
    node_name: a.node_name || nodes.find(n => n.id === a.node_id)?.label || a.node_id,
    status: a.status,
    started_at: a.started_at,
  }));

  const latestByNode = new Map<string, StepAttempt>();
  for (const attempt of scoped) {
    if (!latestByNode.has(attempt.node_id)) latestByNode.set(attempt.node_id, attempt);
  }

  const currentNodeIds: string[] = [];
  if (busy || override !== undefined) {
    for (const topologyNode of nodes) {
      const state = statuses.get(topologyNode.id);
      if (state && liveStep(state)) currentNodeIds.push(topologyNode.id);
    }
  }

  const resolveNode = (current?: string) => {
    if (!current) return undefined;
    const matching = nodes.filter(n => n.label === current);
    return nodes.find(n => n.id === current) ?? (matching.length === 1 ? matching[0] : undefined);
  };
  const daemonNode = resolveNode(graph.currentNode);
  const daemonId = daemonNode?.id ?? (graph.currentNode && currentNodeIds.includes(graph.currentNode)
    ? graph.currentNode
    : undefined);
  const fallbackCurrent = (busy && override === undefined && graph.currentNode) || (busy || override !== undefined
    ? [...statuses].find(([, state]) => runningStep(state) || state === "blocked")?.[0]
    : undefined);
  const node = (daemonId && currentNodeIds.includes(daemonId) ? resolveNode(daemonId) : undefined)
    ?? (currentNodeIds[0] ? resolveNode(currentNodeIds[0]) : undefined)
    ?? resolveNode(fallbackCurrent);
  const current = node?.id ? (node.label ?? node.id) : fallbackCurrent;
  const liveLabels = currentNodeIds
    .map(id => nodes.find(n => n.id === id)?.label)
    .filter((value): value is string => !!value);
  const currentLabel = liveLabels.length > 1 ? liveLabels.join(" · ") : (node?.label ?? current);
  const label = busy
    ? "Active"
    : !execution && attempts.length
      ? "Latest known · execution unknown"
      : status === "completed"
        ? "Completed"
        : "Latest";
  const summary = override !== undefined
    ? [graph.name, override ? "Pinned · " + override : "Execution unknown", currentLabel || node?.label].filter(Boolean).join(" · ")
    : [graph.name, status, currentLabel, label].filter(Boolean).join(" · ");
  const takenRoutes = takenRoutesFrom(nodes, latestByNode);

  const oldest = attempts.at(-1);
  const scopedIds = new Set(scoped.map(a => a.id));
  const missingLinked = scope?.attemptIds?.some(id => !scopedIds.has(id)) ?? false;
  const withinScope = execution
    ? !oldest?.execution_id || oldest.execution_id === execution
    : !!activeSpecId && (!oldest?.spec_id || oldest.spec_id === activeSpecId);
  const incompleteDag = nodes.some(n => !fromAttempts.has(n.id));
  const needsOlder = !!data?.hasOlder && (
    override !== undefined
      ? !scoped.length || missingLinked || (!!execution && oldest?.execution_id === execution)
      : incompleteDag && withinScope
  );

  return { missingLinked, scoped, execution, statuses, summary, currentNodeId: node?.id, currentNodeIds, takenRoutes, needsOlder, historyRows, activeSpecId, hasScope };
}

function takenRoutesFrom(nodes: GraphDagNode[], latestByNode: Map<string, StepAttempt>) {
  const taken: Record<string, string[]> = {};
  for (const node of nodes) {
    if (node.kind !== "router") continue;
    const labels = takenRouteLabels(latestByNode.get(node.id)?.output);
    if (labels.length) taken[node.id] = labels;
  }
  return taken;
}

function takenRouteLabels(output: unknown): string[] {
  if (!output || typeof output !== "object" || Array.isArray(output)) return [];
  const record = output as Record<string, unknown>;
  if (typeof record.route === "string" && record.route.length > 0) return [record.route];
  if (!Array.isArray(record.routes)) return [];
  return record.routes.filter((route): route is string => typeof route === "string" && route.length > 0);
}

function filterScopedAttempts(
  attempts: StepAttempt[],
  opts: {
    execution?: string;
    activeSpecId?: string;
    busy: boolean;
  },
): StepAttempt[] {
  const { execution, activeSpecId, busy } = opts;

  if (execution) {
    const matched = attempts.filter(a => a.execution_id === execution);
    if (matched.length > 0) return matched;
    // Busy + active id known but daemon rows omit execution_id (Feature to VSIX).
    if (busy) {
      if (activeSpecId) {
        return attempts.filter(a => !a.execution_id && a.spec_id === activeSpecId);
      }
      // No spec scope either — honest empty (do not paint all unscoped legacy).
      return [];
    }
    return matched;
  }

  if (activeSpecId) {
    // A verified spec alone cannot establish that an earlier identified run is active.
    return attempts.filter(a => a.spec_id === activeSpecId && !a.execution_id);
  }

  // No execution and no spec — honest empty (FIX-13); never invent IDs or paint cross-spec.
  return [];
}
