import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { backlogRows, columns, type BacklogSort } from "./backlogSort";
import { dashboardQueue, useSpecActions, type SpecActions } from "./specActions";
import { SpecReader } from "./SpecReader";
import { Icon } from "./OpsIcon";
import { isDashboardHiddenSpec, type GraphExecution, type SpecDetail, type QueueRequest, type QueueUpdate, type ProjectOverviewSnapshot } from "@shared/protocol";
import { Tooltip } from "../Tooltip";
import {
  EmptyState,
  FilterChips,
  SearchInput,
  SectionCard,
  StatusPill,
} from "./primitives";

interface BacklogTabProps {
  embedded?: boolean;
  onChangeQueue?: (request: QueueRequest) => void;
  actions?: SpecActions;
  update?: QueueUpdate;
  overview: ProjectOverviewSnapshot | Pick<ProjectOverviewSnapshot, "specs" | "queues" | "projectHash">
    & Partial<Pick<ProjectOverviewSnapshot, "status" | "specsUnavailable">>;
  sort: BacklogSort | null;
  onSort: (column: BacklogSort["column"]) => void;
  initialScope?: string;
  selectedSpecId?: string;
  detail?: SpecDetail;
  loading?: boolean;
  onOpenExecution?: (execution: GraphExecution) => void;
  onOpenSpec: (specId?: string) => void;
}

export function BacklogTab(props: BacklogTabProps) {
  if (props.overview.status === "offline" || props.overview.specsUnavailable) {
    return (
      <div className="ws-tab backlog-tab">
        <SectionCard title="Backlog"><p>Backlog unavailable</p></SectionCard>
      </div>
    );
  }
  return <BacklogTable {...props} />;
}

