import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import type { Logger } from "../output/logger";
import {
  CANOPY_HOME_HINT,
  resolveCanopyHome,
  windowsPathToWsl,
  wslArgs,
  type CanopyHome,
} from "./canopyHome";
import {
  resolveDaemonEndpoint,
  type DaemonEndpointResult,
  type DaemonEndpointSettings,
} from "./daemonEndpoint";
import type { GraphPendingApproval } from "@shared/protocol";

export interface CanopyProjectRecord {
  name: string;
  path: string;
  workdir_hash: string;
  description?: string | null;
  tags?: string[] | null;
}

export interface CanopySpecRecord {
  id: string;
  name: string;
  status: string;
  workdir?: string | null;
  graph_id?: string | null;
  code?: string | null;
  scope?: string | null;
  type?: string | null;
  description?: string | null;
  commit_message?: string | null;
}

export interface CanopySpecNoteRecord {
  owner_id?: string | null;
  owner_kind?: string | null;
  owner_name?: string | null;
  author_model?: string | null;
  author_platform?: string | null;
  body: string;
  updated_at?: string | null;
}

export interface CanopyGraphRouteRecord {
  label: string;
  description?: string;
  fallback?: boolean;
  edge_id?: string;
  to_node?: string;
}

export interface CanopyGraphNodeRecord {
  id: string;
  name: string;
  kind: string;
  position?: number | null;
  config?: Record<string, unknown> | null;
  infra_config?: Record<string, unknown> | null;
  routes?: CanopyGraphRouteRecord[];
}

export interface CanopyGraphEdgeRecord {
  id: string;
  from_node: string;
  to_node: string;
  condition?: string | null;
  route?: string;
}

export interface CanopyGraphEnsembleMemberRecord {
  node_id: string;
  position: number;
}

export interface CanopyGraphEnsembleRecord {
  id: string;
  name: string;
  kind?: string;
  join_node_id?: string;
  members: CanopyGraphEnsembleMemberRecord[];
}

/** Spec binding returned on graph.get; used for Run-progress scope. */
export interface CanopyGraphSpecRef {
  id: string;
  status: string;
  name?: string;
  code?: string | null;
  current_node?: string | null;
}

export interface CanopyGraphDetail {
  active_execution_id?: string;
  id: string;
  name: string;
  status: string;
  workdir?: string | null;
  archived?: boolean;
  blocked?: boolean;
  blocker?: string | null;
  current_node?: string | null;
  created_at?: string | null;
  queue?: { id?: string; name?: string } | null;
  /** Ordered specs from graph.get when present. */
  specs?: CanopyGraphSpecRef[];
  /** Mapped 3.3 pending_approval. Missing, null, or invalid payloads stay undefined. */
  pendingApproval?: GraphPendingApproval;
  nodes: CanopyGraphNodeRecord[];
  edges: CanopyGraphEdgeRecord[];
  /** Mapped graph.ensembles. Missing payloads become []. */
  ensembles?: CanopyGraphEnsembleRecord[];
}

export interface CanopyNodeRunRecord {
  input?: unknown;
  prompt?: string;
  session_id?: string;
  graph_id?: string;
  execution_id?: string;
  blocker?: unknown;
  result?: unknown;
  id: string;
  node_id: string;
  node_name: string;
  status: string;
  iteration?: number | null;
  spec_id?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  model?: string | null;
  platform?: string | null;
  error?: string | null;
  summary?: string | null;
  output?: unknown;
}

export interface CanopyNodeRunsPage {
  graph_id: string;
  total: number;
  runs: CanopyNodeRunRecord[];
  omitted?: number;
  truncated?: boolean;
}

export interface CanopyGraphEventRecord {
  node_run_id?: string;
  id: number | string;
  kind: string;
  message: string;
  created_at?: string | null;
  node_name?: string | null;
  spec_name?: string | null;
  payload?: unknown;
}

export interface CanopyGraphEventsPage {
  graph_id: string;
  events: CanopyGraphEventRecord[];
  next_since_id?: number;
}

export interface CanopyGraphRecord {
  id: string;
  name: string;
  status: string;
  workdir?: string | null;
  archived?: boolean;
  blocked?: boolean;
  blocker?: string | null;
  current_node?: string | null;
  current_spec?: string | null;
  created_at?: string | null;
  queue?: { id?: string; name?: string } | null;
  /** Mapped 3.3 pending_approval. Missing, null, or invalid payloads stay undefined. */
  pendingApproval?: GraphPendingApproval;
}

export interface CanopyQueueRecord {
  id: string;
  name: string;
}

export interface CanopyActivityRecord {
  id: string | number;
  created_at?: number | string;
  kind?: string;
  message: string;
  source?: string;
  source_id?: string;
  workdir?: string | null;
}

export interface CanopyKnowledgeRecord {
  id: string;
  title: string;
  body: string;
  kind?: string;
  project_hash?: string | null;
  via_project?: string | null;
  via_relation?: string | null;
  tags?: string[] | null;
  importance?: string | null;
  updated_at?: string | null;
}

