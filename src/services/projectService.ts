import { EventEmitter } from "events";
import type { CanopyItem } from "@shared/protocol";
import {
  CanopyClient,
  type CanopyGraphRecord,
  type CanopyProjectRecord,
  type CanopySpecRecord,
  type DaemonStatus,
} from "./canopyClient";
import type { Logger } from "../output/logger";
import { accumulateSpecCounts, emptyCounts, type ProjectSpecCounts } from "./specCounts";

export type { ProjectSpecCounts };

export interface CanopyProject extends CanopyProjectRecord {
  counts: ProjectSpecCounts;
}

export type ConnectionState = "connected" | "disconnected" | "connecting";

export class ProjectService {
  private readonly emitter = new EventEmitter();
  private projects: CanopyProject[] = [];
  private filter = "";
  private connection: ConnectionState = "connecting";
  private connectionError: string | undefined;
  private refreshError: string | undefined;
  private daemonStatus: DaemonStatus | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private lastSuccessfulRefreshAt?: number;
  private refreshPending = false;
  private refreshInFlight: Promise<void> | undefined;
  private disposed = false;
  private afterAdd?: (projectHash: string) => Promise<void>;

  constructor(
    private readonly logger: Logger,
    private readonly client: CanopyClient,
    private readonly pollIntervalMs: number,
  ) {}

  /** Host hook after a successful register. Overview cannot be injected here. */
  setAfterAdd(handler: (projectHash: string) => Promise<void>): void {
    this.afterAdd = handler;
  }

  getClient(): CanopyClient {
    return this.client;
  }

  getDaemonStatus(): DaemonStatus | undefined {
    return this.daemonStatus;
  }

  start(): void {
    void this.refresh();
    this.pollTimer = setInterval(() => {
      void this.refresh();
    }, this.pollIntervalMs);
  }

  dispose(): void {
    this.disposed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.client.resetSession();
  }

  getConnection(): ConnectionState {
    return this.connection;
  }

  getConnectionError(): string | undefined {
    return this.connectionError;
  }

  getRefreshError(): string | undefined {
    return this.refreshError;
  }

  getFilter(): string {
    return this.filter;
  }

  setFilter(value: string): void {
    this.filter = value.trim();
    this.emitter.emit("changed");
  }

  trackedProjects(): readonly CanopyProject[] { return this.projects; }

  getProjects(): CanopyProject[] {
    const needle = this.filter.toLowerCase();
    const list = needle
      ? this.projects.filter(
          (p) =>
            p.name.toLowerCase().includes(needle) ||
            p.path.toLowerCase().includes(needle) ||
            (p.description ?? "").toLowerCase().includes(needle),
        )
      : this.projects;
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }

  getProject(hashOrId: string): CanopyProject | undefined {
    const id = hashOrId.replace(/^project:/, "");
    return this.projects.find((p) => p.workdir_hash === id);
  }

  /** Compatibility shape for webview/panel consumers. */
  getItems(): CanopyItem[] {
    return this.getProjects().map(projectToItem);
  }

  getItem(id: string): CanopyItem | undefined {
    const project = this.getProject(id);
    return project ? projectToItem(project) : undefined;
  }

  onChanged(listener: () => void): () => void {
    this.emitter.on("changed", listener);
    return () => this.emitter.off("changed", listener);
  }

  onConnectionChanged(listener: () => void): () => void {
    this.emitter.on("connection", listener);
    return () => this.emitter.off("connection", listener);
  }

  getLastSuccessfulRefreshAt(): number | undefined {
    return this.lastSuccessfulRefreshAt;
  }

  isRefreshing(): boolean {
    return this.refreshInFlight !== undefined;
  }

  onRefreshStateChanged(listener: () => void): () => void {
    this.emitter.on("refreshState", listener);
    return () => this.emitter.off("refreshState", listener);
  }

