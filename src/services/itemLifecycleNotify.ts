/**
 * Pure rising-edge helpers for FEAT-69 queue-item lifecycle notify.
 * No vscode / MCP imports.
 */
import { effectiveGraphStatus, isTerminalSpec } from "@shared/protocol";

export type LifecycleKind = "working" | "blocked" | "done";

export interface LifecycleMember {
  id: string;
  name: string;
  status: string;
}

export interface LifecycleGraph {
  id: string;
  name: string;
  status: string;
  blocked: boolean;
  queueId?: string | null;
  currentSpec?: string | null;
}

export interface LifecycleSpec {
  id: string;
  code?: string | null;
  name: string;
  status: string;
}

export interface LifecycleSnapshot {
  graphs: readonly LifecycleGraph[];
  specs: readonly LifecycleSpec[];
  /** Visible queues → ordered members. Missing key = unknown for that queue. */
  membersByQueue: ReadonlyMap<string, readonly LifecycleMember[]>;
}

export interface LifecycleEdge {
  projectHash: string;
  specId: string;
  kind: LifecycleKind;
  featureLabel: string;
}

/** Prior observation for one project. Host owns the map; detect mutates in place. */
export interface ProjectLifecyclePrior {
  /** False until the first successful seed for this projectHash. */
  seeded: boolean;
  memberStatusBySpecId: Map<string, string>;
  /** Spec status fallback for Done when the member row is gone. */
  specStatusById: Map<string, string>;
  /** queueId → problem-head specId when processor-blocked + running head; else absent/null. */
  blockedHeadByQueueId: Map<string, string | null>;
  graphBlockedById: Map<string, boolean>;
}

export interface DetectItemLifecycleOptions {
  /** When true, suppress lifecycle Blocked if FEAT-59 would announce the same graph rising edge. */
  autoInvestigateEnabled: boolean;
}

export function createEmptyPrior(): ProjectLifecyclePrior {
  return {
    seeded: false,
    memberStatusBySpecId: new Map(),
    specStatusById: new Map(),
    blockedHeadByQueueId: new Map(),
    graphBlockedById: new Map(),
  };
}

/** Dedup key: `(projectHash, specId, kind)`. */
export function lifecycleDedupKey(
  projectHash: string,
  specId: string,
  kind: LifecycleKind,
): string {
  return `${projectHash}\0${specId}\0${kind}`;
}

/**
 * Prefer overview/backlog spec row: `{code} {name}` when code present, else `{name}`.
 * Fallback member.name, then specId. Never invent a code.
 */
export function featureLabelForSpec(
  specId: string,
  specs: readonly LifecycleSpec[],
  members: readonly LifecycleMember[],
): string {
  const spec = specs.find((s) => s.id === specId);
  if (spec) {
    const code = spec.code?.trim();
    return code ? `${code} ${spec.name}` : spec.name;
  }
  const member = members.find((m) => m.id === specId);
  if (member?.name) return member.name;
  return specId;
}

/**
 * Detect Working / Blocked / Done rising edges.
 * First observation of a project seeds prior and returns no edges (FR4).
 * Updates `prior` and `firedKeys` always (including when edges are skipped).
 */