export interface CanopyProjectContext {
  activity: CanopyActivityRecord[];
  project_knowledge: CanopyKnowledgeRecord[];
}

export interface DaemonStatus {
  connected: boolean;
  raw?: string;
  version?: string;
  port?: number;
  host?: string;
  local?: boolean;
  error?: string;
}

export type CanopyClientTarget = number | DaemonEndpointSettings;

interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: number;
  result: unknown;
}

interface JsonRpcError {
  jsonrpc: "2.0";
  id: number;
  error: { code: number; message: string };
}

export class CanopyClient {
  private sessionId: string | undefined;
  private nextId = 1;
  private readonly port: number;
  private readonly resolved: DaemonEndpointResult;

  constructor(
    private readonly logger: Logger,
    target: CanopyClientTarget,
  ) {
    const settings: DaemonEndpointSettings =
      typeof target === "number"
        ? { daemonUrl: "", daemonPort: target }
        : { daemonUrl: target.daemonUrl ?? "", daemonPort: target.daemonPort };
    this.resolved = resolveDaemonEndpoint(settings);
    this.port = this.resolved.ok
      ? (this.resolved.port ?? settings.daemonPort ?? 7755)
      : (settings.daemonPort ?? 7755);
  }

  get endpoint(): string {
    if (!this.resolved.ok) {
      throw new Error(this.resolved.error);
    }
    return this.resolved.mcpUrl;
  }

  async status(): Promise<DaemonStatus> {
    if (!this.resolved.ok) {
      return { connected: false, error: this.resolved.error };
    }
    try {
      const text = await this.callToolText("agent", { action: "status" });
      const version = text.match(/canopy v([\d.]+)/)?.[1];
      const portMatch = text.match(/Port:\s*(\d+)/);
      return {
        connected: true,
        raw: text,
        version,
        port: portMatch ? Number(portMatch[1]) : this.port,
        host: this.resolved.host,
        local: this.resolved.local,
      };
    } catch (err) {
      return {
        connected: false,
        host: this.resolved.host,
        local: this.resolved.local,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async searchProjects(query = ""): Promise<CanopyProjectRecord[]> {
    const raw = await this.callToolJson("project", {
      action: "search",
      query,
    });
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        name: String(r.name ?? ""),
        path: String(r.path ?? ""),
        workdir_hash: String(r.workdir_hash ?? r.project_hash ?? ""),
        description: (r.description as string | null | undefined) ?? null,
        tags: (r.tags as string[] | null | undefined) ?? null,
      };
    });
  }

  /**
   * Lists the registry through the daemon (`project` action `list`, Canopy 3.4).
   * Older daemons do not know the action; only then is the sqlite table read.
   */
  async listProjects(): Promise<CanopyProjectRecord[]> {
    try {
      return mapProjectList(await this.callToolJson("project", { action: "list" }));
    } catch (err) {
      if (!isUnknownAction(err, "list")) throw err;
    }
    const home = await resolveCanopyHome();
    return readProjectRegistry(path.join(home.dir, "background_agents.db"), home.wsl);
  }

  async registerProject(projectPath: string): Promise<CanopyProjectRecord> {
    const raw = (await this.callToolJson("project", {
      action: "register",
      path: projectPath,
    })) as Record<string, unknown>;
    return {
      name: String(raw.name ?? path.basename(projectPath)),
      path: String(raw.path ?? projectPath),
      workdir_hash: String(raw.workdir_hash ?? ""),
      description: null,
      tags: null,
    };
  }

