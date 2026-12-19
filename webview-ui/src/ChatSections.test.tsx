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

it("renders Project Chat and General Chat Model as a catalog select without datalist", () => {
  const aiStatus = {
    enabled: true,
    configuredProvider: "cursor" as const,
    providers: [{ id: "cursor" as const, label: "Cursor", available: true }],
    models: [
      { id: "", label: "Default" },
      { id: "composer-2.5", label: "Composer 2.5" },
    ],
    modelsLoading: false,
    modelRevision: 1,
    selectedModel: "",
    modelTarget: "cursor",
  };
  for (const scope of [
    { kind: "general" as const },
    { kind: "context" as const, contextId: "a", label: "Alpha" },
  ]) {
    const html = renderToStaticMarkup(
      <ChatView scope={scope} messages={[]} aiStatus={aiStatus} />,
    );
    expect(html).toContain("<select");
    expect(html).toContain('aria-label="AI model"');
    expect(html).toContain('value="composer-2.5"');
    expect(html).toContain("Composer 2.5");
    expect(html).not.toContain("datalist");
    expect(html).not.toContain("canopy-model-options");
    expect(html).not.toContain("Default / type model");
    expect(html).not.toContain('class="model-input"');
  }
});

it("keeps a saved custom model listed and disables Model for non-cursor/codex providers", () => {
  const custom = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[]}
      aiStatus={{
        enabled: true,
        configuredProvider: "cursor",
        providers: [{ id: "cursor", label: "Cursor", available: true }],
        models: [
          { id: "", label: "Default" },
          { id: "my-custom-id", label: "my-custom-id (custom)" },
        ],
        modelsLoading: false,
        modelRevision: 2,
        selectedModel: "my-custom-id",
        modelTarget: "cursor",
      }}
    />,
  );
  expect(custom).toContain('value="my-custom-id"');
  expect(custom).toContain("my-custom-id (custom)");

  const cli = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[]}
      aiStatus={{
        enabled: true,
        configuredProvider: "claude",
        providers: [{ id: "claude", label: "Claude", available: true }],
        models: [],
        modelsLoading: false,
        modelRevision: 0,
        selectedModel: "",
      }}
    />,
  );
  expect(cli).toContain('aria-label="AI model"');
  expect(cli).toContain("CLI default");
  expect(cli).toMatch(/aria-label="AI model"[^>]*disabled|disabled[^>]*aria-label="AI model"/);
});

it("shows Loading only without a current selection and keeps the Model list footnote", () => {
  const loading = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[]}
      aiStatus={{
        enabled: true,
        configuredProvider: "cursor",
        providers: [{ id: "cursor", label: "Cursor", available: true }],
        models: [],
        modelsLoading: true,
        modelRevision: 1,
        selectedModel: "",
        modelTarget: "cursor",
      }}
    />,
  );
  expect(loading).toContain("Loading…");
  expect(loading).not.toContain(">Default<");

  const selectedWhileLoading = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[]}
      aiStatus={{
        enabled: true,
        configuredProvider: "cursor",
        providers: [{ id: "cursor", label: "Cursor", available: true }],
        models: [{ id: "composer-2.5", label: "Composer 2.5" }],
        modelsLoading: true,
        modelRevision: 1,
        selectedModel: "composer-2.5",
        modelTarget: "cursor",
      }}
    />,
  );
  expect(selectedWhileLoading).toContain('value="composer-2.5"');
  expect(selectedWhileLoading).not.toContain("Loading…");

  const error = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[]}
      aiStatus={{
        enabled: true,
        configuredProvider: "cursor",
        providers: [{ id: "cursor", label: "Cursor", available: true }],
        models: [{ id: "", label: "Default" }],
        modelsLoading: false,
        modelsError: "cursor-agent models failed",
        modelRevision: 1,
        selectedModel: "",
        modelTarget: "cursor",
      }}
    />,
  );
  expect(error).toContain("Model list: cursor-agent models failed");
  expect(error).toContain('id="canopy-model-list-error"');
  expect(error).toContain('aria-describedby="canopy-model-list-error"');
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
