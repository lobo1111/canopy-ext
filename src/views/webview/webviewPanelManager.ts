import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  isTerminalSpec,
  processorBusy,
  selectedQueue, queueProcessor,
  type ProjectOverviewGraph,
  type ProjectOverviewSnapshot,
  PROJECT_HIDDEN_QUEUE_REASON,
} from "@shared/protocol";
import { afterQueueWrites, validChange, withQueueLock } from "../../services/queueMembershipService";
import type { ConversationService } from "../../services/conversation/service";
import * as vscode from "vscode";
import type {
  ExtToWebviewMessage,
  ProjectKnowledgeSnapshot,
  ProjectQueueRequest,
  QueueRequest,
  WebviewToExtMessage,
  WorkspaceTabId,
} from "@shared/protocol";
import { WEBVIEW_PANEL_TYPE } from "../../constants";
import type { ProjectService } from "../../services/projectService";
import type { ProjectOverviewService } from "../../services/projectOverviewService";
import type { ProjectWorkspaceService } from "../../services/projectWorkspaceService";
import type { Logger } from "../../output/logger";
import { notify } from "../../notifications/notify";
import { buildWebviewHtml } from "./webviewHtml";
import { WebviewMessenger } from "./webviewMessenger";

export interface ActiveProjectRef {
  hash: string;
  name: string;
}

interface ActivePanel {
  overviewRequest?: symbol;
  changingQueue?: boolean;
  pendingSpecWrites?: number;
  overviewDeferred?: boolean;
  /** Latest overview used for host success-toast labels (FEAT-64). */
  lastOverview?: ProjectOverviewSnapshot;
  /** Suppresses FIX-18 auto-Start retries for the same completed epoch (`queueId:graphId`). */
  advancedGraphs?: Map<string, string>;
  manualQueues?: Set<string>;
  cleanup?: {
    queueId: string;
    failures: NonNullable<ProjectOverviewSnapshot["removalFailures"]>;
    attempt: number;
  };
  /** Last overview failure toast key (overviewFailed / offline / queueError). */
  lastNotifiedOverviewError?: string;
  /** Last auto-cleanup removal failure toast key (`id:attempt`). */
  lastNotifiedRemovalKey?: string;
  knowledgeRequest?: symbol;
  knowledge?: ProjectKnowledgeSnapshot;
  removingKnowledge?: Map<string, string>;
  specRequest?: symbol;
  requestedSpecId?: string;
  steps?: { generation: string; graphId: string; reader: ReturnType<ProjectWorkspaceService["stepReader"]> };
  panel: vscode.WebviewPanel;
  messenger: WebviewMessenger;
  itemId: string;
  unsubscribers: Array<() => void>;
}

export class WebviewPanelManager implements vscode.Disposable {
  private readonly panels = new Map<string, ActivePanel>();
  private activeProject: ActiveProjectRef | undefined;
  private readonly activeProjectEmitter = new vscode.EventEmitter<
    ActiveProjectRef | undefined
  >();
  /** In-flight FEAT-5 actions keyed by projectHash:specId — ignore duplicate clicks. */
  private readonly pendingSpecActions = new Set<string>();

