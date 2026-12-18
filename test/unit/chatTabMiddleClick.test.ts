import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

const chromium = spawnSync("chromium", ["--version"]).status === 0;

it.skipIf(!chromium)(
  "middle-click / auxclick on a chat tab deletes once; + and left-click stay distinct",
  () => {
    const dir = mkdtempSync(resolve("chat-tab-middle-click-"));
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

        const threads = [
          { id: "t1", title: "One", busy: false, createdAt: 1, updatedAt: 1 },
          { id: "t2", title: "Two", busy: true, createdAt: 2, updatedAt: 2 },
        ];
        const scope = { kind: "general" };

        const root = createRoot(document.querySelector("main"));
        function check(ok, label) {
          if (!ok) { document.body.dataset.result = label; throw Error(label); }
        }
        function deletes() {
          return posts.filter((p) => p.type === "deleteChat");
        }
        function selects() {
          return posts.filter((p) => p.type === "selectChat");
        }
        function aux(el) {
          flushSync(() => el.dispatchEvent(new MouseEvent("auxclick", {
            button: 1, bubbles: true, cancelable: true,
          })));
        }

        flushSync(() => root.render(
          <ChatView scope={scope} messages={[]} threads={threads} activeChatId="t1" />
        ));

        const tab2 = document.getElementById("tab-t2");
        check(tab2, "tab-t2 present");
        const before = posts.length;
        aux(tab2);
        check(deletes().length === 1, "auxclick tab → one deleteChat");
        check(deletes()[0].chatId === "t2" && deletes()[0].scope.kind === "general",
          "deleteChat targets t2");
        check(selects().length === 0, "auxclick does not selectChat");
        check(posts.length === before + 1, "no extra posts from tab auxclick");

        posts.length = 0;
        const title = tab2.querySelector(".chat-tab-title");
        check(title && title.textContent.includes("Two"), "title chrome present");
        check(title.textContent.includes("\u2026"), "busy prefix on title");
        aux(title);
        check(deletes().length === 1 && deletes()[0].chatId === "t2",
          "auxclick title → one deleteChat t2");
        check(selects().length === 0, "title auxclick no select");

        posts.length = 0;
        const close = tab2.querySelector(".chat-tab-close");
        check(close, "per-tab close");
        aux(close);
        check(deletes().length === 1 && deletes()[0].chatId === "t2",
          "auxclick × bubbles to one deleteChat");
        check(selects().length === 0, "× auxclick no select");

        posts.length = 0;
        const add = document.querySelector("button.chat-tab.add");
        check(add, "+ New chat");
        aux(add);
        check(deletes().length === 0, "+ auxclick → no deleteChat");
        check(posts.filter((p) => p.type === "createChat").length === 0,
          "+ auxclick → no createChat");

        posts.length = 0;
        flushSync(() => tab2.dispatchEvent(new MouseEvent("click", {
          button: 0, bubbles: true, cancelable: true,
        })));
        check(selects().length === 1 && selects()[0].chatId === "t2",
          "left-click still selectChat");
        check(deletes().length === 0, "left-click no deleteChat");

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