function BacklogTable({
  embedded, onChangeQueue, actions: shared, update,
  overview,
  sort,
  onSort,
  initialScope,
  selectedSpecId, detail, loading, onOpenExecution, onOpenSpec,
}: BacklogTabProps) {
  const actions = useSpecActions(overview.projectHash, "members" in overview ? overview.members : undefined, shared,
    "graphs" in overview ? overview.otherQueueMemberIds : undefined);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [scopeFilter, setScopeFilter] = useState(initialScope ?? "all");

  const scopes = useMemo(() => {
    if (embedded) return [];
    const values = new Set(
      overview.specs.map((s) => s.scope?.trim() || "unscoped"),
    );
    return ["all", ...[...values].sort()];
  }, [embedded, overview.specs]);

  const statuses = useMemo(() => {
    if (embedded) return [];
    const values = new Set(overview.specs.map((s) => s.status));
    return ["all", ...[...values].sort()];
  }, [embedded, overview.specs]);

  const headers = embedded ? columns.slice(0, 2) : columns;
  const filtered = embedded
    ? backlogRows(overview.specs.filter(spec => !isDashboardHiddenSpec(spec.status)),
      { query: "", statusFilter: "all", scopeFilter: "all" },
      sort && headers.some(([key]) => key === sort.column) ? sort : null)
    : backlogRows(overview.specs, { query, statusFilter, scopeFilter }, sort);
  const dashboard = embedded && "graphs" in overview ? overview : undefined;
  const queue = useMemo(() => dashboard && dashboardQueue(dashboard, update, onChangeQueue),
    [dashboard, update, onChangeQueue]);

  const regionId = useId();
  const container = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<string>();
  const disclosure = useRef<HTMLButtonElement>(null);
  const expanded = filtered.find(spec => spec.id === selectedSpecId);
  const [missing, setMissing] = useState<string>();
  useEffect(() => {
    if (missing && overview.specs.some(spec => spec.id === missing)) setMissing(undefined);
    const focused = focusedRow.current;
    if (focused && !filtered.some(spec => spec.id === focused)) {
      focusedRow.current = undefined;
      if (document.activeElement === document.body) {
        container.current?.querySelector<HTMLElement>(embedded ? "h2" : 'input[type="search"]')?.focus();
        if (!overview.specs.some(spec => spec.id === focused)) setMissing(focused);
      }
    }
    if (!selectedSpecId || expanded) return;
    if (!overview.specs.some(spec => spec.id === selectedSpecId)) setMissing(selectedSpecId);
    onOpenSpec(undefined);
  }, [embedded, filtered, missing, selectedSpecId, expanded, overview.specs, onOpenSpec]);

  // A preselected row on mount comes from Graph navigation.
  useEffect(() => {
    const button = disclosure.current;
    if (!button || document.activeElement === button) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: "nearest" });
  }, []);

  const table = filtered.length === 0 ? (
    <EmptyState>{embedded ? "No pending, running, or failed specs." : "No specs match the current filters."}</EmptyState>
  ) : (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            {headers.map(([column, label]) => {
              const direction = sort?.column === column ? sort.direction : undefined;
              return (
                <th key={column} scope="col" aria-sort={direction}>
                  <button type="button" aria-label={`Sort by ${label}`} onClick={() => onSort(column)}>
                    {label}
                    <span aria-hidden="true">
                      {direction && (direction === "ascending" ? "↑" : "↓")}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {filtered.map(spec => {
            const add = queue?.(spec.id, actions);
            const hintId = regionId + "-" + spec.id;
            const open = expanded === spec;
            const identity = [spec.code, spec.name].filter(Boolean).join(" ") || spec.id;
            const current = detail?.id === spec.id ? detail : undefined;
            return (
              <Fragment key={spec.id}>
                <tr data-spec={spec.id} draggable={add?.draggable ? true : undefined}>
                  <td>
                    <button type="button" className="backlog-disclosure"
                      ref={open ? disclosure : undefined}
                      aria-label={`${open ? "Collapse" : "Expand"} ${identity}`}
                      aria-expanded={open} aria-controls={open ? regionId : undefined}
                      onClick={() => {
                        setMissing(undefined);
                        onOpenSpec(open ? undefined : spec.id);
                      }}>
                      <span aria-hidden="true">{open ? "▾" : "▸"}</span> {spec.code ?? "—"}
                    </button>
                  </td>
                  <td>{embedded ? (
                    <BacklogName key={dashboard?.projectHash} spec={spec}
                      target={queue} actions={actions} hintId={hintId} />
                  ) : spec.name}</td>
                  {!embedded && <>
                    <td>{spec.scope?.trim() || "unscoped"}</td>
                    <td>{spec.graphName ?? "—"}</td>
                    <td><StatusPill status={spec.status}>{spec.status}</StatusPill></td>
                  </>}
                </tr>
                {open && (
                  <tr data-spec={spec.id}>
                    <td colSpan={headers.length}>
                      <span className="sr-only" role="status">
                        {identity}: {current ? "Spec loaded" : loading ? "Loading spec" : "Spec unavailable"}
                      </span>
                      <div className="backlog-detail" id={regionId} role="region"
                        aria-label={identity} aria-busy={!!loading}>
                        <SpecReader dashboardAdd={add} actions={actions} specId={spec.id} overview={overview} detail={current} loading={loading}
                          onOpenExecution={onOpenExecution} onRetry={() => {
                            disclosure.current?.focus();
                            onOpenSpec(spec.id);
                          }} />
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="ws-tab backlog-tab" ref={container}
      onFocus={event => {
        focusedRow.current = event.target.closest<HTMLElement>("[data-spec]")?.dataset.spec;
      }}
      onBlur={event => {
        if (event.relatedTarget || event.target.isConnected) focusedRow.current = undefined;
      }}>
      {embedded ? (
        <SectionCard title="Backlog" titleTabIndex={-1}>
          {missing && <div role="status">Spec unavailable: {missing}</div>}
          {table}
        </SectionCard>
      ) : (
        <>
          <div className="queue-summary">
            {overview.queues.length === 0 ? (
              <span className="muted">No queues bound to this project.</span>
            ) : (
              overview.queues.map((queue) => (
                <div key={queue.id} className="queue-summary-item">
                  <strong>Queue</strong>
                  <span className="muted">
                    {queue.graphName ? `bound to ${queue.graphName}` : "unbound"}
                  </span>
                </div>
              ))
            )}
            <span role="status" className="muted">{filtered.length} matching specs</span>
          </div>
          <div className="toolbar-row">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="Filter backlog specs…"
            />
            <FilterChips
              label="Status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={statuses.map((s) => ({
                id: s,
                label: s === "all" ? "All statuses" : s,
              }))}
            />
          </div>
          <FilterChips
            label="Scope"
            value={scopeFilter}
            onChange={setScopeFilter}
            options={scopes.map((s) => ({
              id: s,
              label: s === "all" ? "All scopes" : s,
            }))}
          />
          {missing && <div role="status">Spec unavailable: {missing}</div>}
          <SectionCard title="Project specs">{table}</SectionCard>
        </>
      )}
    </div>
  );
}

function enqueueLabel(
  identity: string,
  add: ReturnType<ReturnType<typeof dashboardQueue>> | undefined,
) {
  if (!add) return "No visible queues. Create a queue to add specs.";
  if (add.label === "Queueing…") return "Queueing…";
  if (add.queued && add.destination) return `Already queued in ${add.destination}`;
  if (add.disabled) return add.hint;
  if (add.destination) return `Enqueue ${identity} to ${add.destination}`;
  return add.hint;
}

function BacklogName({ spec, target, actions, hintId }: {
  spec: ProjectOverviewSnapshot["specs"][number];
  target?: ReturnType<typeof dashboardQueue>;
  actions: SpecActions;
  hintId: string;
}) {
  const add = target?.(spec.id, actions);
  const identity = spec.code || spec.name || spec.id;
  const label = enqueueLabel(identity, add);
  return (
    <div className="backlog-name">
      <span>{spec.name}</span>
      <div className="backlog-actions">
        <Tooltip content={label} id={hintId}>
          <button type="button" className="ops-icon"
            aria-label={label}
            aria-disabled={add?.disabled ?? true}
            onClick={() => add?.add()}>
            <Icon name="enqueue"/>
          </button>
        </Tooltip>
      </div>
      {add?.adding && <span role="status">Queueing to {add.destination}…</span>}
    </div>
  );
}
