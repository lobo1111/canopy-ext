import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("webview-ui/src/styles/vscode.css", "utf8");

it("stacks Queue over independently scrolling Backlog at every width", () => {
  expect(css).toMatch(/\.workspace-body\.ops-body\s*\{[^}]*overflow: hidden/);
  expect(css).toMatch(/\.ops-board\s*\{[^}]*height: 100%;[^}]*grid-template-columns: minmax\(0, 1fr\);[^}]*grid-template-rows: auto minmax\(0, 1fr\);/);
  expect(css).not.toContain(".ops-body .graph-tab");
  expect(css).not.toContain(".ops-board .run-progress");
  expect(css).toMatch(/\.ops-target \.section-head\s*\{[^}]*flex: none; flex-wrap: wrap/);
  expect(css).toMatch(/\.ops-board > \.backlog-tab\s*\{[^}]*min-width: 0;\s*min-height: 0;\s*overflow-y: auto/);
  expect(css).toMatch(
    /\.ops-board > \.backlog-tab \.ws-section\s*\{[^}]*min-width: 0;[^}]*padding: 8px;[^}]*border: 1px solid var\(--canopy-border\)/,
  );
  expect(css).toMatch(/\.ops-board > \.backlog-tab \.section-head\s*\{[^}]*flex: none;[^}]*margin: 0/);
  expect(css).not.toMatch(/\.ops-board > \.backlog-tab \.ws-section\s*\{[^}]*(max-height|overflow)/);
  expect(css).toMatch(/\.table-wrap\s*\{[^}]*overflow: auto/);
  expect(css).not.toMatch(/\.ops-board select\s*\{[^}]*max-width: 36%/);
  expect(css).toMatch(/\.queue-notices\s*\{[^}]*max-height:[^}]*overflow-y: auto/);
});

it("scrolls linked cards horizontally with vertical drop markers", () => {
  expect(css).toMatch(/\.queue-strip\s*\{[^}]*overflow-x: auto/);
  expect(css).toMatch(/\.queue-strip ol\s*\{[^}]*display: flex;[^}]*flex-wrap: nowrap/);
  expect(css).toMatch(/\.queue-strip ol\s*\{[^}]*gap: 20px/);
  const cardFlex = css.match(/\.ops-target \.queue-strip li\s*\{[^}]*flex: 0 0 (\d+)px/);
  expect(cardFlex?.[1]).toBeDefined();
  const cardBasis = Number(cardFlex![1]);
  expect(cardBasis).toBeLessThanOrEqual(160);
  expect(cardBasis).toBe(152);
  expect(css).toMatch(/\.queue-link\s*\{[^}]*width: 21px;[^}]*border-top: 1px solid var\(--canopy-border\)/);
  expect(css).toContain("inset 2px 0 var(--vscode-focusBorder)");
  expect(css).toContain("inset -2px 0 var(--vscode-focusBorder)");
  expect(css).toMatch(/forced-colors: active[^@]*border-left: 2px solid Highlight[^@]*border-right: 2px solid Highlight/);
  expect(css).toMatch(
    /\.ops-target \.queue-strip li\.problem\s*\{[^}]*(--vscode-charts-red|--vscode-errorForeground)/,
  );
});

it("themes the board and keeps icon targets at least 24px", () => {
  expect(css).toMatch(/\.ops-board \.ops-icon\s*\{[^}]*min-width: 24px;[^}]*min-height: 24px;[^}]*background: transparent/);
  expect(css).toMatch(/\.ops-board \.ops-icon\[aria-disabled=true\]\s*\{[^}]*opacity:\s*\.6/);
  expect(css).toMatch(/\.ops-board select, \.ops-board option\s*\{[^}]*--vscode-dropdown-background[^}]*--vscode-dropdown-foreground[^}]*--vscode-dropdown-border/);
});

