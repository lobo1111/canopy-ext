import { withQueueLock } from "../../src/services/queueMembershipService";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebviewPanelManager } from "../../src/views/webview/webviewPanelManager";

const notify = vi.hoisted(() => vi.fn(() => new Promise<void>(() => {})));
const info = vi.hoisted(() => vi.fn(() => new Promise<void>(() => {})));
beforeEach(() => {
  notify.mockClear();
  info.mockClear();
});

vi.mock("vscode", () => ({
  EventEmitter: class {},
  window: {
    showErrorMessage: notify,
    showInformationMessage: info,
    showWarningMessage: vi.fn(),
  },
}));

it("T12: host drops duplicate Run/Queue for the same spec while pending", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runOrQueueSpec = vi.fn().mockImplementation(async () => {
    await gate;
    return {
      ok: true,
      message: "ok",
      graphId: "g1",
      queueId: "q1",
    };
  });
  const post = vi.fn();
  const host = new WebviewPanelManager(
    {} as never,
    {} as never,
    {
      ensureGraphQueues: vi.fn(async () => undefined),
      getOverview: vi.fn(async () => ({
        projectHash: "hash", queues: [{ id: "q1" }], specs: [], graphs: [], members: [],
      })),
    } as never,
    { runOrQueueSpec, getSpecDetail: vi.fn() } as never,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
  );
  host["panels"].set("hash", {
    panel: { visible: true },
    messenger: { post },
    itemId: "hash",
    unsubscribers: [],
  } as never);

  const first = host["handleSpecAction"](
    host["panels"].get("hash")!,
    {
      type: "runSpecNow",
      projectHash: "hash",
      specId: "spec-1",
      graphId: "g1",
      queueId: "q1",
    },
  );
  const second = host["handleSpecAction"](
    host["panels"].get("hash")!,
    {
      type: "queueSpec",
      projectHash: "hash",
      specId: "spec-1",
      graphId: "g2",
      queueId: "q2",
    },
  );
  await Promise.resolve();
  expect(runOrQueueSpec).toHaveBeenCalledTimes(1);
  release();
  await Promise.all([first, second]);
  expect(runOrQueueSpec).toHaveBeenCalledTimes(1);
  expect(notify).not.toHaveBeenCalled();
  expect(info).toHaveBeenCalledWith("ok");
  expect(runOrQueueSpec).toHaveBeenCalledWith("hash", {
    action: "run",
    specId: "spec-1",
    graphId: "g1",
    queueId: "q1",
  });
});

it("accepts a second graph after replying while the first overview is still refreshing", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const getOverview = vi.fn().mockReturnValueOnce(gate).mockResolvedValue({ projectHash: "p", members: [] });
  const runOrQueueSpec = vi.fn().mockResolvedValue({ ok: true, message: "Queued" });
  const host = new WebviewPanelManager({} as never, {} as never, { getOverview, ensureGraphQueues: vi.fn(async () => undefined) } as never,
    { runOrQueueSpec } as never, {} as never);
  const post = vi.fn();
  host["panels"].set("p", { itemId: "p", panel: { visible: true }, messenger: { post } } as never);
  const submit = (id: string) => host["handleSpecAction"](host["panels"].get("p")!, {
    type: "queueSpec", projectHash: "p", specId: "s", graphId: id, queueId: "q-" + id,
  });
  const first = submit("a");
  await vi.waitFor(() => expect(getOverview).toHaveBeenCalledOnce());
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "specActionResult", ok: true }));
  await submit("b");
  release();
  await first;
  expect(runOrQueueSpec).toHaveBeenCalledTimes(2);
});

