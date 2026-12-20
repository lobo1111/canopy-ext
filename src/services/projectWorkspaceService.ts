import { withDaemonWrites } from "./daemonWrite";
import { isDeepStrictEqual } from "node:util";
import { specBelongsToProject } from "./projectService";
import type { QueuesRequest, QueuesResult, QueuesData } from "@shared/protocol";
import { applyMembershipChange, confirmActiveMember, queueAddSpecAllowingStatusReopen, withQueueLock } from "./queueMembershipService";
import { conflicts } from "./conversation/source";
import { clean, redact } from "./conversation/sanitize";
import {
  processorBusy,
  currentAttempts,
  groupGraphExecutions,
  initialAttempt,
  isBusyGraphStatus,
  isProjectEnqueueDestination,
  PROJECT_HIDDEN_QUEUE_REASON,
  runningStep,
  pendingStep,
  type GraphExecution,
  type SpecRunGraphOption,
  type StepAttempt,
  type StepSnapshot,
} from "@shared/protocol";
import type {
  GraphDagEdge,
  GraphDagNode,
  GraphEnsembleGroup,
  GraphEventEntry,
  GraphEventLevel,
  GraphNodeKind,
  GraphTopology,
  KnowledgeEntry,
  NodeRunEntry,
  ProjectEventsSnapshot,
  ProjectKnowledgeSnapshot,
  SpecDetail,
  SpecNote,
  SpecSection,
} from "@shared/protocol";
import type {
  CanopyClient,
  CanopyGraphDetail,
  CanopyGraphEventRecord,
  CanopyGraphRecord,
  CanopyNodeRunRecord,
  CanopySpecNoteRecord,
} from "./canopyClient";
import type { Logger } from "../output/logger";
import type { ProjectOverviewService } from "./projectOverviewService";
import type { ProjectService } from "./projectService";
import {
  pairGraphQueue,
  type GraphQueuePairing,
  type QueueClaimContext,
} from "./projectQueueIdentity";

const XML_SECTION_TAGS = [
  "objective",
  "functional_requirements",
  "non_functional_requirements",
  "constraints",
  "guidelines",
  "in_scope",
  "out_of_scope",
] as const;

const SECTION_TITLES: Record<string, string> = {
  objective: "Objective",
  functional_requirements: "Functional requirements",
  non_functional_requirements: "Non-functional requirements",
  constraints: "Constraints",
  guidelines: "Guidelines",
  in_scope: "In scope",
  out_of_scope: "Out of scope",
};

/** Events tab snapshot size; daemon pages are oldest-first so we slide then reverse. */
const EVENTS_TAB_LIMIT = 100;
/** Hard stop while walking forward to the durable-log tail (100 × 500 = 50k events). */
const EVENTS_TAB_MAX_PAGES = 500;

export class ProjectWorkspaceService {
  constructor(
    private readonly client: CanopyClient,
    private readonly projects: ProjectService,
    private readonly logger: Logger,
    private readonly overview: ProjectOverviewService,
  ) {}

  private async loadQueueClaimContext(
    projectHash: string,
    scopedGraphs: readonly CanopyGraphRecord[],
  ): Promise<QueueClaimContext> {
    const project = this.projects.getProject(projectHash);
    const tracked = typeof this.projects.trackedProjects === "function"
      ? this.projects.trackedProjects()
      : [];
    let queues: QueueClaimContext["queues"] = [];
    let allGraphs: readonly CanopyGraphRecord[] = scopedGraphs;
    try {
      [queues, allGraphs] = await Promise.all([
        this.client.listQueues(),
        this.client.listGraphs(),
      ]);
    } catch {
      queues = [];
      allGraphs = scopedGraphs;
    }
    return {
      projectHash,
      projectPath: project?.path ?? "",
      queues,
      allGraphs,
      scopedGraphIds: new Set(scopedGraphs.map(graph => graph.id).filter(Boolean)),
      tracked,
      optedInFor: (hash) => this.overview.queuePrefs?.(hash)?.optedIn ?? [],
      hiddenFor: (hash) => this.overview.queuePrefs?.(hash)?.hidden ?? [],
    };
  }

  async manageQueues(
    request: QueuesRequest,
    confirm: (member: string, queue: string) => Promise<boolean>,
  ): Promise<QueuesResult> {
    const { change, ...scope } = request;
    const project = this.projects.getProject(scope.projectHash);
    if (!project) throw new Error("Project unavailable");
    const path = project.path;
    const client = this.client;
    async function pending() {
      const [specs, graphs] = await Promise.all([
        client.listAllSpecs(), client.listGraphs(path),
      ]);
      const ids = new Set(graphs.map(graph => graph.id));
      return specs.filter(spec => spec.id?.trim() && spec.status === "pending" &&
        specBelongsToProject(spec, path, ids));
    }

    const queues = await client.listQueues();
    const queue = queues.find(q => q.id === scope.queueId) ?? queues[0];
    const data: QueuesData = { queues, selected: queue?.id, members: [], candidates: [] };
    if (change && (!queue || queue.id !== scope.queueId)) throw new Error("Queue unavailable");
    if (!queue) return { ...scope, data };

    const projects = this.projects;
    async function readOrChange(): Promise<QueuesResult> {
      if (change) {
        const saved = await applyMembershipChange(client, queue.id, change,
          async () => (await pending()).some(spec => spec.id === change.specId),
          name => confirm(name, queue.name));
        if (!saved) return { ...scope, cancelled: true };
        await projects.refreshAfterWrite();
      }
      try {
        data.members = await client.listQueueMembers(queue.id);
      } catch (error) {
        const reason = (error instanceof Error ? error.message : String(error)) || "Could not load members";
        return { ...scope, data, error: change ? "Change saved. Refresh failed. " + reason : reason };
      }
      return { ...scope, data };
    }

    const result = change ? await withQueueLock(queue.id, readOrChange) : await readOrChange();
    if (result.cancelled || result.error) return result;

    const members = new Set(data.members.map(member => member.id));
    try {
      data.candidates = (await pending()).filter(spec => !members.has(spec.id))
        .map(({ id, name }) => ({ id, name }));
    } catch (error) {
      data.candidateError = (error instanceof Error ? error.message : String(error)) || "Pending specs unavailable";
    }
    return result;
  }

