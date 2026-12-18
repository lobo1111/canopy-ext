import { QueueManagementTab } from "./workspace/QueueManagementTab";
import { useExtensionMessage } from "../hooks/useExtensionMessage";
import { useEffect, useMemo, useState } from "react";
import type {
  ProjectEventsSnapshot,
  ProjectKnowledgeSnapshot,
  ProjectOverviewSnapshot,
  CleanupRetry, ProjectQueueRequest, QueueRequest, QueueUpdate,
  SpecDetail,
  WorkspaceTabId,
} from "@shared/protocol";
import { postMessage } from "../vscodeApi";
import { useSpecActions } from "./workspace/specActions";
import { BacklogTab } from "./workspace/BacklogTab";
import { nextSort, type BacklogSort } from "./workspace/backlogSort";
import { GraphTab } from "./workspace/GraphTab";
import { OpsBoard } from "./workspace/OpsBoard";
import { KnowledgeTab } from "./workspace/KnowledgeTab";
import { EventsTab } from "./workspace/EventsTab";
import type { RunFocus } from "./workspace/RunProgress";
import type { GraphExecution } from "@shared/protocol";
import { StatusPill } from "./workspace/primitives";

interface PanelViewProps {
  failure?: string;
  projectId?: string;
  preferredId?: string;
  update?: QueueUpdate;
  onRetry?: (retry: CleanupRetry) => void;
  onChangeQueue?: (change: QueueRequest) => void;
  overview?: ProjectOverviewSnapshot;
  overviewLoading?: boolean;
  knowledge?: ProjectKnowledgeSnapshot;
  removals?: ReadonlyMap<string, string>;
  onRemove?: (entryId: string) => void;
  events?: ProjectEventsSnapshot;
  requestSpecDetail?: (projectHash: string, specId: string) => void;
  specDetail?: SpecDetail;
  tabLoading?: Partial<Record<WorkspaceTabId | "specDetail", boolean>>;
}

const TABS: Array<{ id: WorkspaceTabId; label: string }> = [
  { id: "dashboard", label: "Dashboard" },
  { id: "queues", label: "Queues" },
  { id: "backlog", label: "Backlog" },
  { id: "graph", label: "Graph" },
  { id: "knowledge", label: "Knowledge" },
  { id: "events", label: "Events" },
];

export function PanelView(props: PanelViewProps) {
  return <ProjectPanel key={props.overview?.projectHash ?? props.projectId} {...props} />;
}