  /**
   * Removes a project through the daemon (`project` action `unregister`,
   * Canopy 3.4). Older daemons do not know the action; only then is the row
   * deleted from the sqlite table.
   */
  async unregisterProject(projectHash: string): Promise<void> {
    try {
      await this.callToolJson("project", { action: "unregister", project_hash: projectHash });
    } catch (err) {
      if (!isUnknownAction(err, "unregister")) throw err;
      await unregisterFromDatabase(projectHash);
    }

    try {
      await this.callToolJson("intelligence_admin", {
        action: "delete_node",
        node_id: `project:${projectHash}`,
      });
    } catch (err) {
      this.logger.debug(
        "intelligence project node delete skipped",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  async deleteKnowledgeEntry(projectHash: string, entryId: string): Promise<void> {
    if (!projectHash.trim() || !entryId.trim() || entryId.trim().startsWith("project:")) {
      throw new Error("Invalid knowledge entry.");
    }
    await this.callToolJson("intelligence_admin", {
      action: "delete_node",
      node_id: entryId,
      project_hash: projectHash,
    });
  }

  async listSpecs(options?: {
    workdir?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): Promise<CanopySpecRecord[]> {
    const limit = options?.limit ?? 200;
    const offset = options?.offset ?? 0;
    const raw = (await this.callToolJson("spec", {
      action: "list",
      workdir: options?.workdir ?? null,
      status: options?.status ?? null,
      limit,
      offset,
      include_descriptions: false,
    })) as { specs?: unknown[] };

    const specs = Array.isArray(raw.specs) ? raw.specs : [];
    return specs.map((row) => mapSpec(row));
  }

  async listAllSpecs(): Promise<CanopySpecRecord[]> {
    const all: CanopySpecRecord[] = [];
    let offset = 0;
    const limit = 200;
    for (;;) {
      const page = await this.listSpecs({ limit, offset });
      all.push(...page);
      if (page.length < limit) {
        break;
      }
      offset += limit;
    }
    return all;
  }

  async listGraphs(workdir?: string): Promise<CanopyGraphRecord[]> {
    const raw = await this.callToolJson("graph", {
      action: "list",
      workdir: workdir ?? null,
    });
    const rows = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { graphs?: unknown[] })?.graphs)
        ? ((raw as { graphs: unknown[] }).graphs)
        : undefined;
    if (!rows) throw new Error("Invalid graph list");
    return rows.map((row) => {
      const r = row as Record<string, unknown>;
      const queue = r.queue as { id?: string; name?: string } | null | undefined;
      return {
        id: String(r.id ?? ""),
        name: String(r.name ?? ""),
        status: String(r.status ?? ""),
        workdir: (r.workdir as string | null | undefined) ?? null,
        archived: Boolean(r.archived),
        blocked: Boolean(r.blocked),
        blocker: (r.blocker as string | null | undefined) ?? null,
        current_node: (r.current_node as string | null | undefined) ?? null,
        current_spec: (r.current_spec as string | null | undefined) ?? null,
        created_at: (r.created_at as string | null | undefined) ?? null,
        queue: queue
          ? { id: queue.id, name: queue.name }
          : null,
        pendingApproval: mapPendingApproval(r.pending_approval),
      };
    });
  }

  async createQueue(name: string): Promise<string> {
    const raw = await this.callToolJson("queue", { action: "create", name }) as {
      id?: unknown; queue_id?: unknown; queue?: { id?: unknown };
    };
    const id = raw?.queue?.id ?? raw?.queue_id ?? raw?.id;
    if (typeof id !== "string" || !id.trim()) throw new Error("Missing created queue ID");
    return id;
  }

  async listQueues(): Promise<CanopyQueueRecord[]> {
    const raw = await this.callToolJson("queue", { action: "list" });
    const rows = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { queues?: unknown[] })?.queues)
        ? ((raw as { queues: unknown[] }).queues)
        : undefined;
    if (!rows) throw new Error("Invalid queue list");
    const seen = new Set<string>();
    return rows.map((row) => {
      const r = row as Record<string, unknown>;
      if (typeof r?.id !== "string" || !r.id.trim() || seen.has(r.id)) {
        throw new Error("Invalid queue ID");
      }
      seen.add(r.id);
      return { id: r.id, name: String(r.name || r.id) };
    });
  }

  async listQueueMembers(queueId: string): Promise<import("@shared/protocol").QueueMember[]> {
    const raw = await this.callToolJson("queue", { action: "list", queue_id: queueId });
    const queue = (raw as { queue?: { id?: unknown; total_members?: unknown; members?: unknown } })?.queue;
    if (queue?.id !== queueId || !Array.isArray(queue.members) ||
        queue.members.length !== queue.total_members) {
      throw new Error("Incomplete or mismatched queue");
    }
    const seen = new Set<string>();
    return queue.members.map((row) => {
      const member = row as Record<string, unknown>;
      if (typeof member?.id !== "string" || !member.id.trim() || seen.has(member.id) ||
          typeof member.name !== "string" || typeof member.status !== "string") {
        throw new Error("Invalid queue member");
      }
      seen.add(member.id);
      return { id: member.id, name: member.name, status: member.status };
    });
  }

  async reorderQueue(queueId: string, ids: string[]): Promise<void> {
    await this.callToolJson("queue", { action: "reorder", queue_id: queueId, spec_ids: ids });
  }

  async queueRemoveSpec(queueId: string, specId: string): Promise<void> {
    await this.callToolJson("queue", { action: "remove_spec", queue_id: queueId, spec_id: specId });
  }

  async reopenSkippedSpec(specId: string): Promise<void> {
    await this.callToolText("spec_edit", {
      action: "set_status",
      spec_id: specId,
      status: "pending",
      reason: "Re-queue spec from Ops Backlog",
    });
  }

  /** Add a standalone spec to a queue; membership keeps the graph binding intact. */
  async queueAddSpec(queueId: string, specId: string): Promise<void> {
    await this.callToolJson("queue", {
      action: "add_spec",
      queue_id: queueId,
      spec_id: specId,
    });
  }

  /**
   * Launch a graph against a queue's pending specs.
   * Returns daemon `execution_id` when present; never invents one.
   */
  async graphControlRun(
    graphId: string,
    options?: { queueId?: string; workdir?: string },
  ): Promise<{ executionId?: string; status?: string; raw: unknown }> {
    const raw = await this.callToolJson("graph_control", {
      action: "run",
      graph_id: graphId,
      queue_id: options?.queueId ?? null,
      workdir: options?.workdir ?? null,
    });
    const record =
      raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const nested =
      record.execution && typeof record.execution === "object"
        ? (record.execution as Record<string, unknown>)
        : record.run && typeof record.run === "object"
          ? (record.run as Record<string, unknown>)
          : record;
    // Only accept explicitly named execution_id — never treat a generic id as one.
    const executionId =
      typeof nested.execution_id === "string"
        ? nested.execution_id
        : typeof record.execution_id === "string"
          ? record.execution_id
          : undefined;
    return {
      executionId,
      status:
        typeof nested.status === "string"
          ? nested.status
          : typeof record.status === "string"
            ? record.status
            : undefined,
      raw,
    };
  }

