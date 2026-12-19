import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { isAwaitingApprovalGraphStatus, processorBusy, type ExtToWebviewMessage, type GraphDagNode, type GraphPendingApproval, type GraphTopology, type ProjectOverviewSpec, type ProjectOverviewGraph, type StepAttempt, type StepSnapshot } from "@shared/protocol";
import { postMessage } from "../../vscodeApi";
import { Markdown } from "../Markdown";
import { AttemptDetails } from "./AttemptDetails";
import { DagCanvas } from "./DagCanvas";
import { runProgress } from "./projectRun";
import { RunNodeHistory } from "./RunNodeHistory";
import { stepWatch } from "./stepWatch";
import { moveTabFocus } from "./tabNavigation";

export interface RunFocus {
  projectHash: string;
  graphId: string;
  executionId: string;
  attemptIds: string[];
  specId?: string;
}

export type GraphView = "visualization" | "runs";
export type GraphInspectOrigin = "dag" | "history";
export type GraphSelection = { node: string; id?: string; origin: GraphInspectOrigin };

export const GRAPH_VIEWS = [
  { id: "visualization" as const, tabId: "graph-view-visualization", panelId: "graph-view-visualization-panel", label: "Visualization" },
  { id: "runs" as const, tabId: "graph-view-runs", panelId: "graph-view-runs-panel", label: "Node runs" },
];

export function graphViewTabStop(selected?: GraphView, focused?: GraphView) {
  return focused ?? selected ?? "visualization";
}

/** History row to expand on Node runs for the shared selection. */
export function historyExpandId(
  selection: GraphSelection | undefined,
  historyRows: { id: string; node_id: string }[],
): string | undefined {
  if (!selection) return undefined;
  if (selection.origin === "history") {
    return selection.id && historyRows.some(row => row.id === selection.id) ? selection.id : undefined;
  }
  if (!selection.id || !historyRows.some(row => row.id === selection.id)) return undefined;
  return historyRows.find(row => row.node_id === selection.node)?.id;
}

interface Props {
  projectHash: string;
  graph?: ProjectOverviewGraph;
  unavailable?: string;
  focus?: RunFocus;
  refresh?: number;
  specs?: ProjectOverviewSpec[];
  view?: GraphView;
  onViewChange?: (view: GraphView) => void;
  onOpenSpec?: (id: string) => void;
  onReturn?: () => void;
}

export function GraphApprovalPanel({
  pending, comment = "", busy = false, onComment, onDecide,
}: {
  pending: GraphPendingApproval;
  comment?: string;
  busy?: boolean;
  onComment?: (value: string) => void;
  onDecide?: (decision: "approve" | "reject") => void;
}) {
  const prompt = pending.prompt?.trim() ? pending.prompt : undefined;
  return (
    <section className="graph-approval" role="region" aria-labelledby="graph-approval-title" aria-busy={busy}>
      <h4 id="graph-approval-title">Approval required</h4>
      <p className="graph-approval-node">{pending.nodeName}</p>
      {prompt ? <Markdown inert content={prompt} /> : null}
      <label className="graph-approval-comment">Comment
        <textarea value={comment} disabled={busy}
          onChange={event => onComment?.(event.target.value)} />
      </label>
      <div className="graph-approval-actions">
        <button type="button" className="btn" disabled={busy}
          onClick={() => { if (!busy) onDecide?.("approve"); }}>Approve</button>
        <button type="button" className="btn secondary" disabled={busy}
          onClick={() => { if (!busy) onDecide?.("reject"); }}>Reject</button>
      </div>
    </section>
  );
}