export function detectItemLifecycleTransitions(
  projectHash: string,
  next: LifecycleSnapshot,
  prior: ProjectLifecyclePrior,
  firedKeys: Set<string>,
  opts: DetectItemLifecycleOptions,
): LifecycleEdge[] {
  const allMembers = flattenMembers(next.membersByQueue);
  const nextMemberStatus = new Map<string, string>();
  for (const member of allMembers) {
    nextMemberStatus.set(member.id, member.status);
  }
  const nextSpecStatus = new Map<string, string>();
  for (const spec of next.specs) {
    nextSpecStatus.set(spec.id, spec.status);
  }

  // Graph rising edges for FEAT-59 skip (computed before prior graph map is overwritten).
  const graphRisingBlocked = new Set<string>();
  for (const graph of next.graphs) {
    if (!graph.id) continue;
    const isBlocked = Boolean(graph.blocked);
    const wasBlocked = prior.graphBlockedById.get(graph.id);
    if (isBlocked && wasBlocked !== true) {
      graphRisingBlocked.add(graph.id);
    }
  }

  if (!prior.seeded) {
    seedPrior(prior, nextMemberStatus, nextSpecStatus, next);
    return [];
  }

  const edges: LifecycleEdge[] = [];

  // Clear dedup when kinds leave their active condition.
  for (const [specId, prevStatus] of prior.memberStatusBySpecId) {
    const nextStatus = nextMemberStatus.get(specId) ?? nextSpecStatus.get(specId);
    if (prevStatus === "running" && nextStatus !== "running") {
      firedKeys.delete(lifecycleDedupKey(projectHash, specId, "working"));
    }
    if (prevStatus === "completed" && nextStatus !== "completed") {
      firedKeys.delete(lifecycleDedupKey(projectHash, specId, "done"));
    }
  }
  for (const [specId, prevStatus] of prior.specStatusById) {
    if (nextMemberStatus.has(specId)) continue;
    const nextStatus = nextSpecStatus.get(specId);
    if (prevStatus === "completed" && nextStatus !== "completed") {
      firedKeys.delete(lifecycleDedupKey(projectHash, specId, "done"));
    }
  }

  // Working + Done from member (and Done fallback from spec).
  const seenIds = new Set<string>([
    ...nextMemberStatus.keys(),
    ...nextSpecStatus.keys(),
  ]);
  for (const specId of seenIds) {
    const prevMember = prior.memberStatusBySpecId.get(specId);
    const prevSpec = prior.specStatusById.get(specId);
    const nextMember = nextMemberStatus.get(specId);
    const nextSpec = nextSpecStatus.get(specId);

    const prevRunning = prevMember === "running";
    const nextRunning = nextMember === "running";
    if (!prevRunning && nextRunning) {
      maybePush(edges, firedKeys, projectHash, specId, "working", next, allMembers);
    }

    const prevCompleted =
      prevMember === "completed" ||
      (prevMember === undefined && prevSpec === "completed");
    const nextCompleted =
      nextMember === "completed" ||
      (nextMember === undefined && nextSpec === "completed");
    if (!prevCompleted && nextCompleted) {
      maybePush(edges, firedKeys, projectHash, specId, "done", next, allMembers);
    }
  }

  // Blocked: OpsBoard problem-head (processor blocked/effective blocked + running head).
  // Do not treat failed-only strip chrome as lifecycle Blocked.
  const nextBlockedHeads = new Map<string, string | null>();
  for (const [queueId, members] of next.membersByQueue) {
    const head = members.find((m) => !isTerminalSpec(m.status));
    const processor = boundProcessor(next.graphs, queueId);
    const processorProblem =
      !!processor &&
      (processor.blocked === true ||
        effectiveGraphStatus(processor.status, processor.blocked) === "blocked");
    const problemHead =
      !!head && head.status === "running" && processorProblem ? head.id : null;
    nextBlockedHeads.set(queueId, problemHead);

    const prevHead = prior.blockedHeadByQueueId.get(queueId) ?? null;
    if (prevHead && prevHead !== problemHead) {
      firedKeys.delete(lifecycleDedupKey(projectHash, prevHead, "blocked"));
    }
    if (!problemHead || problemHead === prevHead) {
      continue;
    }

    // FR6: skip when FEAT-59 will announce the same graph rising blocked for this queue's
    // bound processor; lifecycle Blocked is always the running head when emitted.
    const skipForFeat59 =
      opts.autoInvestigateEnabled &&
      !!processor &&
      graphRisingBlocked.has(processor.id);

    if (skipForFeat59) {
      // Record fired so we do not double-announce if investigate toast already covered it.
      firedKeys.add(lifecycleDedupKey(projectHash, problemHead, "blocked"));
      continue;
    }

    maybePush(edges, firedKeys, projectHash, problemHead, "blocked", next, allMembers);
  }

  // Queues that disappeared: clear blocked dedup for their prior heads.
  for (const [queueId, prevHead] of prior.blockedHeadByQueueId) {
    if (next.membersByQueue.has(queueId)) continue;
    if (prevHead) {
      firedKeys.delete(lifecycleDedupKey(projectHash, prevHead, "blocked"));
    }
  }

  prior.memberStatusBySpecId = nextMemberStatus;
  prior.specStatusById = nextSpecStatus;
  prior.blockedHeadByQueueId = nextBlockedHeads;
  for (const graph of next.graphs) {
    if (!graph.id) continue;
    prior.graphBlockedById.set(graph.id, Boolean(graph.blocked));
  }

  return edges;
}

function seedPrior(
  prior: ProjectLifecyclePrior,
  nextMemberStatus: Map<string, string>,
  nextSpecStatus: Map<string, string>,
  next: LifecycleSnapshot,
): void {
  prior.seeded = true;
  prior.memberStatusBySpecId = new Map(nextMemberStatus);
  prior.specStatusById = new Map(nextSpecStatus);
  prior.blockedHeadByQueueId = new Map();
  for (const [queueId, members] of next.membersByQueue) {
    const head = members.find((m) => !isTerminalSpec(m.status));
    const processor = boundProcessor(next.graphs, queueId);
    const processorProblem =
      !!processor &&
      (processor.blocked === true ||
        effectiveGraphStatus(processor.status, processor.blocked) === "blocked");
    const problemHead =
      !!head && head.status === "running" && processorProblem ? head.id : null;
    prior.blockedHeadByQueueId.set(queueId, problemHead);
  }
  prior.graphBlockedById = new Map();
  for (const graph of next.graphs) {
    if (!graph.id) continue;
    prior.graphBlockedById.set(graph.id, Boolean(graph.blocked));
  }
}

function maybePush(
  edges: LifecycleEdge[],
  firedKeys: Set<string>,
  projectHash: string,
  specId: string,
  kind: LifecycleKind,
  next: LifecycleSnapshot,
  allMembers: readonly LifecycleMember[],
): void {
  const key = lifecycleDedupKey(projectHash, specId, kind);
  if (firedKeys.has(key)) return;
  firedKeys.add(key);
  edges.push({
    projectHash,
    specId,
    kind,
    featureLabel: featureLabelForSpec(specId, next.specs, allMembers),
  });
}

function flattenMembers(
  membersByQueue: ReadonlyMap<string, readonly LifecycleMember[]>,
): LifecycleMember[] {
  const out: LifecycleMember[] = [];
  const seen = new Set<string>();
  for (const members of membersByQueue.values()) {
    for (const member of members) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      out.push(member);
    }
  }
  return out;
}

/** Bound processor for a queue — orderedGraphs[0], no preferredId (FEAT-61). */
function boundProcessor(
  graphs: readonly LifecycleGraph[],
  queueId: string,
): LifecycleGraph | undefined {
  const matches = graphs.filter((g) => g.queueId === queueId);
  const priority = (g: LifecycleGraph) =>
    Number(
      ["running", "blocked"].includes(
        effectiveGraphStatus(g.status, g.blocked),
      ),
    );
  return [...matches].sort(
    (a, b) => priority(b) - priority(a) || a.name.localeCompare(b.name),
  )[0];
}
