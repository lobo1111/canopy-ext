import { expect, it, vi } from "vitest";
import { WebviewPanelManager } from "../../src/views/webview/webviewPanelManager";

const dialog = vi.hoisted(() => ({ showWarningMessage: vi.fn(), showErrorMessage: vi.fn() }));
vi.mock("vscode", () => ({ EventEmitter: class {}, window: dialog }));

it("prefetches once on ready and each refresh, discarding a delayed older result", async () => {
  const post = vi.fn();
  const projectHash = "a1b2c3d4";
  const first = { projectHash, entries: [{ title: "Project conventions" }] };
  const latest = { projectHash, entries: [{ title: "New" }] };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const getKnowledge = vi.fn()
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(async () => { await pending; return first; })
    .mockResolvedValueOnce(latest);
  const host = new WebviewPanelManager(
    {} as never,
    { getItem: () => ({ id: projectHash }), getItems: () => [] } as never,
    { getOverview: async () => ({ projectHash }), ensureGraphQueues: async () => undefined } as never,
    { getKnowledge } as never,
    {} as never,
  );
  host["panels"].set(projectHash, { itemId: projectHash, messenger: { post } } as never);
  const refresh = () => host["handleMessage"](projectHash, { type: "refreshOverview", projectHash });
  await host["handleMessage"](projectHash, { type: "ready" });
  expect(getKnowledge).toHaveBeenCalledTimes(1);
  expect(getKnowledge).toHaveBeenCalledWith(projectHash);
  const delayed = refresh();
  await vi.waitFor(() => expect(getKnowledge).toHaveBeenCalledTimes(2));
  await refresh();
  release();
  await delayed;
  expect(getKnowledge).toHaveBeenCalledTimes(3);
  const messages = post.mock.calls.map(([message]) => message);
  expect(messages[2].type).toBe("projectOverview");
  expect(messages.findIndex(m => m.type === "projectOverview"))
    .toBeLessThan(messages.findIndex(m => m.type === "projectKnowledge"));
  expect(messages.filter(m => m.type === "projectKnowledge").map(m => m.knowledge))
    .toEqual([first, latest]);
});

it("ensures graph queues before the overview snapshot when connected", async () => {
  const post = vi.fn();
  const projectHash = "a1b2c3d4";
  const order: string[] = [];
  const ensureGraphQueues = vi.fn(async () => { order.push("ensure"); });
  const getOverview = vi.fn(async () => { order.push("overview"); return { projectHash }; });
  const host = new WebviewPanelManager(
    {} as never,
    { getItem: () => ({ id: projectHash }), getItems: () => [], getConnection: () => "connected" } as never,
    { getOverview, ensureGraphQueues } as never,
    { getKnowledge: async () => ({ projectHash, entries: [] }) } as never,
    { warn: vi.fn() } as never,
  );
  host["panels"].set(projectHash, { itemId: projectHash, messenger: { post } } as never);
  await host["handleMessage"](projectHash, { type: "ready" });
  expect(order).toEqual(["ensure", "overview"]);
});

it("skips queue ensure while disconnected and still snapshots", async () => {
  const post = vi.fn();
  const projectHash = "a1b2c3d4";
  const ensureGraphQueues = vi.fn(async () => undefined);
  const getOverview = vi.fn(async () => ({ projectHash, status: "offline", queues: [] }));
  const host = new WebviewPanelManager(
    {} as never,
    { getItem: () => ({ id: projectHash }), getItems: () => [], getConnection: () => "disconnected" } as never,
    { getOverview, ensureGraphQueues } as never,
    { getKnowledge: async () => ({ projectHash, entries: [] }) } as never,
    { warn: vi.fn() } as never,
  );
  host["panels"].set(projectHash, { itemId: projectHash, messenger: { post } } as never);
  await host["handleMessage"](projectHash, { type: "ready" });
  expect(ensureGraphQueues).not.toHaveBeenCalled();
  expect(getOverview).toHaveBeenCalledOnce();
  dialog.showErrorMessage.mockClear();
});

it("does not toast a hidden exclusive queue on automatic reconcile", async () => {
  dialog.showErrorMessage.mockClear();
  const post = vi.fn();
  const projectHash = "a1b2c3d4";
  const ensureGraphQueues = vi.fn(async () => { throw new Error("Queue hidden from this project"); });
  const getOverview = vi.fn(async () => ({
    projectHash, status: "idle", queues: [], hiddenQueues: [{ id: "hidden", name: "Build" }],
    graphs: [{ id: "g", name: "Build" }], specs: [], members: [],
  }));
  const host = new WebviewPanelManager(
    {} as never,
    { getItem: () => ({ id: projectHash }), getItems: () => [], getConnection: () => "connected" } as never,
    { getOverview, ensureGraphQueues } as never,
    { getKnowledge: async () => ({ projectHash, entries: [] }) } as never,
    { warn: vi.fn() } as never,
  );
  host["panels"].set(projectHash, { itemId: projectHash, messenger: { post } } as never);
  await host["handleMessage"](projectHash, { type: "ready" });
  expect(dialog.showErrorMessage).not.toHaveBeenCalledWith("Queue hidden from this project");
  expect(dialog.showErrorMessage).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "projectOverview" }));
});