  async graphControlApprove(graphId: string, comment?: string): Promise<void> {
    const trimmed = comment?.trim();
    await this.callToolJson("graph_control", {
      action: "approve",
      graph_id: graphId,
      ...(trimmed ? { comment: trimmed } : {}),
    });
  }

  async graphControlReject(graphId: string, comment?: string): Promise<void> {
    const trimmed = comment?.trim();
    await this.callToolJson("graph_control", {
      action: "reject",
      graph_id: graphId,
      ...(trimmed ? { comment: trimmed } : {}),
    });
  }

  async graphControlPause(graphId: string, interrupt?: boolean): Promise<void> {
    await this.callToolJson("graph_control", {
      action: "pause",
      graph_id: graphId,
      interrupt: interrupt ?? null,
    });
  }

  async graphControlContinue(
    graphId: string,
    mode: "retry_current_node" | "skip_next_spec" | "run_from_node",
    options?: { nodeId?: string; specId?: string },
  ): Promise<void> {
    await this.callToolJson("graph_control", {
      action: "continue",
      graph_id: graphId,
      mode,
      node_id: options?.nodeId ?? null,
      spec_id: options?.specId ?? null,
    });
  }

  async graphControlReset(
    graphId: string,
    options?: { specs?: string[]; clearNotes?: boolean },
  ): Promise<void> {
    await this.callToolJson("graph_control", {
      action: "reset",
      graph_id: graphId,
      specs: options?.specs ?? null,
      clear_notes: options?.clearNotes ?? false,
    });
  }

  async getSpec(specId: string): Promise<CanopySpecRecord> {
    const raw = await this.callToolJson("spec", {
      action: "get",
      spec_id: specId,
    });
    return mapSpec(raw);
  }

