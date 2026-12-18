import { useMemo, useState, useRef, useEffect } from "react";
import type { ProjectKnowledgeSnapshot } from "@shared/protocol";
import { Tooltip } from "../Tooltip";
import {
  EmptyState,
  FilterChips,
  SearchInput,
  SectionCard,
} from "./primitives";

interface KnowledgeTabProps {
  knowledge?: ProjectKnowledgeSnapshot;
  removals?: ReadonlyMap<string, string>;
  onRemove?: (entryId: string) => void;
  onRefresh?: () => void;
  loading?: boolean;
}

export function KnowledgeTab({ knowledge, loading, removals, onRemove, onRefresh }: KnowledgeTabProps) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [expanded, setExpanded] = useState<string | undefined>();

  const kinds = useMemo(() => {
    const values = new Set((knowledge?.entries ?? []).map((e) => e.kind));
    if (kind !== "all") values.add(kind);
    return ["all", ...[...values].sort()];
  }, [knowledge?.entries, kind]);

  const root = useRef<HTMLDivElement>(null);
  const focused = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (focused.current && !focused.current.isConnected) {
      if (document.activeElement === document.body) root.current?.querySelector("input")?.focus();
      focused.current = null;
    }
  }, [knowledge, kind, query]);

  const filtered = (knowledge?.entries ?? []).filter((entry) => {
    if (kind !== "all" && entry.kind !== kind) {
      return false;
    }
    const q = query.trim().toLowerCase();
    if (!q) {
      return true;
    }
    return (
      entry.title.toLowerCase().includes(q) ||
      entry.body.toLowerCase().includes(q) ||
      entry.tags.some((tag) => tag.toLowerCase().includes(q))
    );
  });

  return (
    <div ref={root} className="ws-tab knowledge-tab">
      <div className="toolbar-row">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Search project intelligence…"
        />
        {knowledge && !knowledge.error && (
          <span role="status" className="muted">{filtered.length} entries</span>
        )}
      </div>
      <FilterChips
        value={kind}
        onChange={setKind}
        options={kinds.map((k) => ({
          id: k,
          label: k === "all" ? "All kinds" : k,
        }))}
      />

      <SectionCard title="Project Intelligence Layer">
        {!knowledge ? (
          <div role="status">Loading knowledge…</div>
        ) : knowledge.error ? (
          <div role="alert">Failed to load knowledge: {knowledge.error}
            {onRefresh && <button type="button" className="btn secondary" onClick={onRefresh}>Retry</button>}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState>{knowledge.entries.length ? "No knowledge entries match." : "No project knowledge yet."}</EmptyState>
        ) : null}
        <div className="knowledge-grid" aria-busy={!knowledge || !!loading}>
          {!knowledge?.error && filtered.map((entry) => {
            const busy = removals?.has(entry.id) ?? false;
            const isOpen = expanded === entry.id;
            return (
              <article key={entry.id} className="knowledge-card">
                <header>
                  <div className="knowledge-title-row">
                    <h3>{entry.title}</h3>
                    <span className={`pill status-${entry.kind}`}>{entry.kind}</span>
                    <Tooltip content={entry.linkedFromAnotherProject
                      ? "Linked entries can only be removed from their own project."
                      : `Remove ${entry.title}`}>
                    <button
                      type="button"
                      className="btn ghost knowledge-remove"
                      disabled={entry.linkedFromAnotherProject}
                      aria-label={`Remove ${entry.title}`}
                      aria-disabled={busy || !!entry.linkedFromAnotherProject}
                      onFocus={event => { focused.current = event.currentTarget; }}
                      onClick={() => { if (!busy) onRemove?.(entry.id); }}
                    >
                      {busy ? <span role="status" aria-label="Removal pending">…</span> : (
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor">
                          <path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10M7 6v6M9 6v6" />
                        </svg>
                      )}
                    </button>
                    </Tooltip>
                  </div>
                  <div className="tag-row">
                    {entry.tags.map((tag) => (
                      <span key={tag} className="pill muted">
                        {tag}
                      </span>
                    ))}
                    {entry.importance ? (
                      <span className="pill muted">{entry.importance}</span>
                    ) : null}
                  </div>
                </header>
                <p id={`body-${entry.id}`} className={isOpen ? undefined : "clamp-3"}>{entry.body}</p>
                <button
                  type="button"
                  className="btn ghost"
                  aria-expanded={isOpen}
                  aria-controls={`body-${entry.id}`}
                  aria-label={`${isOpen ? "Collapse" : "Expand"} ${entry.title}`}
                  onFocus={(event) => { focused.current = event.currentTarget; }}
                  onClick={() =>
                    setExpanded((current) =>
                      current === entry.id ? undefined : entry.id,
                    )
                  }
                >
                  {isOpen ? "Collapse" : "Expand"}
                </button>
              </article>
            );
          })}
        </div>
      </SectionCard>
    </div>
  );
}
