import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { RunNodeHistoryRow } from "./projectRun";
import { RunNodeHistory } from "./RunNodeHistory";
import { nextHistorySelection } from "./RunProgress";
import { AttemptDetails } from "./AttemptDetails";
import type { StepAttempt } from "@shared/protocol";

const rows: RunNodeHistoryRow[] = [
  { id: "a1", node_id: "N1", node_name: "Design", status: "pass", started_at: "2026-01-01T10:00:00Z" },
  { id: "a2", node_id: "N2", node_name: "Implement", status: "running", started_at: "2026-01-01T11:00:00Z" },
  { id: "a2r", node_id: "N2", node_name: "Implement", status: "failed", started_at: "2026-01-01T10:30:00Z" },
];

function details(id = "panel") {
  return <section className="attempt-details" id={id} aria-labelledby="attempt-title">
    <h4 id="attempt-title">Details</h4>
    <p>Panel body</p>
  </section>;
}

function render(selectedId?: string, extra?: Partial<Parameters<typeof RunNodeHistory>[0]>) {
  return renderToStaticMarkup(
    <RunNodeHistory
      rows={rows}
      hasScope
      activeSpecId="spec-1"
      selectedId={selectedId}
      details={selectedId ? details("details-panel") : undefined}
      detailsId="details-panel"
      onSelect={() => {}}
      {...extra}
    />,
  );
}

describe("RunNodeHistory expand-under-row", () => {
  it("mounts details after the selected row button and before the next listitem", () => {
    const html = render("a2");
    expect(html.match(/class="attempt-details"/g)).toHaveLength(1);
    expect(html).toContain('class="run-node-history-list is-expanded"');

    const list = html.match(/role="list"[^>]*>([\s\S]*)<\/div><\/section>/)?.[1] ?? "";
    const items = [...list.matchAll(/role="listitem">([\s\S]*?)(?=<div role="listitem">|$)/g)].map(m => m[1]);
    expect(items).toHaveLength(3);

    const middle = items[1];
    expect(middle).toMatch(/aria-expanded="true"/);
    expect(middle).toContain('aria-controls="details-panel"');
    expect(middle).toMatch(/<\/button><section class="attempt-details" id="details-panel"/);
    expect(middle.indexOf("</button>")).toBeLessThan(middle.indexOf("attempt-details"));
    expect(middle.indexOf("attempt-details")).toBeLessThan(middle.lastIndexOf("</div>"));

    expect(items[0]).toContain('aria-expanded="false"');
    expect(items[0]).not.toContain("aria-controls");
    expect(items[0]).not.toContain("attempt-details");
    expect(items[2]).toContain('aria-expanded="false"');
    expect(items[2]).not.toContain("attempt-details");

    // Not after the whole list: last listitem must close without a trailing panel sibling.
    expect(html).not.toMatch(/<\/div><\/div><section class="attempt-details"/);
  });

  it("matches attempt id so a retry expands under its own row", () => {
    const html = render("a2r");
    expect(html.match(/class="attempt-details"/g)).toHaveLength(1);
    expect(html).toMatch(/attempt a2r[\s\S]*?<\/button><section class="attempt-details"/);
    expect(html).toContain("Collapse Implement · failed · attempt a2r");
    expect(html).toContain("Expand Implement · running · attempt a2");
  });

  it("collapses when nothing is selected and keeps Expand labels", () => {
    const html = render(undefined);
    expect(html).not.toContain("attempt-details");
    expect(html).not.toContain("is-expanded");
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(3);
    expect(html).not.toContain("aria-controls");
    expect(html).toContain('aria-label="Expand Design · pass · attempt a1');
    expect(html).not.toContain("aria-pressed");
    expect(html).not.toContain("<h4>Node runs</h4>");
    expect(html).toContain('aria-labelledby="graph-view-runs"');
  });

  it("renders readonly rows without disclosure controls when onSelect is omitted", () => {
    const html = renderToStaticMarkup(
      <RunNodeHistory rows={rows} hasScope selectedId="a2" details={details()} />,
    );
    expect(html).not.toMatch(/<button/);
    expect(html).not.toContain("aria-expanded");
    expect(html).toContain("readonly");
    expect(html).toContain("attempt-details");
  });
});

describe("history selection toggle", () => {
  it("opens, collapses identical id, switches, and leaves close/latest as clear/newest", () => {
    expect(nextHistorySelection(undefined, "N2", "a2")).toEqual({ node: "N2", id: "a2" });
    expect(nextHistorySelection({ node: "N2", id: "a2" }, "N2", "a2")).toBeUndefined();
    expect(nextHistorySelection({ node: "N2", id: "a2" }, "N2", "a2r")).toEqual({ node: "N2", id: "a2r" });
    expect(nextHistorySelection({ node: "N2", id: "a2" }, "N1", "a1")).toEqual({ node: "N1", id: "a1" });
    // Close / View latest are explicit clear or newest-by-node (not toggle).
    expect(nextHistorySelection({ node: "N2", id: "a2r" }, "N2", "a2")).toEqual({ node: "N2", id: "a2" });
  });
});

describe("AttemptDetails under-row regression", () => {
  it("still renders Input/Conversation/Output tabs when nested in a history listitem", () => {
    const attempt: StepAttempt = {
      id: "a2", node_id: "N2", status: "running",
    };
    const nested = renderToStaticMarkup(
      <RunNodeHistory
        rows={rows}
        hasScope
        selectedId="a2"
        detailsId="d1"
        onSelect={() => {}}
        details={
          <section className="attempt-details" id="d1">
            <AttemptDetails
              attempt={attempt}
              data={{ events: [] }}
              projectHash="p"
              graphId="g"
              generation="1"
              retry={() => {}}
            />
          </section>
        }
      />,
    );
    expect(nested.match(/class="attempt-details"/g)).toHaveLength(1);
    expect(nested).toMatch(/<\/button><section class="attempt-details" id="d1"/);
    expect(nested).toContain('role="tablist"');
    expect(nested).toContain("Input");
    expect(nested).toContain("Conversation");
    expect(nested).toContain("Output");
  });
});