  async getSpecNotes(specId: string): Promise<CanopySpecNoteRecord[]> {
    const raw = await this.callToolJson("spec", {
      action: "notes",
      spec_id: specId,
    });
    const rows = Array.isArray(raw) ? raw : [];
    return rows.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        owner_id: (r.owner_id as string | null | undefined) ?? null,
        owner_kind: (r.owner_kind as string | null | undefined) ?? null,
        owner_name: (r.owner_name as string | null | undefined) ?? null,
        author_model: (r.author_model as string | null | undefined) ?? null,
        author_platform:
          (r.author_platform as string | null | undefined) ?? null,
        body: String(r.body ?? ""),
        updated_at: (r.updated_at as string | null | undefined) ?? null,
      };
    });
  }

  async getGraph(graphId: string): Promise<CanopyGraphDetail> {
    const raw = (await this.callToolJson("graph", {
      action: "get",
      graph_id: graphId,
    })) as Record<string, unknown>;

    const queue = raw.queue as { id?: string; name?: string } | null | undefined;
    const graphDoc = (raw.graph as Record<string, unknown> | undefined) ?? raw;
    const nodesRaw = Array.isArray(graphDoc.nodes)
      ? graphDoc.nodes
      : Array.isArray(raw.nodes)
        ? raw.nodes
        : [];
    const edgesRaw = Array.isArray(graphDoc.edges)
      ? graphDoc.edges
      : Array.isArray(raw.edges)
        ? raw.edges
        : [];

    const specsRaw = Array.isArray(raw.specs) ? raw.specs : [];
    return {
      id: String(raw.id ?? graphDoc.id ?? graphId),
      active_execution_id: typeof raw.active_execution_id === "string" ? raw.active_execution_id : undefined,
      name: String(raw.name ?? ""),
      status: String(raw.status ?? ""),
      workdir: (raw.workdir as string | null | undefined) ?? null,
      archived: Boolean(raw.archived),
      blocked: Boolean(raw.blocked),
      blocker: (raw.blocker as string | null | undefined) ?? null,
      current_node: (raw.current_node as string | null | undefined) ?? null,
      created_at: (raw.created_at as string | null | undefined) ?? null,
      queue: queue ? { id: queue.id, name: queue.name } : null,
      specs: specsRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: String(r.id ?? ""),
          status: String(r.status ?? ""),
          name: typeof r.name === "string" ? r.name : undefined,
          code: (r.code as string | null | undefined) ?? null,
          current_node: (r.current_node as string | null | undefined) ?? null,
        };
      }).filter((s) => s.id),
      pendingApproval: mapPendingApproval(raw.pending_approval),
      ensembles: mapGraphEnsembles(raw),
      nodes: nodesRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: String(r.id ?? ""),
          name: String(r.name ?? ""),
          kind: String(r.kind ?? "other"),
          position: (r.position as number | null | undefined) ?? null,
          config: (r.config as Record<string, unknown> | null | undefined) ?? null,
          infra_config:
            (r.infra_config as Record<string, unknown> | null | undefined) ??
            null,
          routes: mapGraphRoutes(r.routes),
        };
      }),
      edges: edgesRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: String(r.id ?? `${r.from_node}->${r.to_node}`),
          from_node: String(r.from_node ?? r.from ?? ""),
          to_node: String(r.to_node ?? r.to ?? ""),
          condition: (r.condition as string | null | undefined) ?? "always",
          route: typeof r.route === "string" && r.route.length > 0 ? r.route : undefined,
        };
      }),
    };
  }

  async getNodeRun(runId: string) {
    const raw = await this.callToolJson("graph", { action: "node_run", run_id: runId });
    if (raw === null || raw === "") return undefined;
    if (typeof raw !== "object") throw new Error("Invalid attempt response");
    const data = "run" in raw ? raw.run : "node_run" in raw ? raw.node_run : raw;
    if (data === null) return undefined;
    const row = data as Record<string, unknown>;
    if (row.id !== runId) throw new Error("Unexpected attempt ID");
    return {
      id: runId,
      session_id: typeof row.session_id === "string" ? row.session_id : undefined,
      node_id: row.node_id,
      graph_id: row.graph_id,
      execution_id: row.execution_id,
      input: row.input,
      prompt: typeof row.prompt === "string" ? row.prompt : undefined,
      platform: typeof row.platform === "string" ? row.platform.trim() : undefined,
      output: row.output ?? row.partial_output,
      result: row.result,
      summary: typeof row.summary === "string" ? row.summary : undefined,
      error: row.error,
      blocker: row.blocker,
    };
  }

  async listGraphNodeRuns(
    graphId: string,
    options?: {
      specId?: string;
      nodeId?: string;
      limit?: number;
      offset?: number;
      compact?: boolean;
    },
  ): Promise<CanopyNodeRunsPage> {
    const raw = (await this.callToolJson("graph", {
      action: "node_runs",
      graph_id: graphId,
      spec_id: options?.specId ?? null,
      node_id: options?.nodeId ?? null,
      limit: options?.limit ?? 50,
      offset: options?.offset ?? 0,
      compact: options?.compact ?? false,
    })) as Record<string, unknown>;

    if (!Array.isArray(raw?.runs)) throw new Error("Invalid graph attempts response");
    const runsRaw = raw.runs;
    return {
      graph_id: String(raw.graph_id ?? graphId),
      total: Number(raw.total ?? runsRaw.length),
      omitted: typeof raw.omitted === "number" ? raw.omitted : undefined,
      truncated: Boolean(raw.truncated),
      runs: runsRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: String(r.id ?? ""),
          node_id: String(r.node_id ?? ""),
          node_name: String(r.node_name ?? ""),
          status: String(r.status ?? ""),
          iteration: (r.iteration as number | null | undefined) ?? null,
          spec_id: (r.spec_id as string | null | undefined) ?? null,
          started_at: (r.started_at as string | null | undefined) ?? null,
          completed_at: (r.completed_at as string | null | undefined) ?? null,
          model: (r.model as string | null | undefined) ?? null,
          platform: typeof r.platform === "string" ? r.platform.trim() : null,
          error: (r.error as string | null | undefined) ?? null,
          summary: (r.summary as string | null | undefined) ?? null,
          graph_id: typeof r.graph_id === "string" ? r.graph_id : undefined,
          session_id: typeof r.session_id === "string" ? r.session_id : undefined,
          execution_id: typeof r.execution_id === "string" ? r.execution_id : undefined,
          blocker: r.blocker,
          result: r.result,
          input: r.input,
          prompt: typeof r.prompt === "string" ? r.prompt : undefined,
          output: r.output ?? r.partial_output,
        };
      }),
    };
  }

  async listGraphEvents(
    graphId: string,
    options?: {
      limit?: number;
      sinceId?: number;
      includePayload?: boolean;
      kinds?: string[];
      specId?: string;
    },
  ): Promise<CanopyGraphEventsPage> {
    const raw = (await this.callToolJson("graph", {
      action: "events",
      graph_id: graphId,
      limit: options?.limit ?? 100,
      since_id: options?.sinceId ?? null,
      include_payload: options?.includePayload ?? true,
      kinds: options?.kinds ?? null,
      spec_id: options?.specId ?? null,
    })) as Record<string, unknown>;

    const eventsRaw = Array.isArray(raw.events) ? raw.events : [];
    return {
      graph_id: String(raw.graph_id ?? graphId),
      next_since_id:
        typeof raw.next_since_id === "number" ? raw.next_since_id : undefined,
      events: eventsRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: (r.id as string | number | undefined) ?? "",
          kind: String(r.kind ?? "event"),
          message: String(r.message ?? ""),
          created_at: (r.created_at as string | null | undefined) ?? null,
          node_name: (r.node_name as string | null | undefined) ?? null,
          spec_name: (r.spec_name as string | null | undefined) ?? null,
          node_run_id: typeof r.node_run_id === "string" ? r.node_run_id : undefined,
          payload: r.payload,
        };
      }),
    };
  }

  async getProjectContext(
    projectHash: string,
    scope: "light" | "full" = "light",
  ): Promise<CanopyProjectContext> {
    const raw = (await this.callToolJson("intelligence_get_context", {
      scope,
      project_hash: projectHash,
    })) as Record<string, unknown>;

    const activityRaw = Array.isArray(raw.activity) ? raw.activity : [];
    const knowledgeRaw = raw.project_knowledge;
    if (!Array.isArray(knowledgeRaw)) {
      throw new Error("Invalid project knowledge response");
    }

    return {
      activity: activityRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: (r.id as string | number | undefined) ?? "",
          created_at: r.created_at as number | string | undefined,
          kind: r.kind as string | undefined,
          message: String(r.message ?? ""),
          source: r.source as string | undefined,
          source_id: r.source_id as string | undefined,
          workdir: (r.workdir as string | null | undefined) ?? null,
        };
      }),
      project_knowledge: knowledgeRaw.map((row) => mapKnowledge(row)),
    };
  }

  async searchKnowledge(
    projectHash: string,
    query: string,
    options?: { kind?: string; limit?: number },
  ): Promise<CanopyKnowledgeRecord[]> {
    const raw = await this.callToolJson("intelligence_search", {
      query,
      project_hash: projectHash,
      kind: options?.kind ?? null,
      limit: options?.limit ?? 50,
    });
    const rows = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { results?: unknown[] })?.results)
        ? ((raw as { results: unknown[] }).results)
        : Array.isArray((raw as { nodes?: unknown[] })?.nodes)
          ? ((raw as { nodes: unknown[] }).nodes)
          : [];
    return rows.map((row) => mapKnowledge(row));
  }

  resetSession(): void {
    this.sessionId = undefined;
  }

  private async readToken(): Promise<string> {
    const home = await resolveCanopyHome();
    const tokenPath = path.join(home.dir, "daemon.token");
    if (!fs.existsSync(tokenPath)) {
      throw new Error(`Missing daemon token at ${tokenPath}. ${CANOPY_HOME_HINT}`);
    }
    return fs.readFileSync(tokenPath, "utf8").trim();
  }

  private async ensureSession(): Promise<string> {
    if (this.sessionId) {
      return this.sessionId;
    }

    const { sessionId } = await this.rpc(
      {
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "canopy-ext", version: "0.1.0" },
        },
      },
      { requireSessionHeader: true },
    );

    if (!sessionId) {
      throw new Error("Canopy MCP did not return mcp-session-id");
    }
    this.sessionId = sessionId;

    await this.rpc(
      {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      },
      { sessionId: this.sessionId, allowEmpty: true },
    );

    return this.sessionId;
  }

  private async callToolText(
    name: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    const result = await this.callToolRaw(name, args);
    return extractText(result);
  }

  private async callToolJson(
    name: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const text = await this.callToolText(name, args);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }

  private async callToolRaw(
    name: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const sessionId = await this.ensureSession();
    try {
      const { body } = await this.rpc(
        {
          jsonrpc: "2.0",
          id: this.nextId++,
          method: "tools/call",
          params: { name, arguments: args },
        },
        { sessionId },
      );
      const result = (body as JsonRpcSuccess).result as {
        content?: Array<{ type: string; text?: string }>;
        isError?: boolean;
      };
      if (result?.isError) {
        throw new Error(extractText(result) || `Tool ${name} failed`);
      }
      return result;
    } catch (err) {
      this.sessionId = undefined;
      throw err;
    }
  }

  private async rpc(
    payload: Record<string, unknown>,
    options: {
      sessionId?: string;
      requireSessionHeader?: boolean;
      allowEmpty?: boolean;
    } = {},
  ): Promise<{ sessionId?: string; body: unknown }> {
    if (!this.resolved.ok) {
      throw new Error(this.resolved.error);
    }
    const token = await this.readToken();
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "x-canopy-agent-id": "canopy-ext",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(options.sessionId
          ? { "mcp-session-id": options.sessionId }
          : {}),
      },
      body: JSON.stringify(payload),
    });

    const sessionId =
      response.headers.get("mcp-session-id") ?? options.sessionId ?? undefined;

    if (options.requireSessionHeader && !sessionId) {
      throw new Error(`Canopy MCP initialize failed (${response.status})`);
    }

    const raw = await response.text();
    if (options.allowEmpty && (response.status === 202 || !raw.trim())) {
      return { sessionId, body: null };
    }

    if (!response.ok) {
      throw new Error(`Canopy MCP HTTP ${response.status}: ${raw.slice(0, 200)}`);
    }

    const message = parseSseJsonRpc(raw);
    if (!message) {
      if (options.allowEmpty) {
        return { sessionId, body: null };
      }
      throw new Error(`Unexpected MCP response: ${raw.slice(0, 200)}`);
    }

    if ("error" in message && message.error) {
      throw new Error(message.error.message);
    }

    return { sessionId, body: message };
  }
}