  async getSpecDetail(
    projectHash: string,
    specId: string,
  ): Promise<SpecDetail | undefined> {
    const project = this.projects.getProject(projectHash);
    if (!project) {
      return undefined;
    }

    const [specResult, notesResult, graphsResult] = await Promise.allSettled([
      this.client.getSpec(specId),
      this.client.getSpecNotes(specId),
      this.client.listGraphs(project.path),
    ]);

    if (specResult.status !== "fulfilled") {
      this.logger.debug(
        "Spec detail fetch failed",
        specResult.reason instanceof Error
          ? specResult.reason.message
          : String(specResult.reason),
      );
      return undefined;
    }

    const spec = specResult.value;
    const notes =
      notesResult.status === "fulfilled" ? notesResult.value : [];
    const graphs =
      graphsResult.status === "fulfilled" ? graphsResult.value : [];
    const graphNameById = new Map(graphs.map((g) => [g.id, g.name]));

    if (notesResult.status === "rejected") {
      this.logger.debug(
        "Spec notes fetch failed",
        notesResult.reason instanceof Error
          ? notesResult.reason.message
          : String(notesResult.reason),
      );
    }

    const claimContext = await this.loadQueueClaimContext(projectHash, graphs);
    const projectGraphs = graphs
      .filter((g) => !g.archived)
      .map((g) => toSpecRunGraphOption(g, specRunPairing(g, claimContext)))
      .sort((a, b) => a.name.localeCompare(b.name));

    const linkedExecutions = await this.collectLinkedExecutions(
      projectGraphs,
      spec.id,
      spec.code ?? undefined,
      spec.name,
    );

    const description = spec.description ?? "";
    return {
      id: spec.id,
      code: spec.code ?? undefined,
      name: spec.name,
      status: spec.status,
      scope: spec.scope ?? undefined,
      type: spec.type ?? undefined,
      workdir: spec.workdir ?? undefined,
      graphId: spec.graph_id ?? undefined,
      graphName: spec.graph_id
        ? graphNameById.get(spec.graph_id)
        : undefined,
      commitMessage: spec.commit_message ?? undefined,
      description,
      sections: parseSpecSections(description),
      notes: notes.map((note, index) => mapSpecNote(note, index)),
      projectGraphs,
      linkedExecutions,
    };
  }