it("FIX-48: parked Queue cards stay 152px, wrap meta, and drop card-scoped approval shrink", () => {
  expect(css).toMatch(/\.ops-target \.queue-strip li\s*\{[^}]*flex: 0 0 152px/);
  expect(css).toMatch(/\.ops-target \.queue-strip \.queue-meta\s*\{[^}]*flex-wrap:\s*wrap/);
  expect(css).not.toMatch(/\.ops-target \.queue-strip li \.graph-approval/);
  expect(css).not.toMatch(/\.queue-strip li \.graph-approval/);
  expect(css).not.toMatch(/\.queue-strip li \.graph-approval-actions \.btn/);
  expect(css).toMatch(
    /\.project-queues \[role=tab\] \.queue-tab-status\.status-awaiting_approval\s*\{[^}]*--vscode-charts-orange[^}]*#e2a03f/,
  );
});

it("FIX-38: awaiting_approval pill and approval panel use theme tokens", () => {
  expect(css).toMatch(
    /\.pill\.status-awaiting_approval\s*\{[^}]*--vscode-charts-orange[^}]*#e2a03f/,
  );
  expect(css).toMatch(
    /\.graph-approval\s*\{[^}]*--canopy-border[^}]*--canopy-bg[^}]*--canopy-fg/,
  );
  expect(css).toMatch(
    /\.graph-approval textarea\s*\{[^}]*--canopy-input-border[^}]*--canopy-input-bg[^}]*--canopy-input-fg/,
  );
  expect(css).not.toMatch(/\.graph-approval[^{]*\{[^}]*gray|grey|#ccc|#eee/i);
});

it("fills the Graph tab and sizes the DAG viewport without a 40vh cap", () => {
  expect(css).toMatch(
    /\.workspace-body\.graph-body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*height:\s*100%;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden/,
  );
  expect(css).toMatch(/\.graph-tab\s*\{[^}]*overflow:\s*hidden/);
  expect(css).toMatch(
    /\.graph-tab \.run-progress\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0/,
  );
  expect(css).toMatch(
    /\.graph-tab \.graph-view-panel\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden/,
  );
  expect(css).toMatch(
    /\.graph-tab \.run-progress \.dag-viewport\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*max-height:\s*none;[^}]*overflow:\s*hidden/,
  );
  expect(css).not.toMatch(/\.graph-tab \.run-progress \.dag-viewport\s*\{[^}]*28rem/);
  expect(css).not.toMatch(/\.dag-viewport[^{]*\{[^}]*40vh/);
  expect(css).not.toContain(".run-progress .dag-viewport { max-height: 40vh; }");
  expect(css).toMatch(/\.dag-viewport\s*\{[^}]*overflow:\s*auto;[^}]*max-height:\s*520px/);
  expect(css).toMatch(
    /\.graph-tab \.run-node-history-list\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*max-height:\s*none;[^}]*overflow:\s*auto/,
  );
  expect(css).not.toMatch(/\.graph-tab \.run-node-history-list\s*\{[^}]*14rem/);
  expect(css).toMatch(/\.graph-tab #graph-view-visualization-panel > \.attempt-details\s*\{[^}]*max-height:\s*40%;[^}]*overflow:\s*auto/);
  expect(css).toMatch(/\.workspace-body\.ops-body\s*\{[^}]*overflow: hidden/);
});

it("right-aligns Backlog enqueue in a flexible action track without layout hints", () => {
  expect(css).toMatch(
    /\.backlog-name\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/,
  );
  expect(css).not.toMatch(/\.backlog-name\s*\{[^}]*min\(28%,\s*14rem\)/);
  expect(css).not.toMatch(/\.backlog-name\s*\{[^}]*min\(40%,\s*14rem\)/);
  expect(css).toMatch(
    /\.backlog-actions\s*\{[^}]*display:\s*flex;[^}]*justify-self:\s*end/,
  );
  expect(css).toMatch(
    /\.backlog-name\s*>\s*:is\(\[role="status"\],\s*\[role="alert"\]\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/,
  );
  expect(css).not.toMatch(
    /\.backlog-name\s*>\s*:is\([^)]*\.backlog-hint[^)]*\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/,
  );
  expect(css).not.toContain(".backlog-name:not(:focus-within):not(:hover) .backlog-hint");
  expect(css).not.toContain(".backlog-add");
  expect(css).toMatch(
    /\.canopy-tooltip\s*\{[^}]*--vscode-editorWidget-background/,
  );
});
