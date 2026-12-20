import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BacklogTab } from "./BacklogTab";
import { backlogRows, nextSort, type BacklogSort } from "./backlogSort";

const filters = { query: "", statusFilter: "all", scopeFilter: "all" };
const specs = [
  { id: "c", code: "A10", name: "Beta", scope: " api ", graphName: "Z", status: "Done" },
  { id: "b", code: "a2", name: "Gamma", scope: "web", graphName: "A", status: "Running" },
  { id: "a", code: "B", name: "Alpha", scope: "core", graphName: "M", status: "Queued" },
];
const ids = (rows: { id: string }[]) => rows.map(row => row.id).join("");

describe("Backlog sorting", () => {
  it.each([
    ["code", "bca"], ["name", "acb"], ["scope", "cab"],
    ["graphName", "bac"], ["status", "cab"],
  ] as const)("cycles %s without changing incoming order", (column, expected) => {
    const asc = nextSort(null, column);
    const desc = nextSort(asc, column);
    expect(asc).toEqual({ column, direction: "ascending" });
    expect(nextSort(desc, column)).toEqual(asc);
    expect(ids(backlogRows(specs, filters, asc))).toBe(expected);
    expect(ids(backlogRows(specs, filters, desc))).toBe([...expected].reverse().join(""));
    expect(ids(backlogRows(specs, filters, null))).toBe("cba");
  });

  it("starts a different column ascending from either direction", () => {
    const asc = nextSort(null, "name");
    for (const current of [asc, nextSort(asc, "name")]) {
      expect(nextSort(current, "status")).toEqual({ column: "status", direction: "ascending" });
    }
  });

  it("keeps all filters through empty results and refreshed data", () => {
    const selected = { query: " BEt ", scopeFilter: "api", statusFilter: "Done" };
    const sort = nextSort(null, "code");
    const base = specs[0];
    const excluded = [
      { ...base, id: "x", name: "Other" },
      { ...base, id: "y", status: "Running" },
      { ...base, id: "z", scope: "web" },
    ];
    expect(backlogRows(excluded, selected, sort)).toEqual([]);
    const refreshed = [...excluded, base, { ...base, id: "d", code: "A1" }];
    expect(ids(backlogRows(refreshed, selected, null))).toBe("cd");
    expect(ids(backlogRows(refreshed, selected, sort))).toBe("dc");
  });

  it.each(["scope", "graphName"] as const)("keeps missing %s last and ties in raw id order", column => {
    const rows = [undefined, "—", " ", column === "scope" ? "unscoped" : "", "A", "a", "Z"]
      .map((value, i) => ({ id: "gfedcba"[i], name: "Spec", status: "Done", [column]: value }));
    const asc = nextSort(null, column);
    expect(ids(backlogRows(rows, filters, asc))).toBe("bcadefg");
    expect(ids(backlogRows(rows, filters, nextSort(asc, column)))).toBe("abcdefg");
  });

  it("exposes one active header and preserves status pills and empty feedback", () => {
    const render = (sort: BacklogSort | null, rows = specs) => renderToStaticMarkup(
      <BacklogTab overview={{ projectHash: "p", specs: rows, queues: [] }} sort={sort} onSort={() => {}} onOpenSpec={() => {}} />,
    );
    const initial = render(null);
    expect(initial).not.toMatch(/aria-sort|↑|↓/);
    expect([...initial.matchAll(/aria-label="Sort by (\w+)"/g)].map(m => m[1]))
      .toEqual(["Code", "Name", "Scope", "Graph", "Status"]);
    const asc = nextSort(null, "status");
    expect(render(asc)).toContain('aria-sort="ascending"');
    const html = render(nextSort(asc, "status"));
    expect(html.match(/aria-sort=/g)).toHaveLength(1);
    expect(html).toContain('scope="col" aria-sort="descending"><button type="button" aria-label="Sort by Status"');
    expect(html).toContain('aria-hidden="true">↓');
    expect(html.indexOf("Gamma")).toBeLessThan(html.indexOf("Beta"));
    expect(html).toContain('class="pill status-running">Running</span>');
    expect(render(asc, [])).toContain("No specs match the current filters.");
  });
});