  /**
   * Queue a spec onto a graph's bound queue, then launch when action is run.
   * Never invents execution ids; returns daemon id only when present.
   */
  async runOrQueueSpec(
    projectHash: string,
    input: {
      action: "run" | "queue";
      specId: string;
      graphId: string;
      queueId: string;
    },
  ): Promise<{
    ok: boolean;
    message: string;
    graphId: string;
    queueId: string;
    executionId?: string;
    refreshRequired?: boolean;
  }> {
    const project = this.projects.getProject(projectHash);
    if (!project) {
      return {
        ok: false,
        message: "Project not found",
        graphId: input.graphId,
        queueId: input.queueId,
      };
    }

    const graphs = await this.safeListGraphs(project.path);
    const graph = graphs.find((g) => g.id === input.graphId && !g.archived);
    if (!graph) {
      return {
        ok: false,
        message: "Graph no longer in project",
        graphId: input.graphId,
        queueId: input.queueId,
      };
    }

    let queueId: string;
    try {
      const claimContext = await this.loadQueueClaimContext(projectHash, graphs);
      const paired = specRunPairing(graph, claimContext);
      if (paired.queueId) {
        queueId = paired.queueId;
      } else {
        ({ queueId } = await this.overview.resolveOrCreateSameNamedQueue(projectHash, {
          id: graph.id,
          name: graph.name,
        }));
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        graphId: input.graphId,
        queueId: input.queueId,
      };
    }

    const snapshot = await this.overview.getOverview(projectHash);
    if (!snapshot || !isProjectEnqueueDestination(snapshot, queueId)) {
      return {
        ok: false,
        message: PROJECT_HIDDEN_QUEUE_REASON,
        graphId: input.graphId,
        queueId,
      };
    }

    const claimContext = await this.loadQueueClaimContext(projectHash, graphs);
    const option = toSpecRunGraphOption(graph, specRunPairing(graph, claimContext));
    if (input.action === "run" && option.runDisabledReason) {
      return {
        ok: false,
        message: option.runDisabledReason,
        graphId: input.graphId,
        queueId,
      };
    }
    if (input.action === "queue" && option.queueDisabledReason) {
      return {
        ok: false,
        message: option.queueDisabledReason,
        graphId: input.graphId,
        queueId,
      };
    }

    try {
      return await withQueueLock(queueId, () => withDaemonWrites(this.projects, async committed => {
        const members = await this.client.listQueueMembers(queueId);
        if (members.some(m => m.id === input.specId)) throw new Error("Spec already queued");
        await queueAddSpecAllowingStatusReopen(this.client, queueId, input.specId, committed);
        await confirmActiveMember(this.client, queueId, input.specId);
        if (input.action === "queue") {
          return {
            ok: true,
            message: `Queued on ${graph.name}`,
            graphId: input.graphId,
            queueId,
          };
        }

        try {
          const launched = await this.client.graphControlRun(input.graphId, {
            queueId,
            workdir: project.path,
          });
          return {
            ok: true,
            message: launched.executionId
              ? `Started on ${graph.name} · execution ${launched.executionId}`
              : `Started on ${graph.name}`,
            graphId: input.graphId,
            queueId,
            executionId: launched.executionId,
          };
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            refreshRequired: true,
            message: `Spec already queued on ${graph.name}, but start failed: ${detail}`,
            graphId: input.graphId,
            queueId,
          };
        }
      }));
    } catch (err) {
      return {
        ok: false,
        refreshRequired: true,
        message: err instanceof Error ? err.message : String(err),
        graphId: input.graphId,
        queueId,
      };
    }
  }

  private async collectLinkedExecutions(
    graphs: SpecRunGraphOption[],
    specId: string,
    specCode?: string,
    specName?: string,
  ): Promise<GraphExecution[]> {
    const runs: NodeRunEntry[] = [];
    await Promise.all(
      graphs.map(async (graph) => {
        try {
          const page = await this.client.listGraphNodeRuns(graph.id, {
            specId,
            limit: 50,
            offset: 0,
            compact: true,
          });
          for (const run of page.runs) {
            runs.push({
              ...mapNodeRun(run, graph.id, graph.name),
              specId,
              specCode,
              specName,
            });
          }
        } catch (err) {
          this.logger.debug(
            "Linked execution fetch failed",
            err instanceof Error ? err.message : String(err),
          );
        }
      }),
    );
    return groupGraphExecutions(runs);
  }

  async getKnowledge(
    projectHash: string,
  ): Promise<ProjectKnowledgeSnapshot | undefined> {
    const project = this.projects.getProject(projectHash);
    if (!project) {
      return undefined;
    }

    try {
      const context = await this.client.getProjectContext(
        project.workdir_hash,
        "full",
      );
      return {
        projectHash: project.workdir_hash,
        entries: context.project_knowledge.map(node => ({
          ...mapKnowledgeEntry(node),
          ...((node.project_hash && node.project_hash !== projectHash) ||
            (!node.project_hash && node.via_project) ? { linkedFromAnotherProject: true } : {}),
        })),
        updatedAt: Date.now(),
      };
    } catch (err) {
      this.logger.debug(
        "Knowledge fetch failed",
        err instanceof Error ? err.message : String(err),
      );
      return {
        projectHash: project.workdir_hash,
        entries: [],
        error: "Could not read project context from Canopy.",
        updatedAt: Date.now(),
      };
    }
  }

  async removeKnowledgeEntry(
    projectHash: string,
    expected: KnowledgeEntry,
    stillCurrent: () => boolean,
  ): Promise<boolean> {
    const registered = () => this.projects.getProject(projectHash)?.workdir_hash === projectHash;
    if (!registered() || !expected.id.trim() || expected.id.trim().startsWith("project:") ||
        expected.linkedFromAnotherProject) return false;

    const snapshot = await this.getKnowledge(projectHash);
    if (snapshot?.error) throw new Error(snapshot.error);
    const entry = snapshot?.entries.find(row => row.id === expected.id);
    if (!entry || snapshot?.projectHash !== projectHash || !isDeepStrictEqual(entry, expected) ||
        !registered() || !stillCurrent()) return false;
    await this.client.deleteKnowledgeEntry(projectHash, entry.id);
    return true;
  }

  async getEvents(
    projectHash: string,
    graphId?: string,
  ): Promise<ProjectEventsSnapshot | undefined> {
    const project = this.projects.getProject(projectHash);
    if (!project) {
      return undefined;
    }

    const graphs = await this.safeListGraphs(project.path);
    const target = resolveGraph(graphs, graphId);
    if (!target) {
      return {
        projectHash: project.workdir_hash,
        events: [],
        updatedAt: Date.now(),
      };
    }

    const latest = await fetchLatestGraphEvents(this.client, target.id);

    return {
      projectHash: project.workdir_hash,
      graphId: target.id,
      graphName: target.name,
      events: latest.map((event) => mapGraphEvent(event, target.id)),
      updatedAt: Date.now(),
    };
  }

  stepReader(projectHash: string, graphId: string) {
    const project = this.projects.getProject(projectHash);
    if (!project) throw new Error("Project unavailable");
    return new StepReader(this.client, projectHash, project.path, graphId);
  }

  /**
   * Settle a parked approval graph. Call only from an explicit user Approve/Reject.
   * Queue lock when the graph is bound so this cannot race Queue Start/Stop.
   */
  async settleGraphApproval(
    projectHash: string,
    input: { graphId: string; decision: "approve" | "reject"; comment?: string },
  ): Promise<void> {
    const project = this.projects.getProject(projectHash);
    if (!project) throw new Error("Project unavailable");
    const listed = (await this.client.listGraphs(project.path))
      .find(g => g.id === input.graphId && !g.archived);
    if (!listed || (listed.workdir && listed.workdir !== project.path)) {
      throw new Error("Graph unavailable. Refresh and try again.");
    }
    const graph = await this.client.getGraph(input.graphId);
    if (graph.id !== input.graphId || (graph.workdir && graph.workdir !== project.path)) {
      throw new Error("Graph unavailable. Refresh and try again.");
    }
    const comment = input.comment?.trim() || undefined;
    const write = () => withDaemonWrites(this.projects, async committed => {
      if (input.decision === "approve") {
        await this.client.graphControlApprove(input.graphId, comment);
      } else {
        await this.client.graphControlReject(input.graphId, comment);
      }
      committed();
    });
    if (listed.queue?.id) await withQueueLock(listed.queue.id, write);
    else await write();
  }

  private async safeListGraphs(workdir: string) {
    try {
      return await this.client.listGraphs(workdir);
    } catch (err) {
      this.logger.debug(
        "Graph list failed",
        err instanceof Error ? err.message : String(err),
      );
      return [];
    }
  }
}