  readonly onActiveProjectChanged = this.activeProjectEmitter.event;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly projects: ProjectService,
    private readonly overview: ProjectOverviewService,
    private readonly workspace: ProjectWorkspaceService,
    private readonly logger: Logger,
    private readonly conversations?: ConversationService,
  ) {}

  getActiveProject(): ActiveProjectRef | undefined {
    return this.activeProject;
  }

  async openItem(itemId: string): Promise<void> {
    const item = this.projects.getItem(itemId);
    if (!item) {
      this.logger.warn(`Project not found: ${itemId}`);
      notify.warn(`Canopy project not found: ${itemId}`);
      return;
    }

    const existing = this.panels.get(itemId);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      this.setActiveProject({ hash: item.id, name: item.label });
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      WEBVIEW_PANEL_TYPE,
      `Canopy: ${item.label}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist", "webview")],
      },
    );

    panel.webview.html = buildWebviewHtml({
      extensionUri: this.extensionUri,
      webview: panel.webview,
      view: "panel",
      title: item.label,
    });

    const messenger = new WebviewMessenger(panel.webview, (msg) => {
      if (this.panels.get(itemId) === active) return this.handleMessage(itemId, msg);
    });

    const active: ActivePanel = {
      panel,
      messenger,
      itemId,
      unsubscribers: [],
    };
    this.panels.set(itemId, active);
    this.bindEvents(active);
    this.setActiveProject({ hash: item.id, name: item.label });

    panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        const current = this.projects.getItem(itemId);
        if (current) {
          this.setActiveProject({ hash: current.id, name: current.label });
        }
      } else if (this.activeProject?.hash === itemId) {
        this.recomputeActiveProject();
      }
    });

    panel.onDidDispose(() => {
      for (const off of active.unsubscribers) {
        off();
      }
      messenger.dispose();
      this.panels.delete(itemId);
      if (this.activeProject?.hash === itemId) {
        this.recomputeActiveProject();
      }
    });

    this.logger.info(`Opened webview panel for ${itemId}`);
  }

  dispose(): void {
    this.activeProjectEmitter.dispose();
    for (const active of this.panels.values()) {
      for (const off of active.unsubscribers) {
        off();
      }
      active.messenger.dispose();
      active.panel.dispose();
    }
    this.panels.clear();
  }

  private setActiveProject(project: ActiveProjectRef | undefined): void {
    const same =
      this.activeProject?.hash === project?.hash &&
      this.activeProject?.name === project?.name;
    if (same) {
      return;
    }
    this.activeProject = project;
    this.activeProjectEmitter.fire(project);
  }

  private recomputeActiveProject(): void {
    for (const active of this.panels.values()) {
      if (active.panel.active) {
        const item = this.projects.getItem(active.itemId);
        if (item) {
          this.setActiveProject({ hash: item.id, name: item.label });
          return;
        }
      }
    }
    const first = this.panels.values().next().value as ActivePanel | undefined;
    if (first) {
      const item = this.projects.getItem(first.itemId);
      if (item) {
        this.setActiveProject({ hash: item.id, name: item.label });
        return;
      }
    }
    this.setActiveProject(undefined);
  }

  private bindEvents(active: ActivePanel): void {
    active.unsubscribers.push(
      this.projects.onChanged(() => {
        active.messenger.post({
          type: "stateUpdated",
          items: this.projects.getItems(),
        });
        const item = this.projects.getItem(active.itemId);
        if (item) {
          active.messenger.post({ type: "itemUpdated", item });
        }
        // The spec action reconciles after updating manual queue state.
        if (active.pendingSpecWrites) active.overviewDeferred = true;
        else void this.pushOverview(active);
      }),
    );
  }

  private async handleMessage(
    itemId: string,
    message: WebviewToExtMessage,
  ): Promise<void> {
    const active = this.panels.get(itemId);
    if (!active) {
      return;
    }

    switch (message.type) {
      case "removeKnowledgeEntry":
        await this.removeKnowledgeEntry(active, message);
        break;
      case "manageQueues": {
        const request = message.request;
        if (request?.projectHash !== itemId || !request.requestId) return;
        const { projectHash, requestId, queueId } = request;
        try {
          const result = await this.workspace.manageQueues(request, async (member, queue) => {
            const answer = await vscode.window.showWarningMessage(
              `Remove “${member}” from “${queue}”? The spec will be kept.`,
              { modal: true }, "Remove",
            );
            return answer === "Remove" && this.panels.get(itemId) === active;
          });
          active.messenger.post({ type: "queuesResult", result });
        } catch (err) {
          const error = (err instanceof Error ? err.message : String(err)) || "Queue request failed";
          notify.error(error);
          active.messenger.post({ type: "queuesResult", result: { projectHash, requestId, queueId, error } });
        }
        break;
      }
      case "ready": {
        const item = this.projects.getItem(itemId);
        active.messenger.post({
          type: "init",
          view: "panel",
          item: item,
        });
        active.messenger.post({
          type: "stateUpdated",
          items: this.projects.getItems(),
        });
        await this.pushKnowledge(active, true);
        break;
      }
      case "retryRemoval": {
        const { retry } = message;
        const state = active.cleanup;
        if (!state || active.changingQueue || retry?.projectHash !== itemId ||
            retry.queueId !== state.queueId || !state.failures.some(f => f.id === retry.specId)) return;
        await this.pushOverview(active, false, retry.specId);
        break;
      }
      case "projectQueue": {
        const { request } = message;
        if (request?.projectHash !== itemId || !request.requestId) return;
        let error: string | undefined;
        try {
          if (active.changingQueue) throw new Error("Queue update already in progress");
          active.changingQueue = true;
          active.overviewRequest = undefined;
          try {
            const work = () => this.overview.manageProjectQueue(request);
            if (request.action === "hide" || request.action === "show") await withQueueLock(request.queueId, work);
            else await work();
          } finally {
            active.changingQueue = false;
            await this.pushOverview(active);
          }
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        if (error !== undefined) notify.error(error);
        else if (request.action !== "select") notify.info(this.projectQueueSuccessMessage(active, request));
        active.messenger.post({ type: "projectQueueResult", request, error });
        break;
      }
      case "changeQueue": {
        const { change } = message;
        if (!validChange(change, itemId)) return;
        const { projectHash, requestId, specId } = change;
        const queueId = change.queueId ?? "";
        const lockId = queueId || (change.action === "add" && change.graphId ? `graph:${change.graphId}` : "");
        if (!lockId) return;
        let error: string | undefined;
        try {
          if (active.changingQueue) throw new Error("Queue update already in progress");
          await withQueueLock(lockId, async () => {
            active.changingQueue = true;
            active.overviewRequest = undefined;
            try {
              const resolved = await this.overview.changeQueue(change);
              const tracked = resolved || queueId;
              if (change.action === "add" && tracked) (active.manualQueues ??= new Set()).add(tracked);
              if (change.action === "start" && tracked) active.manualQueues?.delete(tracked);
            } finally {
              await this.pushOverview(active, true);
              active.changingQueue = false;
            }
          });
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        if (this.panels.get(itemId) !== active) return;
        if (error !== undefined) notify.error(error);
        else this.notifyQueueMembershipSuccess(active, change);
        active.messenger.post({
          type: "queueResult",
          update: {
            projectHash,
            queueId,
            requestId,
            specId,
            graphId: "graphId" in change ? change.graphId : undefined,
            pending: false,
            error,
          },
        });
        break;
      }
      case "refreshOverview":
        if (message.projectHash !== itemId) return;
        if (this.projects.getConnection?.() === "disconnected") await this.projects.refresh();
        await this.pushKnowledge(active, true);
        break;
      case "requestTabData":
        if (message.projectHash !== itemId) return;
        await this.handleTabData(active, message.tab, {
          graphId: message.graphId,
        });
        break;
      case "requestSpecDetail":
        if (message.projectHash !== itemId) return;
        active.requestedSpecId = message.specId;
        await this.pushSpecDetail(active, message.specId);
        break;
      case "runSpecNow":
      case "queueSpec":
        await this.handleSpecAction(active, message);
        break;
      case "graphApproval":
        await this.handleGraphApproval(active, message);
        break;
      case "deleteConversation":
      case "readConversation": {
        const { projectHash, graphId, generation, sequence, nodeId, executionId, attemptId, beforeSeq, afterSeq } = message;
        const watch = active.steps;
        if (!watch || !active.panel.visible || projectHash !== itemId || graphId !== watch.graphId ||
            generation !== watch.generation || !Number.isSafeInteger(sequence) || sequence < 1 ||
            typeof nodeId !== "string" || typeof attemptId !== "string" ||
            (executionId !== undefined && typeof executionId !== "string") ||
            (beforeSeq !== undefined && afterSeq !== undefined) ||
            [beforeSeq, afterSeq].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 0))) return;
        const scope = { projectHash, graphId, generation, sequence, nodeId, executionId, attemptId };
        const current = () => this.panels.get(itemId) === active && active.steps === watch && active.panel.visible;
        let remove = message.type === "deleteConversation";
        try {
          const target = watch.reader.target(attemptId);
          if (!this.conversations || target.row.node_id !== nodeId || target.row.execution_id !== executionId ||
              this.projects.getProject(itemId)?.path !== target.path) throw new Error("Unavailable");
          remove = remove && await vscode.window.showWarningMessage(
            `Delete saved conversation for ${target.name} / ${nodeId} / ${attemptId} in ${target.path}?`,
            { modal: true, detail: "Stops capture for this attempt. Provider files and Output remain." }, "Delete") === "Delete";
          if (!current()) return;
          const page = await this.conversations.read(target, beforeSeq, afterSeq, remove);
          if (current()) active.messenger.post({ type: "conversationPage", ...scope, page });
        } catch {
          if (!current()) return;
          if (remove) notify.error("Deletion failed · retry");
          active.messenger.post({ type: "conversationPage", ...scope, retryDelete: remove,
            error: remove ? undefined : "Reconnecting · recording unavailable" });
        }
        break;
      }
      case "closeSteps":
        if (active.steps?.generation === message.generation) active.steps = undefined;
        break;
      case "readSteps": {
        const { generation, sequence, graphId, projectHash } = message;
        if (projectHash !== itemId || !active.panel.visible || typeof graphId !== "string" ||
            typeof generation !== "string" || !Number.isSafeInteger(sequence) ||
            (message.attemptId !== undefined && typeof message.attemptId !== "string")) return;
        const scope = { generation, sequence, graphId, projectHash };
        try {
          if (active.steps?.generation !== generation || active.steps.graphId !== graphId) {
            active.steps = { generation, graphId, reader: this.workspace.stepReader(itemId, graphId) };
          }
          const watch = active.steps;
          const limit = Number.isSafeInteger(message.historyLimit) ? Math.min(50000, Math.max(100, message.historyLimit!)) : 100;
          const snapshot = await watch.reader.read(message.attemptId, limit);
          if (active.steps === watch && active.panel.visible && this.panels.get(itemId) === active) {
            active.messenger.post({ type: "stepSnapshot", ...scope, snapshot });
          }
        } catch {
          active.messenger.post({ type: "stepSnapshot", ...scope, error: "Step refresh failed" });
        }
        break;
      }
      case "selectItem":
        await this.openItem(message.itemId);
        break;
      case "notifyUser":
        notify[message.level](message.message);
        break;
      case "log":
        this.logger[message.level](message.message);
        break;
      default:
        break;
    }
  }

  private async handleTabData(
    active: ActivePanel,
    tab: WorkspaceTabId,
    opts: { graphId?: string },
  ): Promise<void> {
    switch (tab) {
      case "dashboard":
      case "queues":
      case "backlog":
      case "graph":
        await this.pushOverview(active);
        break;
      case "knowledge":
        await this.pushKnowledge(active);
        break;
      case "events":
        await this.pushEvents(active, opts.graphId);
        break;
      default:
        break;
    }
  }

  private async pushOverview(active: ActivePanel, reconcile = false, retry?: string): Promise<void> {
    if (active.changingQueue && !reconcile) return;
    const request = Symbol();
    active.overviewRequest = request;
    try {
      if (this.projects.getConnection?.() !== "disconnected") {
        try {
          await this.overview.ensureGraphQueues(active.itemId);
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          this.logger.warn?.("Graph queue ensure failed", error);
          if (error !== PROJECT_HIDDEN_QUEUE_REASON) {
            this.notifyOverviewError(active, error);
          }
        }
      }
      const overview = await this.overview.getOverview(active.itemId);
      if (active.overviewRequest !== request) return;
      if (!overview) throw new Error("Project unavailable");
      if (this.panels.get(active.itemId) !== active) return;
      this.acceptOverview(active, overview, request, retry);
    } catch (err) {
      if (active.overviewRequest !== request) return;
      const error = err instanceof Error ? err.message : String(err);
      this.logger.warn("Overview refresh failed", error);
      this.notifyOverviewError(active, error);
      active.messenger.post({ type: "overviewFailed", projectHash: active.itemId, error });
    }
  }

  /** Toast once per distinct overview failure key; clear on recovery. */
  private notifyOverviewError(active: ActivePanel, key: string | undefined): void {
    if (!key) {
      active.lastNotifiedOverviewError = undefined;
      return;
    }
    if (active.lastNotifiedOverviewError === key) return;
    active.lastNotifiedOverviewError = key;
    notify.error(key);
  }

  private notifyRemovalFailures(
    active: ActivePanel,
    failures: NonNullable<ProjectOverviewSnapshot["removalFailures"]> | undefined,
  ): void {
    if (!failures?.length) {
      active.lastNotifiedRemovalKey = undefined;
      return;
    }
    const newest = failures[failures.length - 1];
    const key = `${newest.id}:${newest.attempt}`;
    if (active.lastNotifiedRemovalKey === key) return;
    active.lastNotifiedRemovalKey = key;
    notify.error(`${newest.error}`);
  }

  private projectQueueSuccessMessage(active: ActivePanel, request: ProjectQueueRequest): string {
    if (request.action === "create") return `Created ${request.name}`;
    const label = this.queueName(active, request.queueId) ?? "Queue";
    if (request.action === "show") return `Restored ${label}`;
    return `${label} hidden from this project`;
  }

  private addSuccessLabel(active: ActivePanel, change: QueueRequest): string {
    if ("queueId" in change && change.queueId) {
      const name = this.queueName(active, change.queueId);
      if (name) return name;
    }
    if ("graphId" in change && change.graphId) {
      const graph = active.lastOverview?.graphs?.find(g => g.id === change.graphId);
      if (graph?.name) return graph.name;
    }
    return "Queue";
  }

  /** Prefer overview.specs code+name; else member name; never invent a SPECCODE. */
  private featureLabel(active: ActivePanel, specId: string): string {
    const overview = active.lastOverview;
    const spec = overview?.specs?.find(s => s.id === specId);
    if (spec) return spec.code ? `${spec.code} ${spec.name}` : spec.name;
    const member = overview?.members?.find(m => m.id === specId);
    if (member?.name) return member.name;
    return specId;
  }

  /** 1-based index among non-terminal members after the write; undefined if unresolved. */
  private nonTerminalPosition(active: ActivePanel, specId: string): number | undefined {
    const members = active.lastOverview?.members;
    if (!members) return undefined;
    const index = members.filter(m => !isTerminalSpec(m.status)).findIndex(m => m.id === specId);
    return index >= 0 ? index + 1 : undefined;
  }

  /** FIX-29: one host info toast for add/move success; position when known. */
  private notifyQueueMembershipSuccess(active: ActivePanel, change: QueueRequest): void {
    if (change.action !== "add" && change.action !== "move") return;
    const { specId } = change;
    const label = this.featureLabel(active, specId);
    const position = this.nonTerminalPosition(active, specId);
    if (position !== undefined) {
      notify.info(`${label} at position ${position}`);
      return;
    }
    if (change.action === "add") {
      notify.info(`Added ${label} to ${this.addSuccessLabel(active, change)}`);
    }
  }

  private queueName(active: ActivePanel, queueId: string): string | undefined {
    const overview = active.lastOverview;
    if (!overview) return undefined;
    return [...overview.queues, ...(overview.hiddenQueues ?? [])].find(q => q.id === queueId)?.name;
  }

  private acceptOverview(
    active: ActivePanel, overview: ProjectOverviewSnapshot, request: symbol,
    retry?: string, revalidated = false,
  ) {
    active.lastOverview = overview;
    const queueId = selectedQueue(overview)?.id;
    const post = (snapshot: ProjectOverviewSnapshot) => {
      this.notifyRemovalFailures(active, snapshot.removalFailures);
      active.messenger.post({ type: "projectOverview", overview: snapshot });
    };
    if (overview.projectHash !== active.itemId) return;
    if (!queueId || overview.queueError || overview.status === "offline" || !overview.members) {
      const failureKey = overview.status === "offline"
        ? "Canopy daemon unreachable. Use Retry to retry."
        : overview.queueError;
      this.notifyOverviewError(active, failureKey);
      post(overview);
      return;
    }
    this.notifyOverviewError(active, undefined);
    if (active.cleanup?.queueId !== queueId) {
      active.cleanup = { queueId, failures: [], attempt: 0 };
      retry = undefined;
    }
    const state = active.cleanup;
    const finished = overview.members.filter(m => isTerminalSpec(m.status));
    state.failures = state.failures.filter(f => finished.some(m => m.id === f.id));
    const failed = (id: string) => state.failures.some(f => f.id === id);
    // Give conflicting feeds one fresh read, then defer unresolved conflicts until the next refresh.
    const eligible = finished.filter(m => !revalidated ||
      !overview.specs.some(s => s.id === m.id && !isTerminalSpec(s.status)));
    const candidate = eligible.find(m => m.id === retry && failed(m.id)) ??
      eligible.find(m => !failed(m.id));
    const snapshot = state.failures.length ? { ...overview, removalFailures: state.failures } : overview;
    post(snapshot);

    const processor = queueProcessor(overview);
    if (!processor || !/^completed$/i.test(processor.status)) {
      active.advancedGraphs?.delete(queueId);
    }
    // FEAT-10: defer terminal cleanup while the bound processor is busy (between-spec advance).
    if (overview.graphs?.some(g => g.queueId === queueId && processorBusy(g))) {
      active.manualQueues?.delete(queueId);
      return;
    }

    // FIX-18: on success-terminal with waiters, relaunch Start (never on failed).
    const hasWaiters = overview.members.some(m => !isTerminalSpec(m.status));
    // A previous processor success alone does not turn manual additions into a Start.
    const completed = finished.some(m => m.status === "completed");
    if (processor && /^completed$/i.test(processor.status) && completed && hasWaiters &&
        !active.manualQueues?.has(queueId)) {
      if (!active.changingQueue && active.advancedGraphs?.get(queueId) !== processor.id) {
        (active.advancedGraphs ??= new Map()).set(queueId, processor.id);
        this.autoAdvanceQueue(active, queueId, processor);
      }
      return;
    }

    if (!candidate) return;

    const id = candidate.id;
    const current = () => this.panels.get(active.itemId) === active && active.overviewRequest === request;
    // A newer accepted read supersedes this work while another writer owns the lock.
    void afterQueueWrites(queueId, current, async () => {
      active.changingQueue = true;
      post({ ...snapshot, clearingId: id });
      try {
        const fresh = await this.overview.getOverview(active.itemId);
        if (!current()) return;
        if (!fresh || fresh.projectHash !== active.itemId) throw new Error("Project unavailable");
        if (fresh.status === "offline" || fresh.queueError || selectedQueue(fresh)?.id !== queueId ||
            fresh.graphs?.some(g => g.queueId === queueId && processorBusy(g)) ||
            !fresh.members?.some(m => m.id === id && isTerminalSpec(m.status)) ||
            fresh.specs.some(s => s.id === id && !isTerminalSpec(s.status))) {
          this.acceptOverview(active, fresh, request, undefined, true);
          return;
        }
        // Keep suppression until a live read confirms absence, including after a lost reply.
        let error = "Removal was not confirmed";
        try {
          await this.overview.removeFinished(queueId, id);
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        state.failures = [...state.failures.filter(f => f.id !== id), { id, error, attempt: ++state.attempt }];
        if (current()) await this.pushOverview(active, true);
      } finally {
        active.changingQueue = false;
      }
    }).catch(err => {
      if (!current()) return;
      const error = String(err);
      this.notifyOverviewError(active, error);
      active.messenger.post({ type: "overviewFailed", projectHash: active.itemId, error });
    });
  }

  /** Single-flight Start when the processor finished successfully but waiters remain. */
  private autoAdvanceQueue(
    active: ActivePanel,
    queueId: string,
    processor: ProjectOverviewGraph,
  ): void {
    if (active.changingQueue) return;
    const itemId = active.itemId;
    void (async () => {
      try {
        await withQueueLock(queueId, async () => {
          if (this.panels.get(itemId) !== active) return;
          active.changingQueue = true;
          active.overviewRequest = undefined;
          try {
            const fresh = await this.overview.getOverview(itemId);
            if (this.panels.get(itemId) !== active || !fresh) return;
            const proc = queueProcessor(fresh);
            if (!proc || proc.id !== processor.id || processorBusy(proc) ||
                !/^completed$/i.test(proc.status) ||
                selectedQueue(fresh)?.id !== queueId || fresh.queueError || fresh.status === "offline" ||
                !fresh.members?.some(m => m.status === "completed") ||
                !fresh.members.some(m => !isTerminalSpec(m.status))) {
              return;
            }
            await this.overview.changeQueue({
              action: "start",
              projectHash: itemId,
              queueId,
              requestId: `auto-advance-${randomUUID()}`,
              graphId: proc.id,
            });
          } finally {
            await this.pushOverview(active, true);
            active.changingQueue = false;
          }
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message === "Queue update already in progress") return;
        this.logger.warn("Queue auto-advance failed", message);
        if (this.panels.get(itemId) === active) notify.error(message);
      }
    })();
  }

  private async removeKnowledgeEntry(
    active: ActivePanel,
    message: Extract<WebviewToExtMessage, { type: "removeKnowledgeEntry" }>,
  ): Promise<void> {
    const { projectHash, entryId, requestId } = message;
    const live = () => this.panels.get(active.itemId) === active;
    const finish = (status: Extract<ExtToWebviewMessage, { type: "knowledgeRemovalResult" }>["status"]) => {
      if (live()) active.messenger.post({ type: "knowledgeRemovalResult", projectHash, entryId, requestId, status });
    };
    const pending = active.removingKnowledge ??= new Map<string, string>();
    if (pending.has(entryId)) {
      if (pending.get(entryId) !== requestId) finish("refused");
      return;
    }
    const current = () => active.knowledge?.entries.find(row => row.id === entryId);
    const entry = current();
    if (active.itemId !== projectHash || !entry || !requestId || typeof entryId !== "string" ||
        !entryId.trim() || entryId.trim().startsWith("project:") || entry.linkedFromAnotherProject) {
      if (projectHash === active.itemId) {
        notify.error("Cannot remove this entry from this project. Refresh Knowledge and try again.");
      }
      return finish("refused");
    }

    pending.set(entryId, requestId);
    const stillCurrent = () => live() && isDeepStrictEqual(current(), entry);
    try {
      const answer = await vscode.window.showWarningMessage(
        `Permanently remove ‘${entry.title}’ from this project?`,
        { modal: true, detail: "This also removes its related links. This cannot be undone." },
        "Remove",
      );
      if (answer !== "Remove") return finish("cancelled");
      if (!stillCurrent() || !await this.workspace.removeKnowledgeEntry(projectHash, entry, stillCurrent)) {
        if (live()) notify.error("Knowledge entry changed. Refresh Knowledge and try again.");
        return finish("refused");
      }
      if (live()) await this.pushKnowledge(active);
      finish("removed");
    } catch (error) {
      if (live()) {
        notify.error(
          `Could not remove ‘${entry.title}’. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      finish("failed");
    } finally {
      pending.delete(entryId);
    }
  }

  private async pushKnowledge(active: ActivePanel, refreshOverview = false): Promise<void> {
    const request = Symbol();
    active.knowledgeRequest = request;
    if (refreshOverview) {
      await this.pushOverview(active);
    }
    if (active.knowledgeRequest !== request) return;

    const loading = (value: boolean) => active.messenger.post({
      type: "workspaceLoading", projectHash: active.itemId, tab: "knowledge", loading: value,
    });
    loading(true);
    try {
      let knowledge: ProjectKnowledgeSnapshot | undefined;
      try {
        knowledge = await this.workspace.getKnowledge(active.itemId);
      } catch {
        knowledge = undefined;
      }
      if (active.knowledgeRequest !== request || this.panels.get(active.itemId) !== active) return;
      if (knowledge?.projectHash !== active.itemId) {
        knowledge = {
          projectHash: active.itemId, entries: [], updatedAt: Date.now(),
          error: "Could not read project context from Canopy.",
        };
      }
      active.knowledge = knowledge.error ? undefined : knowledge;
      active.messenger.post({ type: "projectKnowledge", knowledge });
    } finally {
      if (active.knowledgeRequest === request) loading(false);
    }
  }

  private async pushEvents(
    active: ActivePanel,
    graphId?: string,
  ): Promise<void> {
    await this.withTabLoading(active, "events", async () => {
      const events = await this.workspace.getEvents(active.itemId, graphId);
      if (!events) {
        return;
      }
      active.messenger.post({ type: "projectEvents", events });
    });
  }

  private async pushSpecDetail(
    active: ActivePanel,
    specId: string,
  ): Promise<void> {
    const request = active.specRequest = Symbol();
    await this.withTabLoading(active, "specDetail", async () => {
      const spec = await this.workspace.getSpecDetail(active.itemId, specId);
      if (request !== active.specRequest) return;
      if (!spec) {
        active.messenger.post({
          type: "error",
          message: `Spec not found: ${specId}`,
        });
        return;
      }
      active.messenger.post({
        type: "specDetail",
        projectHash: active.itemId,
        spec,
      });
    });
  }

  private async handleSpecAction(
    active: ActivePanel,
    message: {
      type: "runSpecNow" | "queueSpec";
      projectHash: string;
      specId: string;
      graphId: string;
      queueId: string;
    },
  ): Promise<void> {
    if (message.projectHash !== active.itemId) {
      return;
    }
    const action = message.type === "runSpecNow" ? "run" : "queue";
    // One gate per spec so Run and Queue cannot race (FR3).
    const lockKey = `${message.projectHash}:${message.specId}`;
    if (this.pendingSpecActions.has(lockKey)) {
      return;
    }
    this.pendingSpecActions.add(lockKey);
    const { specId, graphId, queueId } = message;
    let result: Awaited<ReturnType<ProjectWorkspaceService["runOrQueueSpec"]>>;
    try {
      if (action === "queue") (active.manualQueues ??= new Set()).add(queueId);
      active.pendingSpecWrites = (active.pendingSpecWrites ?? 0) + 1;
      result = await this.workspace.runOrQueueSpec(active.itemId, { action, specId, graphId, queueId });
    } catch (err) {
      result = { ok: false, message: err instanceof Error ? err.message : String(err), graphId, queueId };
    } finally {
      active.pendingSpecWrites = (active.pendingSpecWrites ?? 1) - 1;
      // A result enables the next submission even while the overview refreshes.
      this.pendingSpecActions.delete(lockKey);
    }
    if (this.panels.get(active.itemId) !== active) {
      return;
    }
    if (result.ok && action === "run") active.manualQueues?.delete(queueId);
    if (!result.ok) notify.error(result.message);
    else notify.info(result.message);
    active.messenger.post({
      type: "specActionResult",
      projectHash: active.itemId,
      specId: message.specId,
      action,
      ok: result.ok,
      message: result.message,
      graphId: result.graphId,
      queueId: result.queueId,
      executionId: result.executionId,
    });
    if ((result.ok || result.refreshRequired) && active.requestedSpecId === specId) {
      await this.pushSpecDetail(active, specId);
    }
    if (result.ok || result.refreshRequired || active.overviewDeferred) {
      active.overviewDeferred = false;
      await this.pushOverview(active);
    }
  }

  private async handleGraphApproval(
    active: ActivePanel,
    message: Extract<WebviewToExtMessage, { type: "graphApproval" }>,
  ): Promise<void> {
    const { projectHash, graphId, decision, comment, requestId } = message;
    if (projectHash !== active.itemId || typeof graphId !== "string" || !graphId.trim() ||
        (decision !== "approve" && decision !== "reject") || typeof requestId !== "string" || !requestId ||
        (comment !== undefined && typeof comment !== "string")) {
      return;
    }
    const finish = (error?: string) => {
      if (this.panels.get(active.itemId) === active) {
        active.messenger.post({ type: "graphApprovalResult", projectHash, graphId, requestId, error });
      }
    };
    try {
      await this.workspace.settleGraphApproval(projectHash, { graphId, decision, comment });
      if (this.panels.get(active.itemId) !== active) return;
      await this.pushOverview(active, true);
      finish();
    } catch (err) {
      const error = (err instanceof Error ? err.message : String(err)) || "Graph approval failed";
      if (this.panels.get(active.itemId) === active) notify.error(error);
      finish(error);
    }
  }

  private async withTabLoading(
    active: ActivePanel,
    tab: WorkspaceTabId | "specDetail",
    work: () => Promise<void>,
  ): Promise<void> {
    const request = active.specRequest;
    const stale = () => tab === "specDetail" && request !== active.specRequest;
    active.messenger.post({
      type: "workspaceLoading",
      projectHash: active.itemId,
      tab,
      loading: true,
    });
    try {
      await work();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (stale()) return;
      this.logger.warn(`Workspace tab ${tab} failed for ${active.itemId}`, message);
      active.messenger.post({
        type: "error",
        message: `${tab} refresh failed: ${message}`,
      });
    } finally {
      if (!stale()) active.messenger.post({
        type: "workspaceLoading",
        projectHash: active.itemId,
        tab,
        loading: false,
      });
    }
  }
}