/** True when the daemon is too old to know this `project` action. */
function isUnknownAction(err: unknown, action: string): boolean {
  return err instanceof Error && err.message.startsWith(`Unknown action '${action}'`);
}

function mapProjectList(raw: unknown): CanopyProjectRecord[] {
  const projects = (raw as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) {
    throw new Error("Invalid project registry listing");
  }
  return projects.map((row) => mapProjectRegistryRow(row as ProjectRegistryRow));
}

async function unregisterFromDatabase(projectHash: string): Promise<void> {
  const home = await resolveCanopyHome();
  const dbPath = path.join(home.dir, "background_agents.db");
  if (!home.wsl && !fs.existsSync(dbPath)) {
    throw new Error(`Canopy database not found at ${dbPath}`);
  }
  const stdout = await runRegistryPython(UNREGISTER_SCRIPT, dbPath, [projectHash], home.wsl);
  if (!Number(stdout.trim())) {
    throw new Error(`No project registry row for hash ${projectHash}`);
  }
}

export interface ProjectRegistryRow {
  hash?: unknown;
  path?: unknown;
  name?: unknown;
  description?: unknown;
  tags?: unknown;
}

export function mapProjectRegistryRow(row: ProjectRegistryRow): CanopyProjectRecord {
  const projectPath = String(row.path ?? "");
  const rawName = row.name == null ? "" : String(row.name);
  return {
    workdir_hash: String(row.hash ?? ""),
    path: projectPath,
    name: rawName.length > 0 ? rawName : path.basename(projectPath),
    description: row.description == null ? null : String(row.description),
    tags: mapProjectRegistryTags(row.tags),
  };
}