it("toasts a duplicate-name ensure failure and still snapshots", async () => {
  dialog.showErrorMessage.mockClear();
  const post = vi.fn();
  const projectHash = "a1b2c3d4";
  const error = 'Multiple queues named "Build". Rename or remove duplicates before adding.';
  const ensureGraphQueues = vi.fn(async () => { throw new Error(error); });
  const getOverview = vi.fn(async () => ({
    projectHash, status: "idle", queues: [], graphs: [{ id: "g", name: "Build" }], specs: [], members: [],
  }));
  const host = new WebviewPanelManager(
    {} as never,
    { getItem: () => ({ id: projectHash }), getItems: () => [], getConnection: () => "connected" } as never,
    { getOverview, ensureGraphQueues } as never,
    { getKnowledge: async () => ({ projectHash, entries: [] }) } as never,
    { warn: vi.fn() } as never,
  );
  host["panels"].set(projectHash, { itemId: projectHash, messenger: { post } } as never);
  await host["handleMessage"](projectHash, { type: "ready" });
  expect(dialog.showErrorMessage).toHaveBeenCalledWith(error);
  expect(getOverview).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "projectOverview" }));
});

const projectHash = "a1b2c3d4";
const entry = { id: "abcd1234", title: "Project conventions" };
const request = {
  type: "removeKnowledgeEntry" as const, projectHash, entryId: entry.id, requestId: "1",
};

async function panel() {
  vi.clearAllMocks();
  const post = vi.fn();
  const getKnowledge = vi.fn().mockResolvedValue({ projectHash, entries: [entry] });
  const removeKnowledgeEntry = vi.fn().mockResolvedValue(true);
  const host = new WebviewPanelManager(
    {} as never, {} as never, {} as never,
    { getKnowledge, removeKnowledgeEntry } as never, {} as never,
  );
  const active = { itemId: projectHash, messenger: { post } } as never;
  host["panels"].set(projectHash, active);
  const refresh = () => host["pushKnowledge"](active);
  await refresh();
  const send = (message = request) => host["handleMessage"](projectHash, message);
  return { send, post, getKnowledge, removeKnowledgeEntry, host, refresh };
}

it("prompts once with the saved title and cancels without mutation", async () => {
  const { send, post, removeKnowledgeEntry, getKnowledge } = await panel();
  dialog.showWarningMessage.mockResolvedValueOnce(undefined);
  await send();
  expect(dialog.showWarningMessage).toHaveBeenCalledTimes(1);
  expect(dialog.showWarningMessage).toHaveBeenCalledWith(
    expect.stringContaining(entry.title), expect.objectContaining({ modal: true }), "Remove",
  );
  expect(removeKnowledgeEntry).not.toHaveBeenCalled();
  expect(getKnowledge).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenLastCalledWith({ ...request, type: "knowledgeRemovalResult", status: "cancelled" });
});

it("guards duplicate activation and refreshes the same project after removal", async () => {
  const { send, post, removeKnowledgeEntry, getKnowledge } = await panel();
  dialog.showWarningMessage.mockResolvedValueOnce("Remove");
  getKnowledge.mockResolvedValueOnce({ projectHash, entries: [] });
  await Promise.all([send(), send()]);
  expect(dialog.showWarningMessage).toHaveBeenCalledTimes(1);
  expect(removeKnowledgeEntry).toHaveBeenCalledTimes(1);
  expect(removeKnowledgeEntry).toHaveBeenCalledWith(projectHash, entry, expect.any(Function));
  expect(getKnowledge.mock.calls).toEqual([[projectHash], [projectHash]]);
  expect(post).toHaveBeenCalledWith({ type: "projectKnowledge", knowledge: { projectHash, entries: [] } });
  expect(post).toHaveBeenLastCalledWith({ ...request, type: "knowledgeRemovalResult", status: "removed" });
  await send();
  expect(dialog.showWarningMessage).toHaveBeenCalledTimes(1);
});

it("rejects foreign projects, absent IDs, roots and failed snapshots before confirmation", async () => {
  const { send, refresh, getKnowledge, removeKnowledgeEntry } = await panel();
  await send({ ...request, projectHash: "h1" });
  await send({ ...request, entryId: "1" });
  const root = { ...entry, id: `project:${projectHash}` };
  getKnowledge.mockResolvedValueOnce({ projectHash, entries: [root] });
  await refresh();
  await send({ ...request, entryId: root.id });
  getKnowledge.mockResolvedValueOnce({ projectHash, entries: [entry], error: "Offline" });
  await refresh();
  await send();
  expect(dialog.showWarningMessage).not.toHaveBeenCalled();
  expect(removeKnowledgeEntry).not.toHaveBeenCalled();
});

it("aborts if the panel is replaced during confirmation", async () => {
  const { host, send, removeKnowledgeEntry } = await panel();
  dialog.showWarningMessage.mockImplementationOnce(() => {
    host["panels"].set(projectHash, {} as never);
    return "Remove";
  });
  await send();
  expect(removeKnowledgeEntry).not.toHaveBeenCalled();
});

it("reports delete failure without refreshing and allows retry", async () => {
  const { send, post, getKnowledge, removeKnowledgeEntry } = await panel();
  dialog.showWarningMessage.mockResolvedValueOnce("Remove").mockResolvedValueOnce(undefined);
  removeKnowledgeEntry.mockRejectedValueOnce(new Error("offline"));
  await send();
  expect(dialog.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("offline"));
  expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ status: "failed" }));
  expect(getKnowledge).toHaveBeenCalledTimes(1);
  await send();
  expect(dialog.showWarningMessage).toHaveBeenCalledTimes(2);
});

it("reports a failed post-delete read separately and retries only the read", async () => {
  const { send, post, getKnowledge, refresh, removeKnowledgeEntry } = await panel();
  dialog.showWarningMessage.mockResolvedValueOnce("Remove");
  getKnowledge.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ projectHash, entries: [] });
  await send();
  expect(post).toHaveBeenCalledWith({
    type: "projectKnowledge", knowledge: expect.objectContaining({ projectHash, error: expect.any(String) }),
  });
  expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ status: "removed" }));
  await refresh();
  expect(removeKnowledgeEntry).toHaveBeenCalledTimes(1);
  expect(dialog.showErrorMessage).not.toHaveBeenCalled();
});
