import type {
  ProjectOverviewSnapshot,
  ProjectOverviewStatus,
} from "@shared/protocol";
import { effectiveGraphStatus } from "@shared/protocol";
import { postMessage } from "../vscodeApi";
import { Tooltip } from "./Tooltip";

interface ProjectOverviewProps {
  overview?: ProjectOverviewSnapshot;
  loading?: boolean;
}

export function ProjectOverview({ overview, loading }: ProjectOverviewProps) {
  if (!overview) {
    return (
      <div className="overview">
        <div className="empty">
          {loading ? "Loading project overview…" : "Open a project to see its overview."}
        </div>
      </div>
    );
  }

  const {
    name,
    projectHash,
    status,
    callout,
    counts,
    specs,
    specsByScope,
    graphs,
    queues,
    activity,
    signals,
  } = overview;

  const pipelineTotal =
    counts.active + counts.queued + counts.done + counts.failed || 1;

  return (
    <div className="overview">
      <header className="overview-header">
        <div className="overview-title-row">
          <h1>{name}</h1>
          <span className={`pill status-${status}`}>{status}</span>
          <button
            className="btn secondary"
            type="button"
            onClick={() =>
              postMessage({ type: "refreshOverview", projectHash })
            }
          >
            Refresh
          </button>
        </div>
        {callout ? <div className={`callout tone-${calloutTone(status)}`}>{callout}</div> : null}
      </header>

      <div className="kpi-row">
        <Kpi label="Active specs" value={counts.active} tone={counts.active ? "info" : undefined} />
        <Kpi label="Queued specs" value={counts.queued} tone={counts.queued ? "warning" : undefined} />
        <Kpi label="Done specs" value={counts.done} tone="success" />
        <Kpi label="Graphs" value={graphs.length} />
      </div>

      <section className="overview-section">
        <div className="section-head">
          <h2>Spec pipeline</h2>
          <span className="muted">
            {counts.done}/{counts.total} done
          </span>
        </div>
        <div className="pipeline" aria-label="Spec pipeline mix">
          <PipelineSeg
            label="Active"
            value={counts.active}
            total={pipelineTotal}
            tone="info"
          />
          <PipelineSeg
            label="Queued"
            value={counts.queued}
            total={pipelineTotal}
            tone="warning"
          />
          <PipelineSeg
            label="Done"
            value={counts.done}
            total={pipelineTotal}
            tone="success"
          />
          <PipelineSeg
            label="Failed"
            value={counts.failed}
            total={pipelineTotal}
            tone="danger"
          />
        </div>
        <div className="pipeline-legend">
          <span>Active {counts.active}</span>
          <span>Queued {counts.queued}</span>
          <span>Done {counts.done}</span>
          {counts.failed > 0 ? <span>Failed {counts.failed}</span> : null}
        </div>
      </section>

      <div className="overview-grid">
        <section className="overview-section">
          <h2>Specs</h2>
          {specs.length === 0 ? (
            <p className="muted">No specs for this project yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Scope</th>
                    <th>Status</th>
                    <th>Graph</th>
                  </tr>
                </thead>
                <tbody>
                  {specs.map((spec) => (
                    <tr key={spec.id}>
                      <td>{spec.code ?? "—"}</td>
                      <td>{spec.name}</td>
                      <td>{spec.scope ?? "—"}</td>
                      <td>
                        <span className={`pill status-${spec.status}`}>
                          {spec.status}
                        </span>
                      </td>
                      <td>{spec.graphName ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="overview-side">
          {specsByScope.length > 0 ? (
            <section className="overview-section">
              <h2>Specs by scope</h2>
              <ScopeBars items={specsByScope} />
            </section>
          ) : null}

          {queues.length > 0 ? (
            <section className="overview-section">
              <h2>Queues</h2>
              <div className="queue-list">
                {queues.map((queue) => (
                  <div key={queue.id} className="queue-card">
                    <div className="queue-name">Queue</div>
                    {queue.graphName ? (
                      <div className="muted">Bound to {queue.graphName}</div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      <section className="overview-section">
        <h2>Graphs</h2>
        {graphs.length === 0 ? (
          <p className="muted">No graphs for this project.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Graph</th>
                  <th>Status</th>
                  <th>Current node</th>
                  <th>Queue</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {graphs.map((graph) => {
                  const label = effectiveGraphStatus(graph.status, graph.blocked);
                  return (
                  <tr key={graph.id} className={graph.blocked ? "row-danger" : undefined}>
                    <td>{graph.name}</td>
                    <td>
                      <Tooltip content={graph.blocked ? graph.blocker : undefined}>
                        <span className={`pill status-${label}`}>
                          {label}
                        </span>
                      </Tooltip>
                    </td>
                    <td>{graph.currentNode ?? "—"}</td>
                    <td>{graph.queueId || graph.queueName ? "Queue" : "—"}</td>
                    <td>{graph.createdAt ?? "—"}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="overview-grid">
        {activity.length > 0 ? (
          <section className="overview-section">
            <h2>Recent activity</h2>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Source</th>
                    <th>Event</th>
                  </tr>
                </thead>
                <tbody>
                  {activity.map((entry) => (
                    <tr key={entry.id}>
                      <td>{entry.when}</td>
                      <td>{entry.source}</td>
                      <td>{entry.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {signals.length > 0 ? (
          <section className="overview-section">
            <h2>Project signals</h2>
            <div className="signal-list">
              {signals.map((signal) => (
                <article key={signal.id} className="signal-card">
                  <h3>{signal.title}</h3>
                  <p>{signal.body}</p>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function Kpi({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "info" | "warning" | "success";
}) {
  return (
    <div className={`kpi ${tone ? `tone-${tone}` : ""}`}>
      <div className="kpi-value">{value}</div>
      <div className="kpi-label">{label}</div>
    </div>
  );
}

function PipelineSeg({
  label,
  value,
  total,
  tone,
}: {
  label: string;
  value: number;
  total: number;
  tone: string;
}) {
  if (value <= 0) {
    return null;
  }
  const width = `${(value / total) * 100}%`;
  return (
    <Tooltip content={`${label}: ${value}`}>
      <div className={`pipeline-seg tone-${tone}`} style={{ width }} />
    </Tooltip>
  );
}

function ScopeBars({
  items,
}: {
  items: Array<{ scope: string; count: number }>;
}) {
  const max = Math.max(...items.map((i) => i.count), 1);
  return (
    <div className="scope-bars">
      {items.map((item) => (
        <div key={item.scope} className="scope-bar-row">
          <div className="scope-bar-label">{item.scope}</div>
          <div className="scope-bar-track">
            <div
              className="scope-bar-fill"
              style={{ width: `${(item.count / max) * 100}%` }}
            />
          </div>
          <div className="scope-bar-count">{item.count}</div>
        </div>
      ))}
    </div>
  );
}

function calloutTone(status: ProjectOverviewStatus): string {
  switch (status) {
    case "active":
      return "info";
    case "queued":
      return "warning";
    case "offline":
      return "danger";
    default:
      return "neutral";
  }
}