function mapProjectRegistryTags(tags: unknown): string[] | null {
  if (tags == null) {
    return null;
  }
  if (Array.isArray(tags)) {
    return tags.every((tag) => typeof tag === "string") ? tags : null;
  }
  if (typeof tags !== "string" || tags.length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(tags) as unknown;
    if (!Array.isArray(parsed) || parsed.some((tag) => typeof tag !== "string")) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * The daemon database is read by python3's sqlite module. When the daemon runs
 * in WSL, the script runs inside WSL too: a WAL database must not be opened
 * over the \\wsl.localhost share. The Windows/UNC path is converted with
 * `wslpath` so a `canopy.home` override opens that directory, not only $HOME.
 */
const LIST_SCRIPT = "import json,os,sqlite3,sys; p=sys.argv[1]; "
  + "os.path.exists(p) or sys.exit('Canopy database not found at '+p); "
  + "conn=sqlite3.connect(p); conn.row_factory=sqlite3.Row; rows=conn.execute('SELECT hash, path, name, description, tags FROM projects').fetchall(); print(json.dumps([dict(row) for row in rows]))";
const UNREGISTER_SCRIPT = "import os,sqlite3,sys; p=sys.argv[1]; "
  + "os.path.exists(p) or sys.exit('Canopy database not found at '+p); "
  + "conn=sqlite3.connect(p); cur=conn.execute('DELETE from projects WHERE hash=?', (sys.argv[2],)); conn.commit(); print(cur.rowcount)";

function isLinuxAbsPath(dbPath: string): boolean {
  return dbPath.startsWith("/") && !dbPath.startsWith("//") && !dbPath.includes("\\");
}

async function registryDbPathForWsl(dbPath: string, distro: string | undefined): Promise<string> {
  if (isLinuxAbsPath(dbPath)) return dbPath;
  return windowsPathToWsl(dbPath, distro);
}

/**
 * Runs a python one-liner against the registry database and resolves with stdout.
 * Native runs use `dbPath` as given. WSL runs convert it with `wslpath` first.
 */
async function runRegistryPython(
  script: string,
  dbPath: string,
  extra: string[],
  wsl: CanopyHome["wsl"],
): Promise<string> {
  const resolvedPath = wsl ? await registryDbPathForWsl(dbPath, wsl.distro) : dbPath;
  const command = wsl ? "wsl.exe" : "python3";
  const args: string[] = wsl
    ? wslArgs(wsl.distro, ["python3", "-c", script, resolvedPath, ...extra])
    : ["-c", script, resolvedPath, ...extra];
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(err.trim() || `python registry helper exited ${code}`));
        return;
      }
      resolve(out);
    });
  });
}

export async function readProjectRegistry(
  dbPath: string,
  wsl?: CanopyHome["wsl"],
): Promise<CanopyProjectRecord[]> {
  if (!wsl && !fs.existsSync(dbPath)) {
    throw new Error(`Canopy database not found at ${dbPath}`);
  }

  const stdout = await runRegistryPython(LIST_SCRIPT, dbPath, [], wsl);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    throw new Error("Invalid project registry listing");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("Invalid project registry listing");
  }
  return parsed.map((row) => mapProjectRegistryRow(row as ProjectRegistryRow));
}

