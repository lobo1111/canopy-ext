import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { processorBusy, type ExtToWebviewMessage, type GraphDagNode, type ProjectOverviewSpec, type ProjectOverviewGraph, type StepSnapshot } from "@shared/protocol";
import { postMessage } from "../../vscodeApi";
import { AttemptDetails } from "./AttemptDetails";
import { DagCanvas } from "./DagCanvas";
import { runProgress } from "./projectRun";
import { RunNodeHistory } from "./RunNodeHistory";
import { stepWatch } from "./stepWatch";

export interface RunFocus {
  projectHash: string;
  graphId: string;
  executionId: string;
  attemptIds: string[];
  specId?: string;
}

interface Props {
  projectHash: string;
  graph?: ProjectOverviewGraph;
  unavailable?: string;
  focus?: RunFocus;
  refresh?: number;
  specs?: ProjectOverviewSpec[];
  onOpenSpec?: (id: string) => void;
  onReturn?: () => void;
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

export function RunProgress({ projectHash, graph, unavailable, focus, refresh, specs, onOpenSpec, onReturn }: Props) {
  const [data, setData] = useState<StepSnapshot>();
  const [error, setError] = useState<string>();
  const graphId = graph?.id;
  const busy = !!graph && processorBusy(graph);
  const processor = useRef(graph);
  const watch = useRef<ReturnType<typeof stepWatch>>();
  const [generation, setGeneration] = useState("");
  const [selection, setSelection] = useState<{ node: string; id?: string }>();
  const [paging, setPaging] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const detail = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLElement>();
  const focusDetail = useRef(false);
  const detailsId = useId();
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
  const latest = progress?.scoped.find(a => a.node_id === selection?.node);
  const attempt = progress?.scoped.find(a => a.id === selection?.id);
  const underRow = !!attempt && !!progress?.historyRows.some(row => row.id === attempt.id);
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

  function closeDetails() {
    setSelection(undefined);
    watch.current?.select();
    (origin.current?.isConnected ? origin.current : heading.current)?.focus();
  }

  /** DAG / View latest: open newest scoped attempt for node; focus attempt heading. */
  function select(node: string, id = progress?.scoped.find(a => a.node_id === node)?.id) {
    if (!selection && document.activeElement instanceof HTMLElement) origin.current = document.activeElement;
    focusDetail.current = true;
    setSelection({ node, id });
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
    setSelection(next);
  }

  function retry() {
    if (unavailable) postMessage({ type: "refreshOverview", projectHash });
    else watch.current?.refresh();
  }

  const failure = unavailable || error;
  const spec = specs?.find(s => s.id === progress?.activeSpecId);
  const selectedNode = selection
    ? data?.topology.nodes.find(n => n.id === selection.node)
    : undefined;
  const detailsPanel: ReactNode = selection ? (
    <section className="attempt-details" id={detailsId} aria-labelledby="attempt-title">
      <h4 id="attempt-title" tabIndex={-1} ref={detail}>
        {selectedNode?.label ?? selection.node}
        {attempt && " · Attempt " + attempt.id}
      </h4>
      {selectedNode ? <SelectedStepConfig node={selectedNode} /> : null}
      <button className="btn secondary" onClick={closeDetails}>Close details</button>
      {latest && latest.id !== attempt?.id && <button className="btn secondary"
        onClick={() => select(selection.node)}>View latest attempt</button>}
      {attempt && data && graph ? <AttemptDetails key={attempt.id} attempt={attempt} data={data}
        projectHash={projectHash} graphId={graph.id} generation={generation} retry={retry} />
        : <p role="status">No known attempt · output unavailable</p>}
    </section>
  ) : null;

  return <section className="ws-section run-progress" aria-labelledby="run-title">
    <h3 id="run-title" ref={heading} tabIndex={-1}>Run progress{" "}
      <span aria-live="polite">
        {unavailable && focus ? `· ${focus.graphId} · Pinned · ${focus.executionId || "Execution unknown"}`
          : progress && !unavailable && `· ${progress.summary}`}
      </span>
    </h3>
    {data && !unavailable && progress?.hasScope && <p>
      {focus ? "Pinned run" : busy ? "Processing" : "Latest run"} ·{" "}
      {spec ? <a className="spec-link" href={`#spec-${spec.id}`} onClick={event => {
        event.preventDefault();
        onOpenSpec?.(spec.id);
      }}>{spec.name}</a>
        : "Spec unavailable"}
    </p>}
    {!focus && data && !unavailable && <span className="muted">
      {progress?.execution ? "Execution · " + progress.execution : "Execution unknown"}
    </span>}
    {focus && <button className="btn secondary" onClick={onReturn}>Return to live processor</button>}
    {failure && <button className="btn secondary" onClick={retry}>Retry</button>}
    {failure && <div role="alert">{failure}</div>}
    {!unavailable && (!graph ? <div>No project graphs</div>
      : data && progress ? <>
        {focus && !error && (paging ? <p role="status">Loading earlier attempts…</p>
          : (data.truncated || progress.needsOlder || progress.missingLinked || !progress.scoped.length) &&
            <p role="alert">Run unavailable or incomplete <button className="btn secondary" onClick={retry}>Retry</button></p>)}
        <DagCanvas topology={data.topology} statuses={progress.statuses}
          currentNodeId={progress.currentNodeId} selectedNodeId={selection?.node} select={select} />
        {selection && !underRow ? detailsPanel : null}
        <RunNodeHistory
          rows={progress.historyRows}
          activeSpecId={progress.activeSpecId}
          hasScope={progress.hasScope}
          selectedId={underRow ? attempt?.id : undefined}
          details={underRow ? detailsPanel : undefined}
          detailsId={detailsId}
          onSelect={selectHistory}
        />
      </>
      : !error && <div role="status">Loading run progress…</div>)}
  </section>;
}