it("reconciles a refused change before reporting it and discards late overview reads", async () => {
  const post = vi.fn();
  const projectHash = "p";
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const changeQueue = vi.fn().mockRejectedValue(new Error("refused"));
  const fresh = { projectHash, members: [{ id: "a" }] };
  const getOverview = vi.fn().mockImplementationOnce(async () => {
    await gate;
    return { projectHash, members: [] };
  }).mockResolvedValue(fresh);
  const host = new WebviewPanelManager({} as never, {} as never,
    { getOverview, changeQueue, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, {} as never);
  host["panels"].set(projectHash, { itemId: projectHash, messenger: { post } } as never);
  const delayed = host["pushOverview"](host["panels"].get(projectHash)!);
  const change = { action: "move", projectHash, queueId: "q", requestId: "id",
    expected: ["a"], beforeSpecId: null, specId: "a" } as const;
  await host["handleMessage"](projectHash, { type: "changeQueue", change: { ...change, expected: ["a"], projectHash: "other" } });
  expect(changeQueue).not.toHaveBeenCalled();
  await host["handleMessage"](projectHash, { type: "changeQueue", change: { ...change, expected: ["a"] } });
  release();
  await delayed;
  expect(notify.mock.calls).toEqual([["refused"]]);
  expect(changeQueue).toHaveBeenCalledTimes(1);
  expect(post.mock.calls.map(([message]) => message)).toEqual([
    { type: "projectOverview", overview: fresh },
    { type: "queueResult", update: { projectHash, queueId: "q", specId: "a",
      requestId: "id", pending: false, error: "refused" } },
  ]);
});

function cleanupPanel(statuses: string[], graph?: { status: string; blocked?: boolean }) {
  const snapshot = {
    projectHash: "p", status: "active", queues: [{ id: "q" }], specs: [],
    members: statuses.map(status => ({ id: status, name: status, status })),
    graphs: graph
      ? [{ id: "g", name: "Feature to VSIX", queueId: "q", status: graph.status, blocked: !!graph.blocked }]
      : ([] as Array<{ id: string; name: string; queueId: string; status: string; blocked: boolean }>),
  };
  const getOverview = vi.fn(async () => ({
    ...snapshot,
    members: [...snapshot.members],
    graphs: snapshot.graphs.map(g => ({ ...g })),
  }));
  const removeFinished = vi.fn(async (_queue: string, id: string) => {
    snapshot.members = snapshot.members.filter(member => member.id !== id);
  });
  const post = vi.fn();
  const changeQueue = vi.fn();
  const host = new WebviewPanelManager({} as never, {} as never,
    { getOverview, removeFinished, changeQueue, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, { warn: vi.fn() } as never);
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  const refresh = () => host["pushOverview"](host["panels"].get("p")!);
  const retry = (specId: string) => host["handleMessage"]("p", {
    type: "retryRemoval", retry: { projectHash: "p", queueId: "q", specId },
  });
  return { host, snapshot, getOverview, removeFinished, changeQueue, post, refresh, retry };
}

it("coalesces reads behind a Specs write and confirms each removal, even after a lost reply", async () => {
  const { refresh, removeFinished, snapshot, post } = cleanupPanel(["failed", "pending", "skipped", "completed"]);
  removeFinished.mockImplementationOnce(async () => {
    snapshot.members = snapshot.members.slice(1);
    throw new Error("reply lost");
  });
  await withQueueLock("q", async () => {
    await refresh();
    await refresh();
    expect(removeFinished).not.toHaveBeenCalled();
  });
  await vi.waitFor(() => expect(snapshot.members.map(m => m.id)).toEqual(["pending"]));
  expect(removeFinished.mock.calls).toEqual([["q", "failed"], ["q", "skipped"], ["q", "completed"]]);
  expect(post.mock.calls.some(([m]) => m.overview.clearingId === "failed")).toBe(true);
  expect(post.mock.calls.some(([m]) => m.overview.removalFailures)).toBe(false);
});

it("reconciles post-write, suppresses refusal across refreshes and retries only a recorded failure", async () => {
  const { host, refresh, retry, removeFinished, post, snapshot } = cleanupPanel(["completed"]);
  removeFinished.mockRejectedValueOnce(new Error("refused"));
  await host["handleMessage"]("p", { type: "changeQueue", change: {
    action: "add", specId: "new", queueId: "q", projectHash: "p", expected: [], requestId: "1", beforeSpecId: null,
  } });
  await vi.waitFor(() => expect(post.mock.calls.at(-1)?.[0].overview?.removalFailures)
    .toEqual([{ id: "completed", error: "refused", attempt: 1 }]));
  expect(notify).toHaveBeenCalledWith("refused");
  notify.mockClear();
  await refresh();
  expect(notify).not.toHaveBeenCalled();
  await retry("unknown");
  expect(removeFinished).toHaveBeenCalledTimes(1);
  await retry("completed");
  await vi.waitFor(() => expect(snapshot.members).toEqual([]));
  expect(removeFinished).toHaveBeenCalledTimes(2);
});

it.each([
  { status: "offline" }, { queueError: "incomplete" }, { members: undefined },
  { queues: [] }, { members: [{ id: "failed", status: "pending" }] },
  { specs: [{ id: "failed", status: "running" }] },
])("rechecks live membership under lock before clearing %o", async override => {
  const { snapshot, getOverview, removeFinished, refresh } = cleanupPanel(["failed"]);
  getOverview.mockResolvedValueOnce(snapshot).mockResolvedValue({ ...snapshot, ...override } as typeof snapshot);
  await refresh();
  await vi.waitFor(() => expect(getOverview).toHaveBeenCalledTimes(2));
  expect(removeFinished).not.toHaveBeenCalled();
});

it("revalidates conflicting statuses once and defers unresolved conflicts", async () => {
  const { getOverview, snapshot, refresh, removeFinished } = cleanupPanel(["failed"]);
  getOverview.mockResolvedValue({ ...snapshot, specs: [{ id: "failed", status: "running" }] as never });
  await refresh();
  await vi.waitFor(() => expect(getOverview).toHaveBeenCalledTimes(2));
  expect(removeFinished).not.toHaveBeenCalled();
  getOverview.mockImplementation(async () => ({ ...snapshot }));
  await refresh();
  await vi.waitFor(() => expect(removeFinished).toHaveBeenCalledTimes(1));
});

it("keeps an unconfirmed success suppressed through a failed read until reopening", async () => {
  const { getOverview, snapshot, refresh, removeFinished, post } = cleanupPanel(["completed"]);
  getOverview.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot)
    .mockRejectedValueOnce(new Error("read unavailable"));
  removeFinished.mockResolvedValueOnce(undefined);
  await refresh();
  await vi.waitFor(() => expect(post).toHaveBeenCalledWith({
    type: "overviewFailed", projectHash: "p", error: "read unavailable",
  }));
  await refresh();
  expect(post.mock.calls.at(-1)?.[0].overview.removalFailures[0].error).toBe("Removal was not confirmed");
  expect(removeFinished).toHaveBeenCalledTimes(1);
  snapshot.members[0].status = "pending";
  await refresh();
  expect(post.mock.calls.at(-1)?.[0].overview.removalFailures).toBeUndefined();
  snapshot.members[0].status = "failed";
  await refresh();
  await vi.waitFor(() => expect(removeFinished).toHaveBeenCalledTimes(2));
});

it("abandons delayed cleanup when the panel closes", async () => {
  const { host, refresh, removeFinished } = cleanupPanel(["skipped"]);
  await withQueueLock("q", async () => {
    await refresh();
    host["panels"].delete("p");
  });
  expect(removeFinished).not.toHaveBeenCalled();
});

it("holds Start through reconciliation, reports one refusal and allows retry", async () => {
  const post = vi.fn();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const changeQueue = vi.fn().mockRejectedValueOnce(new Error("run refused")).mockResolvedValue(undefined);
  const getOverview = vi.fn(async () => {
    await gate;
    return {
      projectHash: "p", queues: [{ id: "control" }], selectedQueueId: "control",
      specs: [], graphs: [], members: [],
    };
  });
  const host = new WebviewPanelManager({} as never, {} as never,
    { getOverview, changeQueue, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, { warn: vi.fn() } as never);
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  const start = (requestId: string) => host["handleMessage"]("p", { type: "changeQueue", change: {
    action: "start", graphId: "g", projectHash: "p", queueId: "control", requestId,
  } });
  const first = start("first");
  await vi.waitFor(() => expect(getOverview).toHaveBeenCalledOnce());
  await start("duplicate");
  expect(changeQueue).toHaveBeenCalledOnce();
  release();
  await first;
  await start("retry");
  expect(notify.mock.calls).toEqual([["Queue update already in progress"], ["run refused"]]);
  expect(changeQueue).toHaveBeenCalledTimes(2);
  expect(post.mock.calls.flatMap(([m]) => m.type === "queueResult" ? [[m.update.requestId, m.update.error]] : []))
    .toEqual([["duplicate", "Queue update already in progress"], ["first", "run refused"], ["retry", undefined]]);
});

it.each(["runSpecNow", "queueSpec"] as const)("settles %s refusals and rejections before dismissal", async type => {
  const post = vi.fn();
  const ids = { graphId: "g", queueId: "q" };
  const runOrQueueSpec = vi.fn().mockResolvedValueOnce({ ...ids, ok: false, message: "busy" })
    .mockRejectedValueOnce(new Error("offline"));
  const host = new WebviewPanelManager({} as never, {} as never, {} as never, { runOrQueueSpec } as never, {} as never);
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  for (const message of ["busy", "offline"]) {
    await host["handleSpecAction"](host["panels"].get("p")!, { type, projectHash: "p", specId: "s", ...ids });
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "specActionResult", ...ids, ok: false, message }));
  }
  expect(notify.mock.calls).toEqual([["busy"], ["offline"]]);
});