  async refresh(): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.refreshPending = false;
    this.refreshInFlight = this.doRefresh().finally(() => {
      this.refreshInFlight = undefined;
      this.emitter.emit("refreshState");
    });
    this.emitter.emit("refreshState");
    return this.refreshInFlight;
  }

  // An older poll may already have read stale data. The first waiter starts
  // the next pull and clears the flag. Other writers share that pull.
  async refreshAfterWrite(): Promise<void> {
    this.refreshPending = true;
    if (this.refreshInFlight) await this.refreshInFlight;
    return this.refreshPending ? this.refresh() : this.refreshInFlight;
  }

  async addProject(projectPath: string): Promise<CanopyProject> {
    const registered = await this.client.registerProject(projectPath);
    this.logger.info(`Registered project ${registered.name}`, registered.path);
    await this.refreshAfterWrite();
    const project = this.getProject(registered.workdir_hash) ?? {
      ...registered,
      counts: emptyCounts(),
    };
    if (this.afterAdd) {
      try {
        await this.afterAdd(registered.workdir_hash);
      } catch (err) {
        this.logger.warn(
          "Graph queue ensure after add failed",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    return project;
  }

  async removeProject(projectHash: string): Promise<void> {
    await this.client.unregisterProject(projectHash);
    this.logger.info(`Unregistered project ${projectHash}`);
    await this.refreshAfterWrite();
  }

  private async doRefresh(): Promise<void> {
    const status = await this.client.status();
    this.daemonStatus = status;
    const nextConnection: ConnectionState = status.connected
      ? "connected"
      : "disconnected";
    const connectionChanged =
      nextConnection !== this.connection ||
      status.error !== this.connectionError;

    this.connection = nextConnection;
    this.connectionError = status.error;

    if (!status.connected) {
      const hadRefreshError = this.refreshError !== undefined;
      this.refreshError = undefined;
      this.logger.debug("Canopy daemon offline", status.error ?? "");
      if (connectionChanged) {
        this.emitter.emit("connection");
      }
      if (connectionChanged || hadRefreshError) {
        this.emitter.emit("changed");
      }
      return;
    }

    try {
      const [records, specs, graphs] = await Promise.all([
        this.client.listProjects(),
        this.client.listAllSpecs(),
        this.client.listGraphs(),
      ]);

      this.projects = records.map((record) => ({
        ...record,
        counts: countsForProject(record, specs, graphs),
      }));
      this.refreshError = undefined;
      this.lastSuccessfulRefreshAt = Date.now();

      if (connectionChanged) {
        this.emitter.emit("connection");
      }
      this.emitter.emit("changed");
    } catch (err) {
      this.refreshError = err instanceof Error ? err.message : String(err);
      this.logger.warn("Failed to refresh Canopy projects", this.refreshError);
      if (connectionChanged) {
        this.emitter.emit("connection");
      }
      this.emitter.emit("changed");
    }
  }
}

export function countsForProject(
  project: CanopyProjectRecord,
  specs: CanopySpecRecord[],
  graphs: CanopyGraphRecord[],
): ProjectSpecCounts {
  const projectGraphIds = new Set(
    graphs
      .filter((g) => g.workdir === project.path)
      .map((g) => g.id)
      .filter(Boolean),
  );

  const counts = emptyCounts();
  for (const spec of specs) {
    if (!specBelongsToProject(spec, project.path, projectGraphIds)) {
      continue;
    }
    accumulateSpecCounts(counts, spec.status);
  }
  return counts;
}

export function specBelongsToProject(
  spec: CanopySpecRecord,
  projectPath: string,
  projectGraphIds: Set<string>,
): boolean {
  if (spec.workdir === projectPath) {
    return true;
  }
  if (spec.graph_id && projectGraphIds.has(spec.graph_id)) {
    return true;
  }
  return false;
}

function projectToItem(project: CanopyProject): CanopyItem {
  const { active, queued, done } = project.counts;
  return {
    id: project.workdir_hash,
    label: project.name,
    description: `${active} / ${queued} / ${done}`,
  };
}