export function parseSpecSections(description: string): SpecSection[] {
  if (!description.trim()) {
    return [];
  }

  const xmlSections = parseXmlSections(description);
  if (xmlSections.length > 0) {
    return xmlSections;
  }

  return parseMarkdownSections(description);
}

export function mapEventLevel(kind: string, message: string): GraphEventLevel {
  const haystack = `${kind} ${message}`.toLowerCase();
  if (
    /\b(fail|failed|error|blocked|crash)\b/.test(haystack) ||
    kind.endsWith("_failed")
  ) {
    return "error";
  }
  if (/\b(warn|warning|retry|paused)\b/.test(haystack)) {
    return "warning";
  }
  if (
    /\b(pass|passed|completed|success|started)\b/.test(haystack) ||
    kind.endsWith("_completed") ||
    kind.endsWith("_passed")
  ) {
    return "success";
  }
  return "info";
}

export function detectBackEdges(
  nodes: Array<{ id: string }>,
  edges: Array<{ id: string; from: string; to: string; condition: string; route?: string }>,
): GraphDagEdge[] {
  const forward = new Map(nodes.map(node => [node.id, [] as typeof edges]));
  const back = new Set<string>();
  for (const edge of edges) {
    // Retries already close a loop. Following them can turn joins into false roots.
    if (edge.condition === "fail") back.add(edge.id);
    else if (forward.has(edge.to)) forward.get(edge.from)?.push(edge);
  }

  const visited = new Set<string>();
  const active = new Set<string>();
  function visit(id: string): void {
    visited.add(id);
    active.add(id);
    for (const edge of forward.get(id)!.sort((a, b) => a.id.localeCompare(b.id))) {
      if (active.has(edge.to)) back.add(edge.id);
      else if (!visited.has(edge.to)) visit(edge.to);
    }
    active.delete(id);
  }
  for (const id of [...forward.keys()].sort()) {
    if (!visited.has(id)) visit(id);
  }
  return edges.map(edge => ({ ...edge, isBackEdge: back.has(edge.id) }));
}

export function buildGraphTopology(
  projectHash: string,
  graph: CanopyGraphDetail,
  recentRuns: CanopyNodeRunRecord[],
  runCount: number,
): GraphTopology {
  const latestByNode = new Map<string, CanopyNodeRunRecord>();
  for (const run of recentRuns) {
    if (!latestByNode.has(run.node_id)) {
      latestByNode.set(run.node_id, run);
    }
  }

  const nodes: GraphDagNode[] = graph.nodes
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((node) => {
      const last = latestByNode.get(node.id);
      const durationMs = last
        ? durationBetween(last.started_at, last.completed_at)
        : undefined;
      const retries = readRetryLimit(node.infra_config);
      const config = node.config ?? {};
      const kind = mapNodeKind(node.kind);
      return {
        id: node.id,
        label: node.name,
        kind,
        position: node.position ?? undefined,
        model: typeof config.model === "string" ? config.model : undefined,
        platform:
          typeof config.platform === "string" ? config.platform : undefined,
        command:
          typeof config.command === "string" ? config.command : undefined,
        retries,
        lastStatus: last?.status,
        lastDurationMs: durationMs,
        lastDurationLabel:
          typeof durationMs === "number" ? formatDuration(durationMs) : undefined,
        routes: topologyRoutes(node.routes),
        ...(kind === "router"
          ? {
              fanout: typeof config.fanout === "string" ? config.fanout : undefined,
              decider: typeof config.decider === "string" ? config.decider : undefined,
            }
          : {}),
        ...(kind === "join"
          ? {
              policy: typeof config.policy === "string" ? config.policy : undefined,
              minPass: typeof config.min_pass === "number" ? config.min_pass : undefined,
              failFast: typeof config.fail_fast === "boolean" ? config.fail_fast : undefined,
              joinOutput: typeof config.output === "string" ? config.output : undefined,
            }
          : {}),
      };
    });

  const edges = detectBackEdges(
    nodes,
    graph.edges.map((edge) => ({
      id: edge.id,
      from: edge.from_node,
      to: edge.to_node,
      condition: edge.condition ?? "always",
      route: edge.route,
    })),
  );

  return {
    projectHash,
    graphId: graph.id,
    name: graph.name,
    status: graph.status,
    queueName: graph.queue?.name,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    runCount,
    createdAt: graph.created_at
      ? formatCreatedAt(graph.created_at)
      : undefined,
    nodes,
    edges,
    groups: resolveGraphGroups(graph, nodes, edges),
    updatedAt: Date.now(),
  };
}