it.each([{ action: "add", specId: "s", expected: [] as string[], beforeSpecId: null },
  { action: "stop", graphId: "g" }] as const)("notifies once on refused $action", async change => {
  const { host, refresh, post } = cleanupPanel([]);
  vi.mocked(host["overview"].changeQueue).mockRejectedValueOnce(new Error("denied"));
  await host["handleMessage"]("p", { type: "changeQueue", change: { ...change, projectHash: "p", queueId: "q", requestId: "r" } });
  expect(post).toHaveBeenCalledWith({ type: "queueResult", update: expect.objectContaining({ pending: false, error: "denied" }) });
  await refresh();
  expect(notify.mock.calls).toEqual([["denied"]]);
  expect(info).not.toHaveBeenCalled();
});

async function queueChangeToast(
  action: "add" | "move",
  overview: {
    specs?: Array<{ id: string; name: string; code?: string; status?: string }>;
    members?: Array<{ id: string; name: string; status: string }>;
  },
) {
  const { host, post } = cleanupPanel([]);
  vi.mocked(host["overview"].getOverview).mockResolvedValue({
    projectHash: "p",
    queues: [{ id: "q", name: "Beta" }],
    hiddenQueues: [],
    graphs: [{ id: "g", name: "Beta", queueId: "q" }],
    specs: (overview.specs ?? []).map(s => ({ status: "pending", ...s })),
    members: overview.members ?? [],
  } as never);
  vi.mocked(host["overview"].changeQueue).mockResolvedValueOnce(undefined);
  await host["handleMessage"]("p", {
    type: "changeQueue",
    change: {
      action,
      projectHash: "p",
      queueId: "q",
      requestId: `${action}-ok`,
      specId: "s",
      expected: [],
      beforeSpecId: null,
    },
  });
  expect(post).toHaveBeenCalledWith({
    type: "queueResult",
    update: expect.objectContaining({ pending: false, error: undefined, requestId: `${action}-ok` }),
  });
  expect(notify).not.toHaveBeenCalled();
  return info;
}