export function SelectedStepConfig({ node }: { node: GraphDagNode }) {
  const rows: Array<{ label: string; value: string }> = [];
  if (node.kind === "join") {
    if (node.policy !== undefined) rows.push({ label: "Policy", value: node.policy });
    if (node.minPass !== undefined) rows.push({ label: "Min pass", value: String(node.minPass) });
    if (node.failFast !== undefined) rows.push({ label: "Fail fast", value: String(node.failFast) });
    if (node.joinOutput !== undefined) rows.push({ label: "Output", value: node.joinOutput });
  } else if (node.kind === "router") {
    if (node.fanout !== undefined) rows.push({ label: "Fanout", value: node.fanout });
    if (node.decider !== undefined) rows.push({ label: "Decider", value: node.decider });
    if (node.routes && node.routes.length > 0) {
      rows.push({
        label: "Routes",
        value: node.routes
          .map((route) => (route.fallback ? `${route.label} (fallback)` : route.label))
          .join(", "),
      });
    }
  }
  if (rows.length === 0) {
    return null;
  }
  return (
    <dl className="inspector-dl">
      {rows.map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Next history selection: same attempt id collapses; otherwise opens/switches. */
export function nextHistorySelection(
  current: { node: string; id?: string } | undefined,
  node: string,
  id: string,
): { node: string; id: string } | undefined {
  return current?.id === id ? undefined : { node, id };
}

export function originRestorable(origin?: HTMLElement | null) {
  return !!origin?.isConnected && !origin.closest("[hidden]");
}

export interface SelectedGraphViewsProps {
  view: GraphView;
  onViewChange: (view: GraphView) => void;
  topology: GraphTopology;
  statuses: ReadonlyMap<string, string>;
  currentNodeId?: string;
  currentNodeIds?: readonly string[];
  takenRoutes?: Readonly<Record<string, readonly string[]>>;
  selectedNodeId?: string;
  historyRows: ReturnType<typeof runProgress>["historyRows"];
  activeSpecId?: string;
  hasScope: boolean;
  historySelectedId?: string;
  details?: ReactNode;
  detailsId: string;
  detailsOn: "visualization" | "runs" | undefined;
  select: (node: string) => void;
  selectHistory: (node: string, id: string) => void;
}

export function SelectedGraphViews({
  view, onViewChange, topology, statuses, currentNodeId, currentNodeIds, takenRoutes, selectedNodeId,
  historyRows, activeSpecId, hasScope, historySelectedId, details, detailsId, detailsOn,
  select, selectHistory,
}: SelectedGraphViewsProps) {
  const [focused, setFocused] = useState<GraphView>();
  const stop = graphViewTabStop(view, focused);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setFocused(undefined);
    strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [view]);
  useEffect(() => {
    if (focused && focused !== stop) setFocused(undefined);
  }, [focused, stop]);

  const visualization = view === "visualization";
  const runs = view === "runs";

  return <>
    <div className="graph-tabs graph-view-tabs" role="tablist" aria-label="Selected graph views" ref={strip}>
      {GRAPH_VIEWS.map((item, index) => <button type="button" role="tab" key={item.id} id={item.tabId}
        aria-controls={item.panelId} aria-selected={item.id === view} aria-disabled={false}
        tabIndex={item.id === stop ? 0 : -1} onFocus={() => setFocused(item.id)}
        onKeyDown={event => moveTabFocus(event, index)}
        onClick={() => { if (item.id !== view) onViewChange(item.id); }}>{item.label}</button>)}
    </div>
    <div className="graph-view-panel" role="tabpanel" id="graph-view-visualization-panel"
      aria-labelledby="graph-view-visualization" hidden={!visualization}>
      <DagCanvas key={visualization ? "visualization" : "visualization-hidden"}
        topology={topology} statuses={statuses} currentNodeId={currentNodeId}
        currentNodeIds={currentNodeIds} takenRoutes={takenRoutes}
        selectedNodeId={selectedNodeId} select={select} />
      {detailsOn === "visualization" ? details : null}
    </div>
    <div className="graph-view-panel" role="tabpanel" id="graph-view-runs-panel"
      aria-labelledby="graph-view-runs" hidden={!runs}>
      <RunNodeHistory
        rows={historyRows}
        activeSpecId={activeSpecId}
        hasScope={hasScope}
        selectedId={detailsOn === "runs" ? historySelectedId : undefined}
        details={detailsOn === "runs" ? details : undefined}
        detailsId={detailsId}
        onSelect={selectHistory}
      />
    </div>
  </>;
}

export function RunProgressHeader({
  headingRef, unavailable, focus, progress, loaded, spec, busy, onOpenSpec,
}: {
  headingRef?: Ref<HTMLHeadingElement>;
  unavailable?: string;
  focus?: RunFocus;
  progress?: ReturnType<typeof runProgress>;
  loaded?: boolean;
  spec?: ProjectOverviewSpec;
  busy?: boolean;
  onOpenSpec?: (id: string) => void;
}) {
  const execution = progress?.execution;
  return <>
    <h3 id="run-title" ref={headingRef} tabIndex={-1}>Run progress{" "}
      <span aria-live="polite">
        {unavailable && focus
          ? `· ${focus.graphId} · Pinned${focus.executionId ? ` · ${focus.executionId}` : ""}`
          : progress && !unavailable && `· ${progress.summary}`}
      </span>
    </h3>
    {loaded && progress?.hasScope && <p>
      {focus ? "Pinned run" : busy ? "Processing" : "Latest run"} ·{" "}
      {spec ? <a className="spec-link" href={`#spec-${spec.id}`} onClick={event => {
        event.preventDefault();
        onOpenSpec?.(spec.id);
      }}>{spec.name}</a>
        : "Spec unavailable"}
    </p>}
    {!focus && loaded && execution ? <span className="muted">{"Execution · " + execution}</span> : null}
  </>;
}

export function RunProgress({
  projectHash, graph, unavailable, focus, refresh, specs, view, onViewChange, onOpenSpec, onReturn,
}: Props) {
  const [data, setData] = useState<StepSnapshot>();
  const [error, setError] = useState<string>();
  const graphId = graph?.id;
  const busy = !!graph && processorBusy(graph);
  const processor = useRef(graph);
  const watch = useRef<ReturnType<typeof stepWatch>>();
  const [generation, setGeneration] = useState("");
  const [selection, setSelection] = useState<GraphSelection>();
  const [localView, setLocalView] = useState<GraphView>("visualization");
  const selectedView = view ?? localView;
  const [paging, setPaging] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const detail = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLElement>();
  const focusDetail = useRef(false);
  const detailsId = useId();
  const [approvalComment, setApprovalComment] = useState("");
  const [approvalBusy, setApprovalBusy] = useState(false);
  const approvalRequest = useRef<string>();
  const approvalShown = useRef(false);
  const parkKey = data?.pendingApproval
    ? JSON.stringify([data.pendingApproval.runId, data.pendingApproval.nodeId, graphId])
    : undefined;
  const previousPark = useRef(parkKey);
  useEffect(() => {
    if (!focus) return;
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: "start" });
  }, [focus]);
  useEffect(() => {
    if (selection && focusDetail.current) detail.current?.focus();
    focusDetail.current = false;
  }, [selection]);

  useEffect(() => {
    const previous = processor.current;
    processor.current = graph;
    if (previous?.status === graph?.status && previous?.blocked === graph?.blocked &&
        previous?.currentNode === graph?.currentNode) return;
    if (!focus && busy && previous && !processorBusy(previous)) {
      setData(old => old && { ...old, activeExecutionId: undefined, activeSpecId: undefined, attempts: [] });
      setSelection(undefined);
      watch.current?.select();
      return;
    }
    watch.current?.refresh();
  }, [graph, busy, focus]);

  useEffect(() => {
    if (!graphId || unavailable) return;
    const token = crypto.randomUUID();
    setGeneration(token);
    setData(undefined);
    setError(undefined);
    setSelection(undefined);
    let loaded = 0;
    const reader = stepWatch(projectHash, graphId, token, postMessage,
      (snapshot, failure) => {
        setError(failure);
        if (!snapshot || !processor.current) return;
        setData(snapshot);
        const progress = runProgress(processor.current, snapshot, focus);
        const count = snapshot.attempts.length;
        const more = count > loaded && count < 50000 && progress.needsOlder;
        setPaging(more);
        if (more) {
          loaded = count;
          reader.older(count);
        }
      }, () => !!processor.current && processorBusy(processor.current));
    watch.current = reader;
    const receive = (event: MessageEvent<ExtToWebviewMessage>) => {
      if (event.data) reader.receive(event.data);
    };
    const visibility = () => reader.visibility(!document.hidden);
    window.addEventListener("message", receive);
    document.addEventListener("visibilitychange", visibility);
    visibility();
    return () => {
      watch.current = undefined;
      reader.close();
      window.removeEventListener("message", receive);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [projectHash, graphId, unavailable, focus]);

  const lastRefresh = useRef(refresh);
  useEffect(() => {
    if (lastRefresh.current !== refresh) watch.current?.refresh();
    lastRefresh.current = refresh;
  }, [refresh]);

  const restarting = busy && processor.current && !processorBusy(processor.current);
  const progress = graph && runProgress(graph, restarting && !focus ? undefined : data, focus);
  const attempt = progress?.scoped.find(a => a.id === selection?.id);
  const historySelectedId = historyExpandId(selection, progress?.historyRows ?? []);
  const detailsOn: "visualization" | "runs" | undefined = !selection ? undefined
    : selectedView === "visualization" ? "visualization"
    : historySelectedId ? "runs" : undefined;
  const scopeKey = JSON.stringify([progress?.execution, progress?.activeSpecId]);
  const previousScope = useRef(scopeKey);
  useEffect(() => {
    if (previousScope.current !== scopeKey && selection) {
      setSelection(undefined);
      watch.current?.select();
    }
    previousScope.current = scopeKey;
  }, [scopeKey, selection]);
  useEffect(() => {
    if (selection) watch.current?.select(selection.id);
  }, [selection]);

  useEffect(() => {
    if (previousPark.current !== parkKey) {
      setApprovalComment("");
      previousPark.current = parkKey;
    }
  }, [parkKey]);

  useEffect(() => {
    const receive = (event: MessageEvent<ExtToWebviewMessage>) => {
      const message = event.data;
      if (!message || message.type !== "graphApprovalResult" ||
          message.projectHash !== projectHash || message.graphId !== graphId ||
          message.requestId !== approvalRequest.current) return;
      approvalRequest.current = undefined;
      setApprovalBusy(false);
      if (!message.error) {
        setApprovalComment("");
        watch.current?.refresh();
        postMessage({ type: "refreshOverview", projectHash });
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [projectHash, graphId]);

  function closeDetails() {
    setSelection(undefined);
    watch.current?.select();
    (originRestorable(origin.current) ? origin.current : heading.current)?.focus();
  }

  /** DAG / View latest: open newest scoped attempt for node; focus attempt heading. */
  function select(node: string, id = progress?.scoped.find(a => a.node_id === node)?.id) {
    if (!selection && document.activeElement instanceof HTMLElement) origin.current = document.activeElement;
    focusDetail.current = true;
    setSelection({ node, id, origin: "dag" });
  }

  /** History row disclosure: toggle same attempt closed; switch otherwise; keep row focus. */
  function selectHistory(node: string, id: string) {
    const next = nextHistorySelection(selection, node, id);
    if (!next) {
      closeDetails();
      return;
    }
    if (document.activeElement instanceof HTMLElement) origin.current = document.activeElement;
    focusDetail.current = false;
    setSelection({ ...next, origin: "history" });
  }

  function changeView(next: GraphView) {
    (onViewChange ?? setLocalView)(next);
    if (next === "runs" && selection?.origin === "dag" && progress) {
      const expand = historyExpandId(selection, progress.historyRows);
      if (expand && expand !== selection.id) setSelection({ node: selection.node, id: expand, origin: "dag" });
    }
  }

  function viewLatest() {
    if (!selection) return;
    const id = progress?.scoped.find(a => a.node_id === selection.node)?.id;
    if (selection.origin === "history") {
      focusDetail.current = false;
      setSelection({ node: selection.node, id, origin: "history" });
      return;
    }
    select(selection.node);
  }

  function retry() {
    if (unavailable) postMessage({ type: "refreshOverview", projectHash });
    else watch.current?.refresh();
  }

  function decideApproval(decision: "approve" | "reject") {
    if (!graph || approvalBusy || approvalRequest.current) return;
    const requestId = crypto.randomUUID();
    approvalRequest.current = requestId;
    setApprovalBusy(true);
    const trimmed = approvalComment.trim();
    postMessage({
      type: "graphApproval",
      projectHash,
      graphId: graph.id,
      decision,
      requestId,
      ...(trimmed ? { comment: trimmed } : {}),
    });
  }

  const failure = unavailable || error;
  const spec = specs?.find(s => s.id === progress?.activeSpecId);
  const showApproval = !!graph && isAwaitingApprovalGraphStatus(graph.status) &&
    !!data?.pendingApproval && !unavailable && !!progress;
  useEffect(() => {
    if (approvalShown.current && !showApproval) {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest?.(".graph-approval")) {
        heading.current?.focus();
      }
    }
    approvalShown.current = showApproval;
  }, [showApproval]);
  const selectedNode = selection
    ? data?.topology.nodes.find(n => n.id === selection.node)
    : undefined;
  const detailsAttempt: StepAttempt | undefined = detailsOn === "runs"
    ? progress?.scoped.find(a => a.id === historySelectedId) ?? attempt
    : attempt;
  const detailsLatest = progress?.scoped.find(a => a.node_id === (detailsAttempt?.node_id ?? selection?.node));
  const detailsPanel: ReactNode = selection ? (
    <section className="attempt-details" id={detailsId} aria-labelledby="attempt-title">
      <h4 id="attempt-title" tabIndex={-1} ref={detail}>
        {selectedNode?.label ?? selection.node}
        {detailsAttempt && " · Attempt " + detailsAttempt.id}
      </h4>
      {selectedNode ? <SelectedStepConfig node={selectedNode} /> : null}
      <button className="btn secondary" onClick={closeDetails}>Close details</button>
      {detailsLatest && detailsLatest.id !== detailsAttempt?.id && <button className="btn secondary"
        onClick={viewLatest}>View latest attempt</button>}
      {detailsAttempt && data && graph ? <AttemptDetails key={detailsAttempt.id} attempt={detailsAttempt} data={data}
        projectHash={projectHash} graphId={graph.id} generation={generation} retry={retry}
        visible={!!detailsOn} />
        : <p role="status">No known attempt · output unavailable</p>}
    </section>
  ) : null;

  return <section className="ws-section run-progress" aria-labelledby="run-title">
    <RunProgressHeader
      headingRef={heading}
      unavailable={unavailable}
      focus={focus}
      progress={progress || undefined}
      loaded={!!data && !unavailable}
      spec={spec}
      busy={busy}
      onOpenSpec={onOpenSpec}
    />
    {focus && <button className="btn secondary" onClick={onReturn}>Return to live processor</button>}
    {failure && <button className="btn secondary" onClick={retry}>Retry</button>}
    {failure && <div role="alert">{failure}</div>}
    {!unavailable && (!graph ? <div>No project graphs</div>
      : data && progress ? <>
        {focus && !error && (paging ? <p role="status">Loading earlier attempts…</p>
          : (data.truncated || progress.needsOlder || progress.missingLinked || !progress.scoped.length) &&
            <p role="alert">Run unavailable or incomplete <button className="btn secondary" onClick={retry}>Retry</button></p>)}
        {showApproval && data.pendingApproval ? <GraphApprovalPanel
          pending={data.pendingApproval}
          comment={approvalComment}
          busy={approvalBusy}
          onComment={setApprovalComment}
          onDecide={decideApproval}
        /> : null}
        <SelectedGraphViews
          view={selectedView}
          onViewChange={changeView}
          topology={data.topology}
          statuses={progress.statuses}
          currentNodeId={progress.currentNodeId}
          currentNodeIds={progress.currentNodeIds}
          takenRoutes={progress.takenRoutes}
          selectedNodeId={selection?.node}
          historyRows={progress.historyRows}
          activeSpecId={progress.activeSpecId}
          hasScope={progress.hasScope}
          historySelectedId={historySelectedId}
          details={detailsPanel}
          detailsId={detailsId}
          detailsOn={detailsOn}
          select={select}
          selectHistory={selectHistory}
        />
      </>
      : !error && <div role="status">Loading run progress…</div>)}
  </section>;
}