function resolveGraphGroups(
  graph: CanopyGraphDetail,
  nodes: GraphDagNode[],
  edges: GraphDagEdge[],
): GraphEnsembleGroup[] {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const claimed = new Set<string>();
  const groups: GraphEnsembleGroup[] = [];

  const take = (id: string | undefined) => {
    if (!id || !nodeIds.has(id) || claimed.has(id)) return undefined;
    claimed.add(id);
    return id;
  };

  const ensembles = Array.isArray(graph.ensembles) ? graph.ensembles : [];
  if (ensembles.length > 0) {
    for (const ensemble of ensembles) {
      const memberNodeIds = ensemble.members
        .slice()
        .sort((a, b) => a.position - b.position || a.node_id.localeCompare(b.node_id))
        .map((member) => member.node_id)
        .filter((id) => nodeIds.has(id) && !claimed.has(id));
      for (const id of memberNodeIds) claimed.add(id);
      const joinNodeId = take(ensemble.join_node_id);
      if (memberNodeIds.length === 0 && !joinNodeId) continue;
      groups.push({
        id: ensemble.id,
        name: ensemble.name,
        ...(ensemble.kind ? { kind: ensemble.kind } : {}),
        ...(joinNodeId ? { joinNodeId } : {}),
        memberNodeIds,
      });
    }
    return groups;
  }

  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    const list = incoming.get(edge.to) ?? [];
    list.push(edge.from);
    incoming.set(edge.to, list);
  }
  for (const node of graph.nodes) {
    if (mapNodeKind(node.kind) !== "quorum") continue;
    const ensembleId = node.config && typeof node.config.ensemble_id === "string"
      ? node.config.ensemble_id
      : "";
    if (!ensembleId || claimed.has(node.id) || !nodeIds.has(node.id)) continue;
    const memberNodeIds = (incoming.get(node.id) ?? [])
      .filter((id) => nodeIds.has(id) && !claimed.has(id) && id !== node.id)
      .sort((a, b) => {
        const left = nodeById.get(a);
        const right = nodeById.get(b);
        return (left?.position ?? 0) - (right?.position ?? 0) || a.localeCompare(b);
      });
    for (const id of memberNodeIds) claimed.add(id);
    claimed.add(node.id);
    const label = node.name;
    const name = label.endsWith(" (quorum)") ? label.slice(0, -" (quorum)".length) : label;
    groups.push({
      id: ensembleId,
      name,
      joinNodeId: node.id,
      memberNodeIds,
    });
  }
  return groups;
}

function resolveGraph(
  graphs: Array<{ id: string; name: string; archived?: boolean }>,
  graphId?: string,
) {
  const live = graphs.filter((g) => !g.archived);
  if (graphId) {
    return live.find((g) => g.id === graphId || g.name === graphId) ?? live[0];
  }
  return live[0];
}

function mapSpecNote(note: CanopySpecNoteRecord, index: number): SpecNote {
  return {
    id: `${note.owner_id ?? "note"}-${index}-${note.updated_at ?? index}`,
    author: note.owner_name ?? "unknown",
    kind: note.owner_kind ?? "note",
    when: formatActivityWhen(note.updated_at ?? undefined),
    summary: truncate(note.body, 180),
    body: note.body,
  };
}

function mapKnowledgeEntry(node: {
  id: string;
  title: string;
  body: string;
  kind?: string;
  tags?: string[] | null;
  importance?: string | null;
  updated_at?: string | null;
}): KnowledgeEntry {
  const kind = node.kind?.trim() || "fact";
  const tags = node.tags?.filter(Boolean) ?? [];
  if (!tags.includes(kind)) {
    tags.unshift(kind);
  }
  return {
    id: node.id,
    title: node.title,
    body: node.body,
    kind,
    tags,
    importance: node.importance ?? undefined,
    updatedAt: node.updated_at ?? undefined,
  };
}

function mapNodeRun(
  run: CanopyNodeRunRecord,
  graphId: string,
  graphName: string,
): NodeRunEntry {
  const durationMs = durationBetween(run.started_at, run.completed_at);
  return {
    id: run.id,
    graphId,
    graphName,
    nodeId: run.node_id,
    nodeName: run.node_name,
    specId: run.spec_id ?? undefined,
    executionId: run.execution_id,
    status: run.status,
    iteration: run.iteration ?? 1,
    durationMs,
    startedAt: run.started_at ?? undefined,
    completedAt: run.completed_at ?? undefined,
    verdict: run.status,
    summary: run.summary ?? undefined,
    error: run.error ?? undefined,
  };
}

