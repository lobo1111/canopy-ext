import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

const chromium = spawnSync("chromium", ["--version"]).status === 0;

it.skipIf(!chromium)(
  "changing Model to composer-2.5 posts setAiModel; reselecting the current id posts nothing",
  () => {
    const dir = mkdtempSync(resolve("chat-model-select-"));
    try {
      buildSync({
        stdin: {
          resolveDir: resolve("webview-ui/src"),
          loader: "tsx",
          contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { ChatView } from "./components/ChatView";
        import "./styles/vscode.css";

        const posts = [];
        window.acquireVsCodeApi = () => ({ postMessage: (m) => posts.push(m) });

        const models = [
          { id: "", label: "Default" },
          { id: "composer-2.5", label: "Composer 2.5" },
        ];
        const scope = { kind: "general" };
        const providers = [{ id: "cursor", label: "Cursor", available: true }];

        const root = createRoot(document.querySelector("main"));
        function check(ok, label) {
          if (!ok) { document.body.dataset.result = label; throw Error(label); }
        }
        function modelSelect() {
          return document.querySelector('select[aria-label="AI model"]');
        }
        function setAiModelPosts() {
          return posts.filter((p) => p.type === "setAiModel");
        }
        function render(selectedModel) {
          flushSync(() => root.render(
            <ChatView
              scope={scope}
              messages={[]}
              aiStatus={{
                enabled: true,
                configuredProvider: "cursor",
                providers,
                models,
                modelsLoading: false,
                modelRevision: 3,
                selectedModel,
                modelTarget: "cursor",
              }}
            />
          ));
        }
        function choose(value) {
          const select = modelSelect();
          check(select, "model select present");
          flushSync(() => {
            select.value = value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
        }

        render("");
        check(modelSelect(), "AI model select rendered");
        check(!document.querySelector("datalist"), "no datalist");
        check(!document.getElementById("canopy-model-options"), "no canopy-model-options");
        choose("composer-2.5");
        check(setAiModelPosts().length === 1, "new pick posts one setAiModel");
        check(setAiModelPosts()[0].model === "composer-2.5", "posted model is composer-2.5");
        check(setAiModelPosts()[0].revision === 3, "posted current modelRevision");

        posts.length = 0;
        render("composer-2.5");
        choose("composer-2.5");
        check(setAiModelPosts().length === 0, "reselecting current id posts nothing");

        document.body.dataset.result = "passed";
      `,
        },
        bundle: true,
        jsx: "automatic",
        alias: { "@shared": resolve("shared") },
        outfile: resolve(dir, "test.js"),
      });
      const file = resolve(dir, "index.html");
      writeFileSync(
        file,
        `<link rel="stylesheet" href="test.css"><main></main>
      <script>window.onunhandledrejection = e => document.body.dataset.result ||= e.reason?.message || String(e.reason);
        window.onerror = msg => document.body.dataset.result ||= msg</script>
      <script src="test.js"></script>`,
      );
      const run = spawnSync(
        "chromium",
        [
          "--headless",
          "--disable-gpu",
          "--no-first-run",
          "--no-sandbox",
          "--window-size=1200,900",
          "--user-data-dir=" + resolve(dir, "profile"),
          "--virtual-time-budget=3000",
          "--dump-dom",
          pathToFileURL(file).href,
        ],
        { encoding: "utf8", timeout: 20000 },
      );
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.match(/data-result="([^"]*)"/)?.[1], run.stdout.slice(0, 800)).toBe(
        "passed",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60000,
);