function mapPendingApproval(value: unknown): GraphPendingApproval | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const row = value as Record<string, unknown>;
  if (typeof row.node_name !== "string") {
    return undefined;
  }
  const pending: GraphPendingApproval = { nodeName: row.node_name };
  if (typeof row.prompt === "string") pending.prompt = row.prompt;
  if (row.artifacts !== undefined) pending.artifacts = row.artifacts;
  if (typeof row.run_id === "string") pending.runId = row.run_id;
  if (typeof row.node_id === "string") pending.nodeId = row.node_id;
  if (typeof row.spec_id === "string") pending.specId = row.spec_id;
  if (typeof row.requested_at === "string") pending.requestedAt = row.requested_at;
  return pending;
}

function mapGraphEnsembles(raw: Record<string, unknown>): CanopyGraphEnsembleRecord[] {
  const graphDoc = raw.graph && typeof raw.graph === "object" && !Array.isArray(raw.graph)
    ? raw.graph as Record<string, unknown>
    : undefined;
  const list = Array.isArray(graphDoc?.ensembles)
    ? graphDoc.ensembles
    : Array.isArray(raw.ensembles)
      ? raw.ensembles
      : [];
  const ensembles: CanopyGraphEnsembleRecord[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || row.id.length === 0) continue;
    if (typeof row.name !== "string" || row.name.length === 0) continue;
    const members: CanopyGraphEnsembleMemberRecord[] = [];
    if (Array.isArray(row.members)) {
      for (const member of row.members) {
        if (!member || typeof member !== "object" || Array.isArray(member)) continue;
        const rec = member as Record<string, unknown>;
        if (typeof rec.node_id !== "string" || rec.node_id.length === 0) continue;
        const position = typeof rec.position === "number" && Number.isFinite(rec.position)
          ? rec.position
          : members.length;
        members.push({ node_id: rec.node_id, position });
      }
    }
    members.sort((a, b) => a.position - b.position || a.node_id.localeCompare(b.node_id));
    const ensemble: CanopyGraphEnsembleRecord = {
      id: row.id,
      name: row.name,
      members,
    };
    if (typeof row.kind === "string" && row.kind.length > 0) ensemble.kind = row.kind;
    if (typeof row.join_node_id === "string" && row.join_node_id.length > 0) {
      ensemble.join_node_id = row.join_node_id;
    }
    ensembles.push(ensemble);
  }
  return ensembles;
}

function mapGraphRoutes(value: unknown): CanopyGraphRouteRecord[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const routes: CanopyGraphRouteRecord[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const row = item as Record<string, unknown>;
    if (typeof row.label !== "string" || row.label.length === 0) {
      continue;
    }
    const route: CanopyGraphRouteRecord = { label: row.label };
    if (typeof row.description === "string") {
      route.description = row.description;
    }
    if (typeof row.fallback === "boolean") {
      route.fallback = row.fallback;
    }
    if (typeof row.edge_id === "string") {
      route.edge_id = row.edge_id;
    }
    if (typeof row.to_node === "string") {
      route.to_node = row.to_node;
    }
    routes.push(route);
  }
  return routes;
}

function mapSpec(row: unknown): CanopySpecRecord {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id ?? ""),
    name: String(r.name ?? ""),
    status: String(r.status ?? ""),
    workdir: (r.workdir as string | null | undefined) ?? null,
    graph_id: (r.graph_id as string | null | undefined) ?? null,
    code: (r.code as string | null | undefined) ?? null,
    scope: (r.scope as string | null | undefined) ?? null,
    type: (r.type as string | null | undefined) ?? null,
    description: (r.description as string | null | undefined) ?? null,
    commit_message: (r.commit_message as string | null | undefined) ?? null,
  };
}

function knowledgeBody(row: Record<string, unknown>): string {
  if (typeof row.body === "string" && row.body.length > 0) {
    return row.body;
  }
  if (typeof row.body_excerpt === "string" && row.body_excerpt.length > 0) {
    return row.body_excerpt;
  }
  return "";
}

function mapKnowledge(row: unknown): CanopyKnowledgeRecord {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id ?? ""),
    title: String(r.title ?? ""),
    body: knowledgeBody(r),
    kind: r.kind as string | undefined,
    project_hash: (r.project_hash as string | null | undefined) ?? null,
    via_project: (r.via_project as string | null | undefined) ?? null,
    via_relation: (r.via_relation as string | null | undefined) ?? null,
    tags: (r.tags as string[] | null | undefined) ?? null,
    importance: (r.importance as string | null | undefined) ?? null,
    updated_at: (r.updated_at as string | null | undefined) ?? null,
  };
}

function extractText(result: unknown): string {
  if (!result || typeof result !== "object") {
    return String(result ?? "");
  }
  const content = (result as { content?: Array<{ type: string; text?: string }> })
    .content;
  if (!Array.isArray(content)) {
    return JSON.stringify(result);
  }
  return content
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n");
}

function parseSseJsonRpc(raw: string): JsonRpcSuccess | JsonRpcError | undefined {
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") {
      continue;
    }
    try {
      const parsed = JSON.parse(data) as JsonRpcSuccess | JsonRpcError;
      if (parsed && typeof parsed === "object" && "jsonrpc" in parsed) {
        return parsed;
      }
    } catch {
      // keep scanning
    }
  }

  try {
    return JSON.parse(raw) as JsonRpcSuccess | JsonRpcError;
  } catch {
    return undefined;
  }
}