function ProjectPanel({
  failure, projectId, preferredId, update, onChangeQueue, onRetry,
  overview,
  overviewLoading,
  knowledge,
  removals,
  onRemove,
  events,
  requestSpecDetail,
  specDetail,
  tabLoading,
}: PanelViewProps) {
  const actions = useSpecActions(overview?.projectHash ?? "", overview?.members, undefined, overview?.otherQueueMemberIds);
  const [tab, setTab] = useState<WorkspaceTabId>("dashboard");
  const [backlogSort, setBacklogSort] = useState<BacklogSort | null>(null);
  const [selectedSpecId, setSelectedSpecId] = useState<string | undefined>();
  const [graphId, setGraphId] = useState<string>();
  const [eventsGraphId, setEventsGraphId] = useState<string | undefined>();
  const [focus, setFocus] = useState<RunFocus>();
  const [epoch, setEpoch] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const projectHash = overview?.projectHash;
  const [pending, setPending] = useState<ProjectQueueRequest>();
  const switching = !!pending && pending.projectHash === projectHash;
  useExtensionMessage(message => {
    if (message.type === "projectQueueResult" && message.request.projectHash === projectHash &&
        message.request.requestId === pending?.requestId) setPending(undefined);
  });
  useEffect(() => {
    if (!projectHash) {
      return;
    }
    if (tab === "events") {
      const graphId = eventsGraphId ?? overview.graphs[0]?.id;
      if (graphId && (!events || events.graphId !== graphId)) {
        postMessage({
          type: "requestTabData",
          projectHash,
          tab: "events",
          graphId,
        });
      }
    }
  }, [tab, projectHash, events, eventsGraphId, overview]);

  const counts = useMemo(() => {
    return {
      knowledge: knowledge?.error ? undefined : knowledge?.entries.length,
      events: events?.events.length,
    } as Partial<Record<WorkspaceTabId, number>>;
  }, [knowledge, events]);

  if (!overview) {
    return (
      <div className="panel-layout workspace-layout">
        <div className="empty">
          {failure && projectId ? <div role="alert">Canopy daemon unreachable. {failure}
            <button className="btn secondary" onClick={() =>
              postMessage({ type: "refreshOverview", projectHash: projectId })}>Retry</button>
          </div> : overviewLoading
            ? "Loading project workspace…"
            : "Open a project to see its workspace."}
        </div>
      </div>
    );
  }

  const openExecution = (execution: GraphExecution) => {
    setFocus({ projectHash: overview.projectHash, graphId: execution.graphId,
      executionId: execution.id ?? "", attemptIds: execution.attemptIds, specId: execution.specId });
    setEpoch(n => n + 1);
    setGraphId(undefined);
    setSelectedSpecId(undefined);
    setTab("graph");
  };

  const selectSpec = (specId?: string) => {
    setSelectedSpecId(specId);
    if (specId) requestSpecDetail?.(overview.projectHash, specId);
  };

  const backlog = (
    <BacklogTab onChangeQueue={onChangeQueue} actions={actions} update={update} embedded={tab === "dashboard"} overview={overview} onOpenSpec={selectSpec} sort={backlogSort}
      selectedSpecId={selectedSpecId} detail={specDetail} loading={tabLoading?.specDetail}
      onOpenExecution={openExecution}
      onSort={(column) => setBacklogSort((current) => nextSort(current, column))} />
  );

  return (
    <div className="panel-layout workspace-layout">
      <header className="workspace-header">
        <div className="overview-title-row">
          <h1>{overview.name}</h1>
          <StatusPill status={overview.status}>{overview.status}</StatusPill>
          <button
            className="btn secondary"
            type="button"
            onClick={() => {
              postMessage({
                type: "refreshOverview",
                projectHash: overview.projectHash,
              });
              if (selectedSpecId) selectSpec(selectedSpecId);
              if (tab === "graph") setRefresh(n => n + 1);
              if (tab !== "events") return;
              postMessage({
                type: "requestTabData",
                projectHash: overview.projectHash,
                tab,
                graphId: eventsGraphId,
              });
            }}
          >
            Refresh
          </button>
        </div>
      </header>

      <nav className="workspace-tabs" aria-label="Workspace views">
        {TABS.map((item) => {
          const count = counts[item.id];
          return (
            <button
              key={item.id}
              id={`workspace-${item.id}`}
              aria-current={tab === item.id ? "page" : undefined}
              type="button"
              className={`workspace-tab ${tab === item.id ? "active" : ""}`}
              onClick={() => {
                if (tab === item.id) return;
                setFocus(undefined);
                setSelectedSpecId(undefined);
                setGraphId(undefined);
                setTab(item.id);
              }}
            >
              {item.label}
              {typeof count === "number" ? (
                <span className="tab-count">{count}</span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <section className={tab === "dashboard" ? "workspace-body ops-body" : "workspace-body"}>
        {tab === "dashboard" ? (
          <OpsBoard switching={switching} onPending={setPending} actions={actions} key={overview.projectHash}
            backlog={backlog}
            overview={overview}
            update={update}
            onRetry={onRetry}
            onChange={onChangeQueue}
            preferredId={preferredId}
          />
        ) : null}
        <QueueManagementTab key={"queues-" + overview.projectHash} overview={overview}
          active={tab === "queues"} onPending={setPending} loading={tabLoading?.queues}
          busy={switching || !!overview.clearingId || !!(update?.pending && update.projectHash === projectHash)} />
        {tab === "backlog" && backlog}
        {tab === "graph" && <GraphTab overview={overview} preferredId={preferredId}
          graphId={graphId} focus={focus} epoch={epoch} refresh={refresh}
          onSelect={id => { setGraphId(id); setFocus(undefined); setEpoch(n => n + 1); }}
          onOpenSpec={id => {
            setFocus(undefined);
            setGraphId(undefined);
            selectSpec(id);
            setTab("backlog");
          }} />}
        {tab === "knowledge" ? (
          <KnowledgeTab
            key={projectHash}
            knowledge={knowledge}
            removals={removals}
            onRemove={onRemove}
            loading={tabLoading?.knowledge}
          />
        ) : null}
        {tab === "events" ? (
          <EventsTab
            overview={overview}
            events={events}
            loading={tabLoading?.events}
            onSelectGraph={setEventsGraphId}
          />
        ) : null}
      </section>
    </div>
  );
}
