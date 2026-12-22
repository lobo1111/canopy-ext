import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

const chromium = spawnSync("chromium", ["--version"]).status === 0;

it.skipIf(!chromium)(
  "ChatView keeps sticky bottom follow only while the user stays in the 32px band",
  () => {
    const dir = mkdtempSync(resolve("chat-follow-"));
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

        window.acquireVsCodeApi = () => ({ postMessage: () => {} });

        const scope = { kind: "general" };
        const threads = [
          { id: "t1", title: "One", busy: false, createdAt: 1, updatedAt: 1 },
        ];

        function tall(id, role, n) {
          const paragraphs = Array.from({ length: n }, (_, i) =>
            "Paragraph " + id + "-" + i + " keeps this bubble tall enough to overflow."
          ).join("\\n\\n");
          return { id, role, content: paragraphs, timestamp: n };
        }

        function gap(el) {
          return el.scrollHeight - el.scrollTop - el.clientHeight;
        }

        function userScroll(el, top) {
          el.dispatchEvent(new WheelEvent("wheel", {
            deltaY: top === 0 ? -120 : 120,
            bubbles: true,
            cancelable: true,
          }));
          el.scrollTop = top;
          el.dispatchEvent(new Event("scroll", { bubbles: true }));
        }

        const root = createRoot(document.querySelector("main"));
        function check(ok, label) {
          if (!ok) { document.body.dataset.result = label; throw Error(label); }
        }

        let messages = [
          tall("u1", "user", 6),
          tall("a1", "assistant", 8),
          tall("u2", "user", 6),
          tall("a2", "assistant", 8),
        ];
        let busy = false;

        function render() {
          flushSync(() => root.render(
            <ChatView
              scope={scope}
              messages={messages}
              threads={threads}
              activeChatId="t1"
              busy={busy}
            />
          ));
        }

        render();
        const scroller = document.querySelector(".chat-messages");
        check(scroller, "chat-messages present");
        check(!document.body.textContent.includes("Jump to latest"),
          "no Jump to latest control");
        check(scroller.scrollHeight > scroller.clientHeight + 32,
          "transcript overflows");
        check(gap(scroller) < 32, "mount pins to the bottom");

        const firstCount = document.querySelectorAll(".chat-message").length;
        messages = [...messages, tall("a3", "assistant", 10)];
        render();
        check(document.querySelectorAll(".chat-message").length === firstCount + 1,
          "appended assistant bubble");
        const added = [...document.querySelectorAll(".chat-message")].at(-1);
        check(added, "new bubble present");
        check(gap(scroller) < 32, "follow-on append stays at the bottom");
        const view = scroller.getBoundingClientRect();
        const box = added.getBoundingClientRect();
        check(box.bottom <= view.bottom + 1 && box.bottom > view.top,
          "new bubble bottom is inside the transcript viewport");

        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        messages = [...messages, tall("t3", "think", 8)];
        render();
        check(gap(scroller) < 32,
          "growth scroll without a user gesture leaves follow on");

        userScroll(scroller, 0);
        check(gap(scroller) > 32, "user scroll left more than 32px below");
        const pausedTop = scroller.scrollTop;
        messages = [...messages, tall("a4", "assistant", 8)];
        render();
        check(scroller.scrollTop === pausedTop,
          "scrolled-up append leaves scrollTop unchanged");

        userScroll(scroller, scroller.scrollHeight);
        check(gap(scroller) < 32, "user returned into the 32px band");
        messages = [...messages, tall("a5", "assistant", 8)];
        render();
        check(gap(scroller) < 32, "returning to the bottom re-enables follow");

        const beforeBusy = scroller.scrollTop;
        busy = true;
        render();
        check(document.querySelector(".working-indicator"),
          "Working paints on the previous assistant");
        check(scroller.scrollTop >= beforeBusy,
          "busy Working pin moved or held scrollTop");
        check(gap(scroller) < 32, "busy-only Working stays at the bottom");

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
        `<style>
          html, body, main { height: 400px; margin: 0; }
          .chat-view { height: 280px !important; }
        </style>
        <link rel="stylesheet" href="test.css"><main></main>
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
