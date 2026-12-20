import { expect, it, vi } from "vitest";
import { WebviewPanelManager } from "../../src/views/webview/webviewPanelManager";

const showErrorMessage = vi.hoisted(() => vi.fn());
vi.mock("vscode", () => ({
  EventEmitter: class {},
  window: { showErrorMessage, showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
}));

function setup() {
  const settleGraphApproval = vi.fn().mockResolvedValue(undefined);
  const getOverview = vi.fn().mockResolvedValue({
    projectHash: "hash",
    status: "active",
    queues: [],
    hiddenQueues: [],
    graphs: [],
    specs: [],
    members: [],
    counts: { active: 0, queued: 0, done: 0, failed: 0, skipped: 0, total: 0 },
    signals: [],
    activity: [],
    updatedAt: 1,
    name: "canopy-ext",
    path: "/tmp",
    daemonLabel: "ok",
  });
  const host = new WebviewPanelManager(
    {} as never,
    {} as never,
    { getOverview, ensureGraphQueues: vi.fn(async () => undefined) } as never,
    { settleGraphApproval } as never,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
  );
  const post = vi.fn();
  host["panels"].set("hash", {
    panel: { visible: true },
    messenger: { post },
    itemId: "hash",
    unsubscribers: [],
  } as never);
  return { host, post, settleGraphApproval, getOverview };
}

it("FIX-38: host settles approve and reports success", async () => {
  const { host, post, settleGraphApproval } = setup();
  await host["handleMessage"]("hash", {
    type: "graphApproval",
    projectHash: "hash",
    graphId: "g1",
    decision: "approve",
    comment: "LGTM",
    requestId: "r1",
  });
  expect(settleGraphApproval).toHaveBeenCalledWith("hash", {
    graphId: "g1",
    decision: "approve",
    comment: "LGTM",
  });
  expect(post).toHaveBeenCalledWith({
    type: "graphApprovalResult",
    projectHash: "hash",
    graphId: "g1",
    requestId: "r1",
  });
});

it("FIX-38: host ignores a mismatched project and notifies daemon refusal", async () => {
  const { host, post, settleGraphApproval } = setup();
  await host["handleMessage"]("hash", {
    type: "graphApproval",
    projectHash: "other",
    graphId: "g1",
    decision: "reject",
    requestId: "r2",
  });
  expect(settleGraphApproval).not.toHaveBeenCalled();

  settleGraphApproval.mockRejectedValueOnce(new Error("pending approval node required"));
  showErrorMessage.mockClear();
  await host["handleMessage"]("hash", {
    type: "graphApproval",
    projectHash: "hash",
    graphId: "g1",
    decision: "reject",
    requestId: "r3",
  });
  expect(showErrorMessage).toHaveBeenCalledWith("pending approval node required");
  expect(post).toHaveBeenCalledWith({
    type: "graphApprovalResult",
    projectHash: "hash",
    graphId: "g1",
    requestId: "r3",
    error: "pending approval node required",
  });
});
