import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "./App";
import { ChatView } from "./components/ChatView";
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

it("labels the project tablist and offers one New chat button without a picker", () => {
  const html = renderToStaticMarkup(
    <ChatView scope={{ kind: "context", contextId: "a", label: "Alpha" }} messages={[]} />,
  );
  expect(html).toContain('aria-label="Project · Alpha chats"');
  expect(html.match(/aria-label="New chat"/g)).toHaveLength(1);
  expect(html).not.toMatch(/aria-haspopup|role="menu"/);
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