export function specRunPairing(
  graph: Pick<CanopyGraphRecord, "name" | "queue" | "status" | "blocked">,
  ctx: QueueClaimContext,
): GraphQueuePairing {
  return pairGraphQueue(ctx, {
    name: graph.name,
    queueId: graph.queue?.id,
    queueName: graph.queue?.name,
    status: graph.status,
    blocked: Boolean(graph.blocked),
  });
}

export function toSpecRunGraphOption(
  graph: Pick<
    CanopyGraphRecord,
    "id" | "name" | "status" | "blocked" | "queue"
  >,
  pairing?: GraphQueuePairing,
): SpecRunGraphOption {
  let queueId = graph.queue?.id;
  let queueName = graph.queue?.name;
  if (pairing) {
    queueId = pairing.queueId;
    queueName = pairing.queueName;
  }
  const busy = isBusyGraphStatus(graph.status, Boolean(graph.blocked));
  // Missing same-named queue is eligible — host resolve-or-creates on Run/Queue (FEAT-62).
  const runDisabledReason = busy ? "Graph busy — use Add to queue" : undefined;
  return {
    id: graph.id,
    name: graph.name,
    status: graph.status,
    queueId,
    queueName,
    blocked: Boolean(graph.blocked),
    busy,
    runDisabledReason,
  };
}

/**
 * Walk graph.events oldest-first pages, keep a sliding window of the last
 * EVENTS_TAB_LIMIT records, then reverse so the Events tab snapshot is newest-first.
 */
async function fetchLatestGraphEvents(
  client: Pick<CanopyClient, "listGraphEvents">,
  graphId: string,
): Promise<CanopyGraphEventRecord[]> {
  const window: CanopyGraphEventRecord[] = [];
  let sinceId: number | undefined;
  let pages = 0;

  while (pages < EVENTS_TAB_MAX_PAGES) {
    const page = await client.listGraphEvents(graphId, {
      limit: EVENTS_TAB_LIMIT,
      sinceId,
      includePayload: true,
    });

    if (page.events.length === 0) {
      break;
    }

    window.push(...page.events);
    if (window.length > EVENTS_TAB_LIMIT) {
      window.splice(0, window.length - EVENTS_TAB_LIMIT);
    }

    if (page.events.length < EVENTS_TAB_LIMIT) {
      break;
    }

    const next = page.next_since_id;
    if (next === undefined || next === sinceId) {
      break;
    }

    sinceId = next;
    pages += 1;
  }

  return window.reverse();
}

function mapGraphEvent(
  event: CanopyGraphEventRecord,
  graphId: string,
): GraphEventEntry {
  const timestamp = event.created_at ?? "";
  const codeMatch = event.message.match(/\[([A-Z]+-\d+)\]/);
  return {
    id: String(event.id),
    graphId,
    kind: event.kind,
    level: mapEventLevel(event.kind, event.message),
    timestamp,
    when: formatActivityWhen(timestamp || undefined),
    specCode: codeMatch?.[1],
    nodeName: event.node_name ?? undefined,
    summary: event.message,
    payloadJson:
      event.payload === null || event.payload === undefined
        ? undefined
        : safeJson(event.payload),
  };
}

function parseXmlSections(description: string): SpecSection[] {
  const sections: SpecSection[] = [];
  for (const tag of XML_SECTION_TAGS) {
    const match = description.match(
      new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i"),
    );
    if (!match) {
      continue;
    }
    const body = match[1].trim();
    if (!body) {
      continue;
    }
    sections.push({
      id: tag,
      title: SECTION_TITLES[tag] ?? tag,
      body,
    });
  }
  return sections;
}

function parseMarkdownSections(description: string): SpecSection[] {
  const lines = description.split(/\r?\n/);
  const sections: SpecSection[] = [];
  let current: SpecSection | undefined;

  for (const line of lines) {
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    if (heading) {
      if (current && current.body.trim()) {
        sections.push(current);
      }
      const title = heading[1].trim();
      current = {
        id: slugify(title),
        title,
        body: "",
      };
      continue;
    }
    if (!current) {
      current = { id: "body", title: "Description", body: "" };
    }
    current.body += `${line}\n`;
  }

  if (current && current.body.trim()) {
    sections.push({ ...current, body: current.body.trim() });
  }
  return sections;
}

function mapNodeKind(kind: string): GraphNodeKind {
  switch (kind) {
    case "agent":
    case "check":
    case "quorum":
    case "parallel":
    case "router":
    case "join":
    case "gate":
    case "approval":
    case "deliver":
      return kind;
    default:
      return "other";
  }
}

function topologyRoutes(
  routes: CanopyGraphDetail["nodes"][number]["routes"],
): GraphDagNode["routes"] {
  if (!routes) {
    return undefined;
  }
  return routes.map((route) => ({
    label: route.label,
    ...(typeof route.fallback === "boolean" ? { fallback: route.fallback } : {}),
    ...(typeof route.edge_id === "string" ? { edgeId: route.edge_id } : {}),
    ...(typeof route.to_node === "string" ? { toNode: route.to_node } : {}),
  }));
}