it("toasts coded feature at position once on successful add", async () => {
  const toast = await queueChangeToast("add", {
    specs: [{
      id: "s",
      code: "FEAT-67",
      name: "Remove project workspace header title badge and Refresh",
    }],
    members: [
      { id: "other", name: "Other", status: "pending" },
      { id: "s", name: "Remove project workspace header title badge and Refresh", status: "pending" },
    ],
  });
  expect(toast).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith(
    "FEAT-67 Remove project workspace header title badge and Refresh at position 2",
  );
  expect(toast).not.toHaveBeenCalledWith(expect.stringMatching(/^Added /));
});

it("toasts uncoded feature name at position on successful add", async () => {
  const toast = await queueChangeToast("add", {
    specs: [{ id: "s", name: "Plain title" }],
    members: [
      { id: "s", name: "Plain title", status: "pending" },
      { id: "done", name: "Done", status: "completed" },
    ],
  });
  expect(toast).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith("Plain title at position 1");
});

it("toasts Added feature to destination when add position is unresolved", async () => {
  const toast = await queueChangeToast("add", {
    specs: [{ id: "s", code: "FEAT-67", name: "Title" }],
    members: [],
  });
  expect(toast).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith("Added FEAT-67 Title to Beta");
  expect(toast).not.toHaveBeenCalledWith("Added to Beta");
});

