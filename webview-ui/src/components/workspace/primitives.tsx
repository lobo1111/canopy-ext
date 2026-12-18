import type { ReactNode } from "react";

export function KpiCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: "info" | "warning" | "success" | "danger";
}) {
  return (
    <div className={`kpi ${tone ? `tone-${tone}` : ""}`}>
      <div className="kpi-value">{value}</div>
      <div className="kpi-label">{label}</div>
    </div>
  );
}

export function StatusPill({
  status,
  children,
}: {
  status?: string;
  children?: ReactNode;
}) {
  const normalized = (status ?? "").toLowerCase().replace(/\s+/g, "-");
  return (
    <span className={`pill status-${normalized || "muted"}`}>
      {children ?? status ?? "—"}
    </span>
  );
}

export function FilterChips({
  label,
  options,
  value,
  onChange,
}: {
  label?: string;
  options: Array<{ id: string; label: string }>;
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="filter-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          aria-pressed={value === option.id}
          type="button"
          className={`chip ${value === option.id ? "active" : ""}`}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <input
      className="search-input"
      type="search"
      aria-label={placeholder}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function SectionCard({
  title,
  titleTabIndex,
  action,
  children,
}: {
  title: string;
  titleTabIndex?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ws-section">
      <div className="section-head">
        <h2 tabIndex={titleTabIndex}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function CollapsibleSection({
  title,
  defaultOpen = true,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="collapsible" open={defaultOpen}>
      <summary>{title}</summary>
      <div className="collapsible-body">{children}</div>
    </details>
  );
}

export function LinkButton({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="btn ghost" onClick={onClick}>
      {children}
    </button>
  );
}