function readRetryLimit(
  infra: Record<string, unknown> | null | undefined,
): number | undefined {
  if (!infra) {
    return undefined;
  }
  const retry = infra.infra_retry_limit as
    | { value?: number }
    | number
    | undefined;
  if (typeof retry === "number") {
    return retry;
  }
  if (retry && typeof retry.value === "number") {
    return retry.value;
  }
  return undefined;
}

function durationBetween(
  startedAt: string | null | undefined,
  completedAt: string | null | undefined,
): number | undefined {
  if (!startedAt || !completedAt) {
    return undefined;
  }
  const start = Date.parse(startedAt);
  const end = Date.parse(completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return undefined;
  }
  return end - start;
}

function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (minutes < 60) {
    return rem ? `${minutes}m ${rem}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin ? `${hours}h ${remMin}m` : `${hours}h`;
}

function formatActivityWhen(value: number | string | undefined): string {
  const ms =
    typeof value === "number"
      ? value > 1_000_000_000_000
        ? value
        : value * 1000
      : typeof value === "string"
        ? Date.parse(value)
        : NaN;
  if (!Number.isFinite(ms) || !ms) {
    return "—";
  }
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCreatedAt(value: string): string {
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

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "section";
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function activeAttempt(row: { status: string }) {
  return runningStep(row.status) || pendingStep(row.status);
}

/** Prefer running (or sole) graph.specs entry; else newest attempt.spec_id. Never invent. */
export function resolveActiveSpecId(
  graph: Pick<CanopyGraphDetail, "specs">,
  attempts: Array<Pick<StepAttempt, "spec_id">>,
): string | undefined {
  const specs = graph.specs?.filter(s => s.id) ?? [];
  const running = specs.filter(s => isBusyGraphStatus(s.status));
  if (running.length >= 1) return running[0].id;
  if (specs.length === 1) return specs[0].id;
  return attempts.find(a => a.spec_id)?.spec_id;
}

// One reader per mounted graph. Only IDs returned by this graph can trigger detail reads.
export class StepReader {
  private evidence = new Map<string, CanopyNodeRunRecord>();
  private name = "";
  private incomplete = true;
  target(id: string) {
    const row = this.evidence.get(id);
    if (!row) throw new Error("Unknown attempt");
    const competing = this.incomplete || [...this.evidence.values()].some(other => conflicts(row, other));
    return { row, path: this.path, graph: this.graphId, name: this.name, project: this.projectHash, competing };
  }

  private attempts = new Map<string, StepAttempt>();
  private events = new Map<string, StepSnapshot["events"][number]>();
  private cursor?: number;
  private loaded = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private client: Pick<CanopyClient, "listGraphs" | "getGraph" | "listGraphNodeRuns" | "getNodeRun" | "listGraphEvents">,
    private projectHash: string,
    private path: string,
    private graphId: string,
  ) {}

  read(selected?: string, limit = 100): Promise<StepSnapshot> {
    // A reveal can arrive before the last hidden read has settled.
    const result = this.pending.then(() => this.snapshot(selected, limit));
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  private async snapshot(selected: string | undefined, limit: number, retry = true): Promise<StepSnapshot> {
    const id = this.graphId;
    const listed = (await this.client.listGraphs(this.path)).find(g => g.id === id);
    if (!listed || (listed.workdir && listed.workdir !== this.path)) {
      this.evidence.clear();
      throw new Error("Graph unavailable for this project");
    }
    const graph = await this.client.getGraph(id);
    if (graph.id !== id || (graph.workdir && graph.workdir !== this.path)) throw new Error("Unexpected graph");
    this.name = graph.name;
    const rows = new Map<string, CanopyNodeRunRecord>();
    let total = 0;
    let truncated = false;
    let hasOlder = false;
    const goal = Math.max(limit, this.evidence.size);
    for (let offset = 0; offset < 50000;) {
      const page = await this.client.listGraphNodeRuns(id, { offset, limit: 50, compact: false });
      if (page.graph_id !== id) throw new Error("Unexpected attempt history");
      if (offset && page.total !== total && retry) return this.snapshot(selected, limit, false);
      total = page.total;
      const before = rows.size;
      for (const row of page.runs) {
        if (!row.id || !row.node_id || (row.graph_id && row.graph_id !== id)) continue;
        const prior = rows.get(row.id);
        if (prior && (prior.node_id !== row.node_id || prior.execution_id !== row.execution_id)) throw new Error("Conflicting attempt");
        if (!prior) rows.set(row.id, row);
      }
      offset += page.runs.length;
      truncated = rows.size < total || (!!page.truncated && total <= page.runs.length);
      if (!truncated || rows.size === before || offset >= total) break;
      if (offset >= 50000) break;
      if (rows.size >= goal && (!selected || rows.has(selected))) {
        hasOlder = true;
        truncated = false;
        break;
      }
    }
    this.incomplete = truncated;
    const topology = buildGraphTopology(this.projectHash, graph, [...rows.values()], total);
    for (const node of topology.nodes) if (node.command) node.command = redact(node.command);
    const next = new Map<string, StepAttempt>();
    const finals = new Set<string>();
    for (const row of rows.values()) {
      const old = this.attempts.get(row.id);
      if (old && (old.node_id !== row.node_id || old.execution_id !== row.execution_id)) {
        throw new Error("Attempt identity changed");
      }
      row.platform ||= old?.platform;
      const finished = this.loaded && !!old && activeAttempt(old) && !activeAttempt(row);
      if (finished || old?.lookupError) finals.add(row.id);
      next.set(row.id, {
        status: row.status, platform: row.platform, node_name: redact(row.node_name),
        started_at: row.started_at, completed_at: row.completed_at, graph_id: row.graph_id,
        id: row.id, node_id: row.node_id, execution_id: row.execution_id,
        spec_id: row.spec_id ?? undefined,
        input: row.input ?? old?.input,
        prompt: row.prompt || old?.prompt,
        output: row.output ?? old?.output,
        result: row.result ?? old?.result,
        summary: row.summary ?? old?.summary,
        error: row.error ?? old?.error,
        blocker: row.blocker ?? old?.blocker,
        checked: finished ? false : old?.checked,
      });
    }
    if (truncated && selected && !next.has(selected)) {
      const pinned = this.attempts.get(selected);
      if (pinned) next.set(selected, pinned);
    }
    for (const [key, row] of rows) {
      const session = this.evidence.get(key)?.session_id;
      if (session && row.session_id && session !== row.session_id) throw new Error("Session changed");
      if (session) row.session_id = session;
    }
    this.evidence = rows;
    const attempts = [...next.values()];
    const running = attempts.find(a => runningStep(a.status));
    const activeExecutionId = graph.active_execution_id;
    // While starting, a previous completed spec is not evidence for the new run.
    const busy = processorBusy({ status: listed.status, blocked: !!listed.blocked });
    const runningSpec = graph.specs?.find(s => isBusyGraphStatus(s.status))?.id;
    const verifiedExecution = activeExecutionId ?? (busy && (!runningSpec || runningSpec === running?.spec_id)
      ? running?.execution_id : undefined);
    const activeSpecId = busy
      ? attempts.find(a => verifiedExecution && a.execution_id === verifiedExecution && a.spec_id)?.spec_id
        ?? runningSpec
        ?? (!running?.execution_id ? running?.spec_id : undefined)
      : resolveActiveSpecId(graph, attempts);
    const current = currentAttempts(attempts, verifiedExecution);
    const target = selected ? next.get(selected) : initialAttempt(topology, current);
    if (target && (!target.checked || activeAttempt(target))) finals.add(target.id);
    await Promise.all([...finals].map(key => this.detail(next.get(key)!)));
    this.attempts = next;
    this.loaded = true;

    let eventError: string | undefined;
    let more = false;
    try {
      const page = await this.client.listGraphEvents(id, { sinceId: this.cursor, limit: 100 });
      if (page.graph_id !== id) throw new Error("Unexpected event history");
      for (const event of page.events) {
        const key = String(event.id);
        if (!key) continue;
        this.events.set(key, {
          id: key,
          message: redact([event.created_at, event.kind, event.message].filter(Boolean).join(" · ")),
          attemptId: event.node_run_id,
        });
      }
      more = page.events.length >= 100 && page.next_since_id !== undefined && page.next_since_id !== this.cursor;
      this.cursor = page.next_since_id ?? this.cursor;
    } catch {
      eventError = "Progress refresh failed";
    }
    return {
      topology, attempts: attempts.map(a => ({ ...a, input: clean(a.input), prompt: clean(a.prompt),
        output: clean(a.output), result: clean(a.result),
        summary: clean(a.summary), error: clean(a.error), blocker: clean(a.blocker) })),
      activeExecutionId: verifiedExecution, activeSpecId, truncated, hasOlder, blocker: clean(listed.blocker ?? graph.blocker),
      events: [...this.events.values()], eventError,
      live: more || current.some(activeAttempt) ||
        /^(running|active|queued|pending|blocked|awaiting_approval)$/i.test(listed.status),
      pendingApproval: graph.pendingApproval ? {
        ...graph.pendingApproval,
        prompt: typeof graph.pendingApproval.prompt === "string"
          ? clean(graph.pendingApproval.prompt) : undefined,
      } : undefined,
    };
  }

  private async detail(row: StepAttempt) {
    try {
      const info = await this.client.getNodeRun(row.id);
      if (info) {
        if (info.id !== row.id || (info.node_id != null && info.node_id !== row.node_id) ||
            (info.graph_id != null && info.graph_id !== this.graphId) ||
            (info.execution_id != null && row.execution_id && info.execution_id !== row.execution_id)) {
          this.evidence.delete(row.id);
          throw new Error("Unexpected attempt");
        }
        const source = this.evidence.get(row.id);
        if (source && info.session_id) {
          if (source.session_id && source.session_id !== info.session_id) {
            this.evidence.delete(row.id);
            throw new Error("Conflicting session");
          }
          source.session_id = info.session_id;
        }
        row.platform ||= info.platform;
        if (source) source.platform = row.platform;
        row.input = info.input ?? row.input;
        row.prompt = info.prompt || row.prompt;
        row.output = info.output ?? row.output;
        row.result = info.result ?? row.result;
        row.summary = info.summary ?? row.summary;
        row.error = info.error ?? row.error;
        row.blocker = info.blocker ?? row.blocker;
      }
      row.checked = true;
      row.lookupError = undefined;
    } catch {
      row.lookupError = "Output refresh failed";
      row.checked = false;
    }
  }
}