it("toasts feature at position once on successful move", async () => {
  const toast = await queueChangeToast("move", {
    specs: [{ id: "s", code: "FIX-29", name: "Queue position outcome" }],
    members: [
      { id: "s", name: "Queue position outcome", status: "pending" },
      { id: "other", name: "Other", status: "pending" },
    ],
  });
  expect(toast).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith("FIX-29 Queue position outcome at position 1");
});

it("does not info-toast move when position is unresolved", async () => {
  const toast = await queueChangeToast("move", {
    specs: [{ id: "s", name: "Moved" }],
    members: [],
  });
  expect(toast).not.toHaveBeenCalled();
});

it.each([
  {
    request: { action: "create", name: "Gamma", projectHash: "p", requestId: "c" } as const,
    overview: {
      projectHash: "p",
      queues: [{ id: "c", name: "Gamma" }],
      hiddenQueues: [],
      graphs: [],
      specs: [],
      members: [],
    },
    toast: "Created Gamma",
  },
  {
    request: { action: "hide", queueId: "c", projectHash: "p", requestId: "h" } as const,
    overview: {
      projectHash: "p",
      queues: [],
      hiddenQueues: [{ id: "c", name: "Gamma" }],
      graphs: [],
      specs: [],
      members: [],
    },
    toast: "Gamma hidden from this project",
  },
] as const)("toasts projectQueue success: $toast", async ({ request, overview, toast }) => {
  const post = vi.fn();
  const manageProjectQueue = vi.fn();
  const getOverview = vi.fn(async () => overview);
  const host = new WebviewPanelManager(
    {} as never,
    {} as never,
    { getOverview, manageProjectQueue, ensureGraphQueues: vi.fn(async () => undefined) } as never,
    {} as never,
    { warn: vi.fn() } as never,
  );
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  await host["handleMessage"]("p", { type: "projectQueue", request });
  expect(manageProjectQueue).toHaveBeenCalledWith(request);
  expect(info).toHaveBeenCalledWith(toast);
  expect(notify).not.toHaveBeenCalled();
});

it("single-flights removal through refresh and toasts each distinct refusal", async () => {
  const { host, getOverview, post } = cleanupPanel(["pending"]);
  const changeQueue = vi.mocked(host["overview"].changeQueue);
  changeQueue.mockRejectedValueOnce(new Error("denied"));
  const remove = (requestId: string) => host["handleMessage"]("p", { type: "changeQueue", change: {
    action: "remove", specId: "pending", expected: ["pending"], projectHash: "p", queueId: "q", requestId,
  } });
  await Promise.all([remove("first"), remove("duplicate")]);
  expect(changeQueue).toHaveBeenCalledOnce();
  expect(getOverview).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledWith({ type: "queueResult", update: expect.objectContaining({
    requestId: "first", error: "denied", pending: false,
  }) });
  expect(post).toHaveBeenCalledWith({ type: "queueResult", update: expect.objectContaining({
    requestId: "duplicate", error: "Queue update already in progress",
  }) });
  expect(notify.mock.calls).toEqual(
    expect.arrayContaining([["denied"], ["Queue update already in progress"]]),
  );
  expect(notify).toHaveBeenCalledTimes(2);
  notify.mockClear();
  changeQueue.mockRejectedValueOnce(new Error("denied"));
  await remove("retry");
  expect(changeQueue).toHaveBeenCalledTimes(2);
  expect(getOverview).toHaveBeenCalledTimes(2);
  expect(notify.mock.calls).toEqual([["denied"]]);
});

