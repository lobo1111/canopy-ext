import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  GraphExecution,
  ProjectOverviewSnapshot,
  SpecDetail,
} from "@shared/protocol";
import {
  resolveSpecActionState,
} from "@shared/protocol";
import { graphQueue, useSpecActions, type SpecActions } from "./specActions";
import { Tooltip } from "../Tooltip";
import {
  CollapsibleSection,
  EmptyState,
  SectionCard,
  StatusPill,
} from "./primitives";

interface SpecReaderProps {
  dashboardAdd?: { pending: boolean; disabled: boolean; destination?: string; add(): void; hint: string };
  specId: string;
  overview: Pick<ProjectOverviewSnapshot, "projectHash" | "queues"> &
    Partial<Pick<ProjectOverviewSnapshot, "hiddenQueues">>;
  onRetry?: () => void;
  detail?: SpecDetail;
  loading?: boolean;
  onOpenExecution?: (execution: GraphExecution) => void;
}

type ActionKind = "run" | "queue";

export function SpecReader({
  dashboardAdd, actions: shared,
  specId,
  overview,
  detail,
  loading,
  onRetry,
  onOpenExecution,
}: SpecReaderProps & { actions?: SpecActions }) {
  const actions = useSpecActions(overview.projectHash, undefined, shared);
  const [graphId, setGraphId] = useState("");
  const entry = actions.get(specId);
  const pending = dashboardAdd?.pending ? "queue" : entry?.result ? undefined : entry?.action;
  const [status, setStatus] = useState<{
    kind: "ok" | "error";
    text: string;
    action?: ActionKind;
  }>();
  const statusRef = useRef<HTMLDivElement>(null);
  const runBtnRef = useRef<HTMLButtonElement>(null);
  const queueBtnRef = useRef<HTMLButtonElement>(null);

  const ready = !!detail;
  const graphs = detail?.projectGraphs ?? [];
  const selectedGraph = graphs.find(g => g.id === graphId) ?? graphs[0];

  useEffect(() => {
    setStatus(undefined);
  }, [specId, overview.projectHash]);

  useEffect(() => {
    if (!status || !ready) return;
    if (status.kind === "ok") statusRef.current?.focus();
    else (status.action === "run" ? runBtnRef : queueBtnRef).current?.focus();
  }, [status, ready]);

  const actionState = resolveSpecActionState(selectedGraph, pending);
  const graphGate = graphQueue(
    { queues: overview.queues, hiddenQueues: overview.hiddenQueues ?? [] },
    selectedGraph,
  );
  // Hide beats busy/pending for the eligibility hint.
  const hideReason = graphGate.disabled ? graphGate.reason : undefined;
  const runDisabled = !!hideReason || actionState.runDisabled;
  const queueDisabled = dashboardAdd
    ? dashboardAdd.disabled
    : !!hideReason || actionState.queueDisabled;
  const eligibilityHint =
    hideReason ??
    actionState.hint ??
    (graphs.length === 0 ? "No graphs in this project" : undefined);
  const actionTitle = hideReason ?? dashboardAdd?.hint;

  const postAction = (action: ActionKind) => {
    if (!detail || pending) {
      return;
    }
    if (hideReason && (action === "run" || !dashboardAdd)) {
      return;
    }
    setStatus(undefined);
    actions.submit(specId, action, selectedGraph, message => {
      setStatus({ kind: message.ok ? "ok" : "error", text: message.message, action });
    });
  };

  const linked = detail?.linkedExecutions ?? [];
  const specLabel = detail?.code ?? detail?.name ?? "spec";

  return (
      <section className="specs-detail">
        {loading && !detail ? <EmptyState>Loading spec…</EmptyState> : null}
        {!loading && !detail ? (
          <EmptyState>
            Spec unavailable. {onRetry && <button type="button" className="btn secondary" onClick={onRetry}>Retry</button>}
          </EmptyState>
        ) : null}
        {detail ? (
          <div className="spec-reader">
            <header className="spec-reader-header">
              <h2>
                {detail.code ? `${detail.code}: ` : ""}
                {detail.name}
              </h2>
              <div className="spec-meta-row">
                <StatusPill status={detail.status}>{detail.status}</StatusPill>
                {detail.scope ? <span className="pill muted">{detail.scope}</span> : null}
                {detail.type ? <span className="pill muted">{detail.type}</span> : null}
                {detail.graphName ? (
                  <span className="pill muted">{detail.graphName}</span>
                ) : null}
              </div>
              {detail.commitMessage ? (
                <p className="muted mono">{detail.commitMessage}</p>
              ) : null}
            </header>

            <SectionCard title="Run on graph">
              <div className="spec-run-controls" aria-busy={pending ? "true" : undefined}>
                <label className="select-label">
                  Graph to run this spec
                  <select
                    aria-label="Graph to run this spec"
                    value={selectedGraph?.id ?? ""}
                    disabled={graphs.length === 0 || !!pending}
                    onChange={(e) => setGraphId(e.target.value)}
                  >
                    {graphs.length === 0 ? (
                      <option value="">No graphs available</option>
                    ) : (
                      graphs.map((graph) => (
                        <option key={graph.id} value={graph.id}>
                          {graph.name}
                          {graph.queueId || graph.queueName ? " · Queue" : ""}
                          {graph.busy ? " · busy" : ""}
                        </option>
                      ))
                    )}
                  </select>
                </label>
                {eligibilityHint ? (
                  <p className="muted">{eligibilityHint}</p>
                ) : null}
                <div className="toolbar-row">
                  <Tooltip content={hideReason}>
                    <button
                      ref={runBtnRef}
                      type="button"
                      className="btn"
                      disabled={runDisabled}
                      aria-label={`Run now ${specLabel}`}
                      onClick={() => postAction("run")}
                    >
                      {pending === "run" ? "Starting…" : "Run now"}
                    </button>
                  </Tooltip>
                  <Tooltip content={actionTitle}>
                    <button
                      ref={queueBtnRef}
                      type="button"
                      className="btn secondary"
                      disabled={queueDisabled}
                      aria-label={`Add ${specLabel} to queue${dashboardAdd?.destination ? " " + dashboardAdd.destination : ""}`}
                      onClick={dashboardAdd?.add ?? (() => postAction("queue"))}
                    >
                      {pending === "queue" ? "Queueing…" : "Add to queue"}{dashboardAdd?.destination && " · " + dashboardAdd.destination}
                    </button>
                  </Tooltip>
                  {status?.kind === "error" ? (
                    <Tooltip content={status.action === "queue" ? actionTitle : hideReason}>
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={status.action === "queue" ? queueDisabled : runDisabled}
                        onClick={() => postAction(status.action ?? "run")}
                      >
                        Retry
                      </button>
                    </Tooltip>
                  ) : null}
                </div>
                {status?.kind === "error" && <div role="alert">{status.text}</div>}
                {status?.kind === "ok" ? (
                  <div
                    ref={statusRef}
                    tabIndex={-1}
                    role="status"
                    className="muted"
                  >
                    {status.text}
                  </div>
                ) : null}
              </div>

              <div
                className="linked-executions"
                aria-label="Linked graph executions"
              >
                <h3 className="section-subtitle">Linked executions</h3>
                {linked.length === 0 ? (
                  <EmptyState>
                    No linked executions. Legacy attempts without an execution id
                    stay unlabeled until the daemon provides one.
                  </EmptyState>
                ) : (
                  <ul className="linked-execution-list">
                    {linked.map((exec) => {
                      const key = `${exec.graphId}:${exec.id ?? "unknown"}:${exec.startedAt ?? ""}:${exec.attemptIds[0] ?? ""}`;
                      const shortId = exec.id
                        ? exec.id.slice(0, 8)
                        : "execution unknown";
                      return (
                        <li key={key}>
                          <button
                            type="button"
                            className="linked-execution-row"
                            onClick={() =>
                              onOpenExecution?.(exec)
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onOpenExecution?.(exec);
                              }
                            }}
                          >
                            <span>{exec.specCode ?? detail.code ?? "unscoped"}</span>
                            <StatusPill status={exec.status}>{exec.status}</StatusPill>
                            <span className="muted">
                              {formatWhen(exec.startedAt)}
                            </span>
                            <span className="mono muted">{shortId}</span>
                            <span className="muted">{exec.graphName ?? exec.graphId.slice(0, 8)}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </SectionCard>

            {detail.sections.length === 0 ? (
              <div className="markdown-body">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {detail.description || "_No description._"}
                </ReactMarkdown>
              </div>
            ) : (
              detail.sections.map((section) => (
                <CollapsibleSection key={section.id} title={section.title}>
                  <div className="markdown-body">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {section.body}
                    </ReactMarkdown>
                  </div>
                </CollapsibleSection>
              ))
            )}

            <CollapsibleSection title={`Notes (${detail.notes.length})`}>
              {detail.notes.length === 0 ? (
                <EmptyState>No notes for this spec yet.</EmptyState>
              ) : (
                <div className="notes-thread">
                  {detail.notes.map((note) => (
                    <article key={note.id} className="note-card">
                      <div className="note-head">
                        <strong>{note.author}</strong>
                        <span className="pill muted">{note.kind}</span>
                        <span className="muted">{note.when}</span>
                      </div>
                      <div className="markdown-body">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {note.body}
                        </ReactMarkdown>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </CollapsibleSection>
          </div>
        ) : null}
      </section>
  );
}

function formatWhen(value?: string): string {
  if (!value) {
    return "—";
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    return value;
  }
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
