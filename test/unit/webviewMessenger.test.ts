import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { WebviewMessenger } from "../../src/views/webview/webviewMessenger";

const showErrorMessage = vi.fn();

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: (...args: unknown[]) => showErrorMessage(...args),
  },
}));

describe("WebviewMessenger", () => {
  beforeEach(() => {
    showErrorMessage.mockClear();
  });

  it("toasts and posts Ext→webview error messages", () => {
    const postMessage = vi.fn();
    const messenger = new WebviewMessenger(
      {
        postMessage,
        onDidReceiveMessage: () => ({ dispose: vi.fn() }),
      } as unknown as vscode.Webview,
      vi.fn(),
    );
    messenger.post({ type: "error", message: "Spec not found: s1" });
    expect(showErrorMessage).toHaveBeenCalledTimes(1);
    expect(showErrorMessage).toHaveBeenCalledWith("Spec not found: s1");
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: "error",
      message: "Spec not found: s1",
    });
  });

  it("does not toast non-error posts", () => {
    const postMessage = vi.fn();
    const messenger = new WebviewMessenger(
      {
        postMessage,
        onDidReceiveMessage: () => ({ dispose: vi.fn() }),
      } as unknown as vscode.Webview,
      vi.fn(),
    );
    messenger.post({ type: "init", view: "panel" });
    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledOnce();
  });
});