it.each(["a", "b"])("refreshes only the current spec after an action on a with %s open", async selected => {
  const post = vi.fn();
  const getOverview = vi.fn().mockResolvedValue({ projectHash: "p" });
  const getSpecDetail = vi.fn(async (_project, id) => ({ id }));
  let finish!: () => void;
  const runOrQueueSpec = () => new Promise(resolve => {
    finish = () => resolve({ ok: true, message: "started", graphId: "g", queueId: "q" });
  });
  let changed!: () => void;
  const projects = {
    onChanged(listener: () => void) { changed = listener; },
    getItems: () => [], getItem: vi.fn(),
  };
  const host = new WebviewPanelManager({} as never, projects as never, { getOverview, ensureGraphQueues: vi.fn(async () => undefined) } as never,
    { getSpecDetail, runOrQueueSpec } as never, { warn: vi.fn() } as never);
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  host["panels"].get("p")!.unsubscribers = [];
  host["bindEvents"](host["panels"].get("p")!);
  const open = (specId: string) => host["handleMessage"]("p", { type: "requestSpecDetail", projectHash: "p", specId });
  await open("a");
  const action = host["handleMessage"]("p", {
    type: "runSpecNow", projectHash: "p", specId: "a", graphId: "g", queueId: "q",
  });
  await open(selected);
  changed();
  expect(getOverview).not.toHaveBeenCalled();
  getSpecDetail.mockClear();
  finish();
  await action;
  expect(getSpecDetail.mock.calls).toEqual(selected === "a" ? [["p", "a"]] : []);
  expect(getOverview).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "specActionResult", specId: "a", ok: true }));
});

describe("FIX-18 queue success handoff", () => {
  it("auto-relaunches Start once on completed with a pending waiter", async () => {
    const { refresh, changeQueue, removeFinished, snapshot } = cleanupPanel(
      ["completed", "pending"], { status: "completed" },
    );
    changeQueue.mockImplementation(async () => {
      snapshot.graphs[0].status = "running";
    });
    await refresh();
    await vi.waitFor(() => expect(changeQueue).toHaveBeenCalledTimes(1));
    expect(changeQueue).toHaveBeenCalledWith(expect.objectContaining({
      action: "start", queueId: "q", graphId: "g", projectHash: "p",
    }));
    expect(removeFinished).not.toHaveBeenCalled();
    await refresh();
    expect(changeQueue).toHaveBeenCalledTimes(1);
  });

  it("does not auto-relaunch on failed with waiters", async () => {
    const { refresh, changeQueue, removeFinished } = cleanupPanel(
      ["failed", "pending"], { status: "failed" },
    );
    await refresh();
    await vi.waitFor(() => expect(removeFinished).toHaveBeenCalledWith("q", "failed"));
    expect(changeQueue).not.toHaveBeenCalled();
  });

  it("does not auto-relaunch when completed queue has no waiters", async () => {
    const { refresh, changeQueue, removeFinished } = cleanupPanel(
      ["completed"], { status: "completed" },
    );
    await refresh();
    await vi.waitFor(() => expect(removeFinished).toHaveBeenCalledWith("q", "completed"));
    expect(changeQueue).not.toHaveBeenCalled();
  });

  it("defers FEAT-10 cleanup while the processor is busy, then removes when idle", async () => {
    const { refresh, removeFinished, snapshot } = cleanupPanel(
      ["completed", "pending"], { status: "running" },
    );
    await refresh();
    await Promise.resolve();
    expect(removeFinished).not.toHaveBeenCalled();
    snapshot.graphs[0].status = "completed";
    snapshot.members = [{ id: "completed", name: "completed", status: "completed" }];
    await refresh();
    await vi.waitFor(() => expect(removeFinished).toHaveBeenCalledWith("q", "completed"));
  });

  it("single-flights auto-relaunch while Start is in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { refresh, changeQueue, snapshot } = cleanupPanel(
      ["completed", "pending"], { status: "completed" },
    );
    changeQueue.mockImplementation(async () => {
      await gate;
      snapshot.graphs[0].status = "running";
    });
    const first = refresh();
    await vi.waitFor(() => expect(changeQueue).toHaveBeenCalledTimes(1));
    await refresh();
    expect(changeQueue).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(changeQueue).toHaveBeenCalledTimes(1);
  });
});