describe.each([false, true])("Backlog disclosure embedded=%s", embedded => {
  it("defaults to all scopes and statuses in snapshot order", () => {
    const rows = ["failed", "completed", "running", "pending", "skipped"].map(status => ({ id: status, name: status, status }));
    const html = renderToStaticMarkup(
      <BacklogTab embedded={embedded} overview={{ projectHash: "p", specs: rows, queues: [] }}
        sort={null} onSort={() => {}} onOpenSpec={() => {}} />,
    );
    const headers = [...html.matchAll(/aria-label="Sort by (\w+)"/g)].map(m => m[1]);
    if (embedded) {
      expect(headers).toEqual(["Code", "Name"]);
      expect(html).not.toMatch(/matching specs|type="search"|All statuses|All scopes|completed|skipped/);
      expect(html).not.toContain("queue-summary");
      expect(html).toMatch(/class="ws-section"[^>]*>[\s\S]*<h2 tabindex="-1">Backlog<\/h2>[\s\S]*class="data-table"/);
      expect(html).toMatch(/<tbody>.*Expand failed.*Expand running.*Expand pending/);
      expect(html).not.toMatch(/Expand skipped|Expand completed/);
      expect(html.match(/<td>/g)).toHaveLength(6);
      expect(html).not.toMatch(/<select|Graph for /);
      expect(html).toContain("No visible queues. Create a queue to add specs.");
      expect(html.match(/class="ops-icon"/g)).toHaveLength(3);
      expect(html.match(/aria-label="No visible queues\. Create a queue to add specs\."/g)).toHaveLength(3);
      // FIX-31: Tooltip-wrapped enqueue must not also emit native title chrome.
      expect(html).not.toMatch(/class="ops-icon"[^>]*\stitle=/);
    } else {
      expect(headers).toEqual(["Code", "Name", "Scope", "Graph", "Status"]);
      expect(html).toContain("queue-summary");
      expect(html).toContain("<h2>Project specs</h2>");
      expect(html).toMatch(/5 matching specs.*type="search".*aria-pressed="true"[^>]*>All statuses.*aria-pressed="true"[^>]*>All scopes/);
      expect(html).toMatch(/<tbody>.*Expand failed.*Expand completed.*Expand running.*Expand pending.*Expand skipped/);
    }
    expect(html.includes("No queues bound")).toBe(!embedded);
  });

  const render = (selectedSpecId?: string, loading = false, initialScope?: string, sort: BacklogSort | null = null) =>
    renderToStaticMarkup(
      <BacklogTab embedded={embedded} overview={{ projectHash: "p", specs, queues: [] }} selectedSpecId={selectedSpecId}
        detail={{ ...specs[1], description: "**full description**", sections: [], notes: [] }}
        loading={loading} initialScope={initialScope} sort={sort} onSort={() => {}} onOpenSpec={() => {}} />,
    );

  it.skipIf(!embedded)("keeps empty and expanded detail inside the Backlog section card", () => {
    const empty = renderToStaticMarkup(
      <BacklogTab embedded overview={{ projectHash: "p", specs: [], queues: [] }}
        sort={null} onSort={() => {}} onOpenSpec={() => {}} />,
    );
    expect(empty).not.toContain("queue-summary");
    expect(empty).toMatch(/class="ws-section"[^>]*>[\s\S]*<h2 tabindex="-1">Backlog<\/h2>[\s\S]*No pending, running, or failed specs\./);
    const expanded = render("b");
    expect(expanded).toMatch(/class="ws-section"[^>]*>[\s\S]*<h2 tabindex="-1">Backlog<\/h2>[\s\S]*role="region"/);
    expect(expanded).toContain("full description");
  });

  it.each([{ status: "offline" as const }, { specsUnavailable: true }])("gates stale specs on %o", state => {
    const html = renderToStaticMarkup(
      <BacklogTab embedded={embedded} overview={{ projectHash: "p", specs, queues: [], ...state }}
        selectedSpecId="b" sort={null} onSort={() => {}} onOpenSpec={() => {}} />,
    );
    expect(html).toContain("Backlog unavailable");
    expect(html).not.toMatch(/<table|Gamma|Spec unavailable|Retry/);
  });

  it("only mounts the selected reader and follows the spec across reorders", () => {
    expect(render()).not.toContain('role="region"');
    const asc = nextSort(null, "name");
    for (const sort of [asc, nextSort(asc, "name")]) {
      const html = render("b", false, undefined, sort);
      expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
      expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
      expect(html).toContain('aria-label="Expand B Alpha"');
      expect(html).toContain(`</tr><tr data-spec="b"><td colSpan="${embedded ? 2 : 5}">`);
      const region = html.match(/aria-controls="([^"]+)"/)?.[1];
      expect(html).toContain(`id="${region}" role="region" aria-label="a2 Gamma"`);
      expect(html).toContain("<strong>full description</strong>");
      expect(html.indexOf("full description") < html.indexOf("Alpha")).toBe(sort !== asc);
    }
  });

  it("excludes filtered selections even when no specs match", () => {
    for (const scope of ["core", "missing"]) {
      const html = render("b", false, scope, nextSort(null, "scope"));
      if (embedded) {
        expect(html).toContain("full description");
        expect(html).not.toContain("aria-sort");
        expect(html.indexOf("Beta")).toBeLessThan(html.indexOf("Alpha"));
      } else expect(html).not.toMatch(/role="region"|full description/);
    }
  });

  it("hides stale detail and offers a single retry after loading fails", () => {
    const loading = render("a", true);
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain("Loading spec…");
    expect(loading).not.toMatch(/Retry|full description/);
    const failed = render("a");
    expect(failed).toContain("Spec unavailable.");
    expect(failed.match(/>Retry</g)).toHaveLength(1);
    expect(failed).not.toContain("full description");
  });
});
