import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";
import type { ProjectOverviewSnapshot } from "../../shared/protocol";

const chromium = spawnSync("chromium", ["--version"]).status === 0;

const snapshot: ProjectOverviewSnapshot = {
  projectHash: "p", name: "Test", path: "/test", status: "active", daemonLabel: "ok", updatedAt: 1,
  specs: [{ id: "a", name: "Alpha", status: "pending" }],
  members: [{ id: "a", name: "Alpha", status: "running" }, { id: "b", name: "Beta", status: "pending" }],
  hiddenQueues: [],
  queues: [{ id: "11111111-1111-4111-8111-111111111111", name: "Build" }],
  counts: { total: 1, done: 0, failed: 0, active: 1, queued: 0, skipped: 0 },
  graphs: [{ id: "g", name: "Build", status: "running", blocked: false,
    queueId: "11111111-1111-4111-8111-111111111111", currentNodeName: "Implement" }],
  activity: [], signals: [], specsByScope: [],
};

it.skipIf(!chromium)("Tooltip mounts on hover/focus, Escape hides, empty content skips bubble", () => {
  const dir = mkdtempSync(resolve("tooltip-"));
  try {
    buildSync({
      stdin: { resolveDir: resolve("webview-ui/src"), loader: "tsx", contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { Tooltip } from "./components/Tooltip";
        import { PanelView } from "./components/PanelView";
        import "./styles/vscode.css";

        const root = createRoot(document.querySelector("main"));
        function check(ok, label) {
          if (!ok) { document.body.dataset.result = label; throw Error(label); }
        }
        flushSync(() => root.render(<div>
          <Tooltip content="Hello tip"><button type="button" id="t" title="native">Tip</button></Tooltip>
          <Tooltip><button type="button" id="empty" title="keep-empty">Empty</button></Tooltip>
        </div>));

        const tip = document.getElementById("t");
        check(!tip.getAttribute("title"), "Tooltip strips child title");
        flushSync(() => tip.dispatchEvent(new PointerEvent("pointerenter")));
        let bubble = document.querySelector(".canopy-tooltip");
        check(bubble && bubble.textContent === "Hello tip", "hover mounts bubble");
        flushSync(() => tip.dispatchEvent(new PointerEvent("pointerleave")));
        check(!document.querySelector(".canopy-tooltip"), "leave hides bubble");

        flushSync(() => tip.focus());
        bubble = document.querySelector(".canopy-tooltip");
        check(bubble && bubble.textContent === "Hello tip", "focus mounts bubble");
        flushSync(() => tip.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        check(!document.querySelector(".canopy-tooltip"), "Escape hides when focused");
        check(document.activeElement === tip, "focus stays on trigger");

        const empty = document.getElementById("empty");
        flushSync(() => empty.dispatchEvent(new PointerEvent("pointerenter")));
        check(!document.querySelector(".canopy-tooltip"), "empty content no bubble");
        check(!empty.getAttribute("aria-describedby"), "empty no describedby");
        check(empty.getAttribute("title") === "keep-empty", "empty content keeps native title");

        const snapshot = ${JSON.stringify(snapshot)};
        flushSync(() => root.render(<PanelView overview={snapshot} onChangeQueue={() => {}} />));
        const add = document.querySelector('.backlog-actions .ops-icon');
        check(add, "backlog enqueue");
        check(!add.getAttribute("title"), "backlog enqueue no native title");
        check(!document.querySelector(".backlog-hint"), "no layout backlog-hint");
        check(!document.querySelector(".backlog-add"), "no text Add chrome");
        const described = add.getAttribute("aria-describedby");
        const sr = described && document.getElementById(described);
        check(sr && sr.classList.contains("sr-only") && sr.textContent.trim().length > 0,
          "backlog describedby sr-only");
        flushSync(() => add.dispatchEvent(new PointerEvent("pointerenter")));
        bubble = document.querySelector(".canopy-tooltip");
        check(bubble && bubble.textContent.trim() === sr.textContent.trim(), "backlog hint bubble");
        flushSync(() => add.dispatchEvent(new PointerEvent("pointerleave")));

        const move = document.querySelector('[aria-label="Move Alpha Left"]');
        check(move && move.getAttribute("aria-disabled") === "true", "ops move disabled");
        check(!move.getAttribute("title"), "ops move no native title");
        flushSync(() => move.dispatchEvent(new PointerEvent("pointerenter")));
        bubble = document.querySelector(".canopy-tooltip");
        check(bubble && /Running specs cannot be reordered/.test(bubble.textContent),
          "ops disable reason bubble");

        document.body.dataset.result = "passed";
      ` },
      bundle: true, jsx: "automatic", alias: { "@shared": resolve("shared") },
      outfile: resolve(dir, "test.js"),
    });
    const file = resolve(dir, "index.html");
    writeFileSync(file, `<link rel="stylesheet" href="test.css"><main></main>
      <script>window.onunhandledrejection = e => document.body.dataset.result ||= e.reason?.message || String(e.reason);
        window.acquireVsCodeApi = () => ({ postMessage() {} });
        window.onerror = msg => document.body.dataset.result ||= msg</script>
      <script src="test.js"></script>`);
    const run = spawnSync("chromium", ["--headless", "--disable-gpu", "--no-first-run", "--no-sandbox",
      "--window-size=1200,900", "--user-data-dir=" + resolve(dir, "profile"),
      "--virtual-time-budget=3000", "--dump-dom", pathToFileURL(file).href],
      { encoding: "utf8", timeout: 20000 });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.match(/data-result="([^"]*)"/)?.[1], run.stdout.slice(0, 800)).toBe("passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);
