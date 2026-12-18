import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "./App";
import { ChatView } from "./components/ChatView";
import { ChatTabContextMenu } from "./components/ChatTabContextMenu";
import * as api from "./vscodeApi";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows only open-project guidance before Project Chat binds", () => {
  vi.stubGlobal("document", { getElementById: () => ({ dataset: { view: "chat", scope: "" } }) });
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain('role="status"');
  expect(html).toContain("Open a Canopy project to use Project Chat.");
  expect(html).not.toMatch(/Restoring|button|textarea|tablist/);
});

it("labels the project tablist with persistent New chat + and without Close others chrome", () => {
  const html = renderToStaticMarkup(
    <ChatView scope={{ kind: "context", contextId: "a", label: "Alpha" }} messages={[]} />,
  );
  expect(html).toContain('aria-label="Project · Alpha chats"');
  expect(html).toMatch(
    /role="tablist"[\s\S]*?<\/div><button type="button" class="chat-tab add" title="New chat" aria-label="New chat"/,
  );
  expect(html.match(/aria-label="New chat"/g)).toHaveLength(1);
  expect(html).not.toContain("Close others");
  expect(html).not.toMatch(/chat-tab-close-others/);
  expect(html).not.toMatch(/aria-haspopup|role="menu"/);
});

it("renders a per-tab close control for each thread and a New chat +", () => {
  const threads = [
    { id: "t1", title: "One", busy: false, createdAt: 1, updatedAt: 1 },
    { id: "t2", title: "Two", busy: false, createdAt: 2, updatedAt: 2 },
  ];
  const html = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[]}
      threads={threads}
      activeChatId="t1"
    />,
  );
  expect(html.match(/class="chat-tab-close"/g)).toHaveLength(2);
  expect(html).toContain('aria-label="Delete chat One"');
  expect(html).toContain('aria-label="Delete chat Two"');
  expect(html.match(/aria-label="New chat"/g)).toHaveLength(1);
  expect(html).toMatch(/class="chat-tab add"/);
  expect(html).not.toContain("Close others");
  expect(html).not.toMatch(/chat-tab-close-others/);
});

it("renders tab context menu items with Close others aria-disabled when alone", () => {
  const enabled = renderToStaticMarkup(
    <ChatTabContextMenu
      x={10}
      y={20}
      closeOthersDisabled={false}
      onAction={() => {}}
      onDismiss={() => {}}
    />,
  );
  expect(enabled).toContain('role="menu"');
  expect(enabled).toContain('aria-label="Chat tab actions"');
  expect(enabled).toContain(">Close</button>");
  expect(enabled).toContain(">Close others</button>");
  expect(enabled).toContain(">New chat</button>");
  expect(enabled).not.toContain('aria-disabled="true"');

  const disabled = renderToStaticMarkup(
    <ChatTabContextMenu
      x={10}
      y={20}
      closeOthersDisabled
      onAction={() => {}}
      onDismiss={() => {}}
    />,
  );
  expect(disabled).toMatch(/Close others/);
  expect(disabled).toContain('aria-disabled="true"');
});

it("themes chat tab context menu with vscode menu tokens", () => {
  const css = readFileSync(new URL("./styles/vscode.css", import.meta.url), "utf8");
  expect(css).toContain(".chat-tab-menu");
  expect(css).toContain("--vscode-menu-background");
  expect(css).toContain("--vscode-menu-foreground");
  expect(css).toContain("--vscode-menu-border");
  expect(css).toContain("--vscode-menu-selectionBackground");
  expect(css).not.toContain(".chat-tab-close-others");
  expect(css).toMatch(/\.chat-tab\.add\s*\{/);
});

it("does not render draft .chat-error chrome; notifyUser posts host toast payloads", () => {
  const html = renderToStaticMarkup(
    <ChatView scope={{ kind: "general" }} messages={[]} />,
  );
  expect(html).not.toContain("chat-error");
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
  api.notifyUser("error", "Clipboard had no usable image or file.");
  expect(debug).toHaveBeenCalledWith(
    "[canopy stub] postMessage",
    {
      type: "notifyUser",
      level: "error",
      message: "Clipboard had no usable image or file.",
    },
  );
});

it("does not render sticky #ai-provider-notice header strip (FIX-32)", () => {
  const withNotice = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[]}
      aiStatus={{
        enabled: true,
        configuredProvider: "auto",
        notice: "cursor failed: Command timed out after 360000ms",
        providers: [],
        models: [],
        modelsLoading: false,
        modelRevision: 0,
        selectedModel: "",
      }}
    />,
  );
  expect(withNotice).not.toContain("ai-provider-notice");
  expect(withNotice).not.toContain('aria-describedby="ai-provider-notice"');
  expect(withNotice).not.toContain("cursor failed: Command timed out");
  expect(withNotice).toContain('aria-label="AI provider"');

  const plain = renderToStaticMarkup(
    <ChatView scope={{ kind: "general" }} messages={[]} />,
  );
  expect(plain).not.toContain("ai-provider-notice");
});

it("keeps storage Retry banner chrome in App source path", () => {
  vi.stubGlobal("document", {
    getElementById: () => ({
      dataset: {
        view: "chat",
        scope: JSON.stringify({ kind: "general" }),
      },
    }),
  });
  // storageError starts unset; banner markup lives in App and stays for Retry.
  const html = renderToStaticMarkup(<App />);
  expect(html).not.toContain('type":"notifyUser"');
  expect(html).toMatch(/Restoring chats|aria-busy/);
});
