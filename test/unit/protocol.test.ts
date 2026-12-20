import { describe, expect, it } from "vitest";
import {
  chatParentKey,
  chatScopeKey,
  effectiveGraphStatus,
  enqueueRefuseReason,
  isAwaitingApprovalGraphStatus,
  isBusyGraphStatus,
  isDashboardHiddenSpec,
  isDoneSpec,
  isFailedSpec,
  isExtToWebviewMessage,
  isProjectEnqueueDestination,
  isStatusRefusal,
  isTerminalSpec,
  isWebviewToExtMessage,
  PROJECT_HIDDEN_QUEUE_REASON,
  orderedGraphs,
  processorBusy,
  queueBoundProcessor,
  queueStopDisabled,
  queueTabProcessorStatus,
  withChatId,
  type ProjectOverviewSnapshot,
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

  it("FIX-38: awaiting_approval is busy and not queue-stoppable", () => {
    expect(isBusyGraphStatus("awaiting_approval", false)).toBe(true);
    expect(isBusyGraphStatus("AWAITING_APPROVAL", false)).toBe(true);
    expect(isBusyGraphStatus("idle", false)).toBe(false);
    expect(isAwaitingApprovalGraphStatus("awaiting_approval")).toBe(true);
    expect(isAwaitingApprovalGraphStatus("running")).toBe(false);
    expect(queueStopDisabled({ status: "awaiting_approval", blocked: false })).toBe(true);
    expect(queueStopDisabled({ status: "idle", blocked: false })).toBe(true);
    expect(queueStopDisabled({ status: "running", blocked: false })).toBe(false);
    expect(processorBusy({ status: "awaiting_approval", blocked: false })).toBe(true);
    expect(queueTabProcessorStatus({ status: "awaiting_approval", blocked: false })).toBe("awaiting_approval");
    expect(queueTabProcessorStatus({ status: "awaiting_approval", blocked: true })).toBe("blocked");
  });

  it("FIX-38: orderedGraphs prefers a parked processor over an idle sibling", () => {
    const ordered = orderedGraphs([
      { id: "idle", name: "Alpha", status: "idle", blocked: false, queueId: "q" },
      { id: "parked", name: "Zeta", status: "awaiting_approval", blocked: false, queueId: "q" },
    ]);
    expect(ordered.map(g => g.id)).toEqual(["parked", "idle"]);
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

  it("FIX-50: Dashboard Backlog hides completed and skipped, not failed", () => {
    expect(isDashboardHiddenSpec("completed")).toBe(true);
    expect(isDashboardHiddenSpec("skipped")).toBe(true);
    expect(isDashboardHiddenSpec("failed")).toBe(false);
    expect(isDashboardHiddenSpec("pending")).toBe(false);
    expect(isDashboardHiddenSpec("queued")).toBe(false);
    expect(isDashboardHiddenSpec("running")).toBe(false);
    expect(isDoneSpec("skipped")).toBe(false);
    expect(isTerminalSpec("skipped")).toBe(true);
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

  it("FEAT-61: queueTabProcessorStatus priority blocked > paused > running > none", () => {
    expect(queueTabProcessorStatus({ status: "running", blocked: true })).toBe("blocked");
    expect(queueTabProcessorStatus({ status: "paused", blocked: true })).toBe("blocked");
    expect(queueTabProcessorStatus({ status: "paused", blocked: false })).toBe("paused");
    expect(queueTabProcessorStatus({ status: "pausing", blocked: false })).toBe("paused");
    expect(queueTabProcessorStatus({ status: "pause_pending", blocked: false })).toBe("paused");
    expect(queueTabProcessorStatus({ status: "running", blocked: false })).toBe("running");
    expect(queueTabProcessorStatus({ status: "idle", blocked: false })).toBeUndefined();
    expect(queueTabProcessorStatus({ status: "completed", blocked: false })).toBeUndefined();
    expect(queueTabProcessorStatus({ status: "failed", blocked: false })).toBeUndefined();
  });

  it("FEAT-61: queueBoundProcessor uses orderedGraphs[0] without preferredId", () => {
    const snapshot = {
      graphsUnavailable: false,
      graphs: [
        { id: "idle", name: "Zeta", status: "idle", blocked: false, queueId: "q" },
        { id: "busy", name: "Alpha", status: "running", blocked: false, queueId: "q" },
        { id: "other", name: "Other", status: "running", blocked: false, queueId: "x" },
      ],
      queues: [{ id: "q", name: "Q" }],
      selectedQueueId: "q",
    } as ProjectOverviewSnapshot;
    expect(queueBoundProcessor(snapshot, "q")?.id).toBe("busy");
    expect(queueBoundProcessor(snapshot, "x")?.id).toBe("other");
    expect(queueBoundProcessor(snapshot, "missing")).toBeUndefined();
    expect(queueBoundProcessor({ ...snapshot, graphsUnavailable: true }, "q")).toBeUndefined();
  });
});