it("keeps a manually requeued waiter idle after a previous processor success", async () => {
  const { refresh, changeQueue } = cleanupPanel(["pending"], { status: "completed" });
  await refresh();
  await refresh();
  expect(changeQueue).not.toHaveBeenCalled();
});

it("refreshes partial reader changes without starting a waiter beside an old success", async () => {
  const { host, refresh, changeQueue, getOverview, removeFinished } = cleanupPanel(
    ["completed", "pending"], { status: "completed" },
  );
  host["workspace"].runOrQueueSpec = vi.fn().mockResolvedValue({
    ok: false, refreshRequired: true, message: "retry refused", graphId: "g", queueId: "q",
  });
  await host["handleSpecAction"](host["panels"].get("p")!, {
    type: "queueSpec", projectHash: "p", specId: "pending", graphId: "g", queueId: "q",
  });
  expect(getOverview).toHaveBeenCalled();
  await vi.waitFor(() => expect(removeFinished).toHaveBeenCalledWith("q", "completed"));
  await refresh();
  expect(changeQueue).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith("retry refused");
});

it.each(["failed", "completed"])("scopes %s cleanup or advance to the selected non-first queue", async status => {
  const { refresh, snapshot, changeQueue, removeFinished } = cleanupPanel([status, "pending"], { status });
  snapshot.queues.unshift({ id: "a" });
  Object.assign(snapshot, { selectedQueueId: "q" });
  snapshot.graphs.unshift({ id: "other", name: "A", queueId: "a", status: "running", blocked: false });
  changeQueue.mockImplementation(async () => { snapshot.graphs[1].status = "running"; });
  await refresh();
  if (status === "completed") {
    await vi.waitFor(() => expect(changeQueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: "start", queueId: "q", graphId: "g" })));
    expect(removeFinished).not.toHaveBeenCalled();
  } else {
    await vi.waitFor(() => expect(removeFinished.mock.calls).toEqual([["q", "failed"]]));
    expect(changeQueue).not.toHaveBeenCalled();
  }
});

it("reconciles a selected tab before acknowledging it and advances its waiting work", async () => {
  const request = { action: "select", projectHash: "p", queueId: "b", requestId: "switch" } as const;
  const post = vi.fn();
  const manageProjectQueue = vi.fn();
  const changeQueue = vi.fn();
  const getOverview = vi.fn(async () => ({
    projectHash: "p", queues: [{ id: "a" }, { id: "b" }], selectedQueueId: "b", specs: [],
    graphs: [{ id: "beta", queueId: "b", status: changeQueue.mock.calls.length ? "running" : "completed" }],
    members: [{ id: "done", status: "completed" }, { id: "next", status: "pending" }],
  }));
  const host = new WebviewPanelManager({} as never, {} as never,
    { getOverview, manageProjectQueue, changeQueue, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, { warn: vi.fn() } as never);
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  await host["handleMessage"]("p", { type: "projectQueue", request });
  expect(manageProjectQueue).toHaveBeenCalledWith(request);
  expect(post.mock.calls[0][0]).toMatchObject({ type: "projectOverview", overview: { selectedQueueId: "b" } });
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "projectQueueResult", request }));
  expect(info).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(changeQueue).toHaveBeenCalledWith(
    expect.objectContaining({ action: "start", graphId: "beta", queueId: "b" })));
});

