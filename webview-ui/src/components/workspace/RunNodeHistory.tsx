import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, StatusPill } from "./primitives";
import type { RunNodeHistoryRow } from "./projectRun";

interface Props {
  rows: RunNodeHistoryRow[];
  activeSpecId?: string;
  hasScope: boolean;
  selectedId?: string;
  details?: ReactNode;
  detailsId?: string;
  onSelect?: (node: string, id: string) => void;
}

export function RunNodeHistory({
  rows, activeSpecId, hasScope, selectedId, details, detailsId, onSelect,
}: Props) {
  const fallbackDetailsId = useId();
  const panelId = detailsId ?? fallbackDetailsId;
  const listRef = useRef<HTMLDivElement>(null);
  const prevSpec = useRef<string | undefined>(undefined);
  const [announce, setAnnounce] = useState(false);

  useEffect(() => {
    const changed = prevSpec.current !== undefined && prevSpec.current !== activeSpecId;
    const firstPaint = prevSpec.current === undefined && !!activeSpecId && rows.length > 0;
    prevSpec.current = activeSpecId;
    if (changed || firstPaint) {
      setAnnounce(true);
      const t = window.setTimeout(() => setAnnounce(false), 500);
      return () => window.clearTimeout(t);
    }
  }, [activeSpecId, rows.length]);

  const empty = !hasScope
    ? "No current or last spec run to show"
    : "No node runs for this spec yet";
  const expanded = !!selectedId && rows.some(row => row.id === selectedId) && details != null;

  return (
    <section className="run-node-history" aria-labelledby="graph-view-runs">
      {announce ? (
        <p className="sr-only" aria-live="polite">
          {hasScope
            ? rows.length
              ? `Showing ${rows.length} node runs for this spec`
              : "No node runs for this spec yet"
            : "No current or last spec run to show"}
        </p>
      ) : null}
      {!hasScope || rows.length === 0 ? (
        <EmptyState>{empty}</EmptyState>
      ) : (
        <div
          ref={listRef}
          className={`run-node-history-list${expanded ? " is-expanded" : ""}`}
          role="list"
          key={activeSpecId ?? "none"}
        >
          {rows.map(row => {
            const timing = row.started_at
              ? new Date(row.started_at).toLocaleString()
              : "Time unknown";
            const open = selectedId === row.id;
            const activate = onSelect
              ? () => onSelect(row.node_id, row.id)
              : undefined;
            const label = `${open ? "Collapse" : "Expand"} ${row.node_name} · ${row.status} · attempt ${row.id} · ${timing}`;
            return (
              <div key={row.id} role="listitem">
                {activate ? (
                  <button
                    type="button"
                    className="step-choice run-node-history-row"
                    aria-expanded={open}
                    aria-controls={open ? panelId : undefined}
                    aria-label={label}
                    onClick={activate}
                  >
                    <span className="run-node-history-name">{row.node_name}</span>
                    <StatusPill status={row.status}>{row.status}</StatusPill>
                    <span className="muted run-node-history-time">{timing}</span>
                  </button>
                ) : (
                  <div className="step-choice run-node-history-row readonly">
                    <span className="run-node-history-name">{row.node_name}</span>
                    <StatusPill status={row.status}>{row.status}</StatusPill>
                    <span className="muted run-node-history-time">{timing}</span>
                  </div>
                )}
                {open && details != null ? details : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
