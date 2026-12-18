import { describe, expect, it } from "vitest";
import {
  chatParentKey,
  chatScopeKey,
  effectiveGraphStatus,
  enqueueRefuseReason,
  isBusyGraphStatus,
  isDoneSpec,
  isFailedSpec,
  isExtToWebviewMessage,
  isProjectEnqueueDestination,
  isStatusRefusal,
  isTerminalSpec,
  isWebviewToExtMessage,
  PROJECT_HIDDEN_QUEUE_REASON,
  withChatId,
} from "../../shared/protocol";

describe("protocol", () => {
  it("builds chat scope keys", () => {
    expect(chatScopeKey({ kind: "general" })).toBe("general");
    expect(
      chatScopeKey({ kind: "context", contextId: "a1", label: "A" }),
    ).toBe("context:a1");
    expect(chatScopeKey({ kind: "item", itemId: "i1", label: "I" })).toBe(
      "item:i1",
    );
    expect(chatScopeKey({ kind: "general", chatId: "c1" })).toBe("general:c1");
    expect(chatParentKey({ kind: "general", chatId: "c1" })).toBe("general");
    expect(withChatId({ kind: "general" }, "c1").chatId).toBe("c1");
  });

  it("narrows message shapes", () => {
    expect(isExtToWebviewMessage({ type: "error", message: "x" })).toBe(true);
    expect(isWebviewToExtMessage({ type: "ready" })).toBe(true);
    expect(isWebviewToExtMessage({
      type: "notifyUser",
      level: "error",
      message: "paste failed",
    })).toBe(true);
    expect(isExtToWebviewMessage(null)).toBe(false);
    expect(isWebviewToExtMessage({ foo: 1 })).toBe(false);
  });

  it("blocked takes precedence over running", () => {
    expect(effectiveGraphStatus("running", false)).toBe("running");
    expect(effectiveGraphStatus("running", true)).toBe("blocked");
    expect(effectiveGraphStatus("running", false)).toBe("running");
    expect(effectiveGraphStatus("paused", true)).toBe("blocked");
    expect(effectiveGraphStatus("completed", false)).toBe("completed");
    expect(isBusyGraphStatus("running", true)).toBe(true);
  });

  it("FIX-18: never projects completed/paused/idle as failed; blocked keeps its label", () => {
    expect(effectiveGraphStatus("completed", false)).toBe("completed");
    expect(effectiveGraphStatus("paused", false)).toBe("paused");
    expect(effectiveGraphStatus("idle", false)).toBe("idle");
    expect(effectiveGraphStatus("completed", false)).not.toBe("failed");
    expect(effectiveGraphStatus("paused", false)).not.toBe("failed");
    expect(effectiveGraphStatus("idle", false)).not.toBe("failed");
    expect(effectiveGraphStatus("running", true)).toBe("blocked");
    expect(effectiveGraphStatus("running", true)).not.toBe("failed");
  });

  it("classifies failed as terminal but not Done", () => {
    expect(isFailedSpec("failed")).toBe(true);
    expect(isDoneSpec("failed")).toBe(false);
    expect(isDoneSpec("completed")).toBe(true);
    expect(isFailedSpec("completed")).toBe(false);
    expect(isTerminalSpec("failed")).toBe(true);
    expect(isTerminalSpec("completed")).toBe(true);
    expect(isTerminalSpec("skipped")).toBe(true);
    expect(isTerminalSpec("pending")).toBe(false);
  });

  it("detects status-based add_spec refusals narrowly", () => {
    expect(isStatusRefusal("cannot add: status is failed")).toBe(true);
    expect(isStatusRefusal("spec must be pending")).toBe(true);
    expect(isStatusRefusal("refused: completed specs")).toBe(true);
    expect(isStatusRefusal("refused")).toBe(false);
    expect(isStatusRefusal("timeout")).toBe(false);
    expect(isStatusRefusal("connection failed")).toBe(false);
    expect(isStatusRefusal("HTTP status 503")).toBe(false);
    expect(isStatusRefusal("daemon down")).toBe(false);
  });

  it("FIX-24: enqueue destination matches visible overview.queues only", () => {
    const snapshot = {
      queues: [{ id: "visible", name: "Visible" }],
      hiddenQueues: [{ id: "hidden", name: "Hidden" }],
    };
    expect(isProjectEnqueueDestination(snapshot, "visible")).toBe(true);
    expect(isProjectEnqueueDestination(snapshot, "hidden")).toBe(false);
    expect(enqueueRefuseReason(snapshot, "visible")).toBeUndefined();
    expect(enqueueRefuseReason(snapshot, "hidden")).toBe(PROJECT_HIDDEN_QUEUE_REASON);
    expect(enqueueRefuseReason(snapshot, "unknown")).toMatch(/Refresh/i);
  });
});