it("toasts select failures without an info toast", async () => {
  const request = { action: "select", projectHash: "p", queueId: "b", requestId: "switch" } as const;
  const post = vi.fn();
  const manageProjectQueue = vi.fn();
  const getOverview = vi.fn(async () => ({
    projectHash: "p", queues: [{ id: "a" }, { id: "b" }], selectedQueueId: "a", specs: [], graphs: [], members: [],
  }));
  const host = new WebviewPanelManager({} as never, {} as never,
    { getOverview, manageProjectQueue, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, { warn: vi.fn() } as never);
  host["panels"].set("p", { itemId: "p", messenger: { post }, changingQueue: true } as never);
  await host["handleMessage"]("p", { type: "projectQueue", request });
  expect(manageProjectQueue).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledWith({ type: "projectQueueResult", request, error: "Queue update already in progress" });
  expect(notify).toHaveBeenCalledWith("Queue update already in progress");
  expect(info).not.toHaveBeenCalled();
});

it("serializes restore with member writes and refreshes before acknowledging", async () => {
  const request = { action: "show", projectHash: "p", queueId: "q", requestId: "restore" } as const;
  const post = vi.fn();
  const manageProjectQueue = vi.fn();
  const getOverview = vi.fn(async () => ({
    projectHash: "p",
    queues: [{ id: "q", name: "Gamma" }],
    hiddenQueues: [],
    graphs: [],
    specs: [],
  }));
  const host = new WebviewPanelManager({} as never, {} as never,
    { getOverview, manageProjectQueue, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, { warn: vi.fn() } as never);
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  await withQueueLock("q", async () => {
    await host["handleMessage"]("p", { type: "projectQueue", request });
    expect(manageProjectQueue).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith({ type: "projectQueueResult", request, error: "Queue update already in progress" });
    expect(notify).toHaveBeenCalledWith("Queue update already in progress");
  });
  post.mockClear();
  notify.mockClear();
  info.mockClear();
  await host["handleMessage"]("p", { type: "projectQueue", request });
  expect(manageProjectQueue).toHaveBeenCalledWith(request);
  expect(post.mock.calls.map(([message]) => message.type)).toEqual(["projectOverview", "projectQueueResult"]);
  expect(notify).not.toHaveBeenCalled();
  expect(info).toHaveBeenCalledWith("Restored Gamma");
});

it("toasts overviewFailed once per distinct message and again after recovery", async () => {
  const post = vi.fn();
  const getOverview = vi.fn()
    .mockRejectedValueOnce(new Error("down"))
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValueOnce({
      projectHash: "p", queues: [{ id: "q" }], specs: [], graphs: [], members: [],
    })
    .mockRejectedValueOnce(new Error("down again"));
  const host = new WebviewPanelManager(
    {} as never, {} as never, { getOverview, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, { warn: vi.fn() } as never,
  );
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  const refresh = () => host["pushOverview"](host["panels"].get("p")!);

  await refresh();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith("down");
  notify.mockClear();
  await refresh();
  expect(notify).not.toHaveBeenCalled();

  await refresh();
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "projectOverview" }));
  notify.mockClear();
  await refresh();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith("down again");
});

it("toasts offline and queueError on transition only", async () => {
  const post = vi.fn();
  const offline = {
    projectHash: "p", status: "offline", queues: [{ id: "q" }], specs: [], graphs: [], members: [],
  };
  const queueErr = {
    projectHash: "p", status: "active", queueError: "stale", queues: [{ id: "q" }],
    specs: [], graphs: [], members: [{ id: "a", name: "A", status: "pending" }],
  };
  const healthy = {
    projectHash: "p", status: "active", queues: [{ id: "q" }], specs: [], graphs: [],
    members: [{ id: "a", name: "A", status: "pending" }],
  };
  const getOverview = vi.fn()
    .mockResolvedValueOnce(offline)
    .mockResolvedValueOnce(offline)
    .mockResolvedValueOnce(queueErr)
    .mockResolvedValueOnce(healthy);
  const host = new WebviewPanelManager(
    {} as never, {} as never, { getOverview, ensureGraphQueues: vi.fn(async () => undefined) } as never, {} as never, { warn: vi.fn() } as never,
  );
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  const refresh = () => host["pushOverview"](host["panels"].get("p")!);

  await refresh();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(
    "Canopy daemon unreachable. Use Retry to retry.",
  );
  notify.mockClear();
  await refresh();
  expect(notify).not.toHaveBeenCalled();

  await refresh();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith("stale");
  notify.mockClear();
  await refresh();
  expect(notify).not.toHaveBeenCalled();
});
