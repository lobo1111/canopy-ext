import { expect, it, vi } from "vitest";
import type { MembershipChange, QueuesRequest, QueuesResult } from "@shared/protocol";
import { ProjectWorkspaceService } from "../../src/services/projectWorkspaceService";
import { WebviewPanelManager } from "../../src/views/webview/webviewPanelManager";

const warn = vi.hoisted(() => vi.fn());
const showErrorMessage = vi.hoisted(() => vi.fn());
vi.mock("vscode", () => ({
  EventEmitter: class {},
  window: { showWarningMessage: warn, showErrorMessage },
}));

function setup() {
  const members = ["a", "b"].map(id => ({ id, name: id.toUpperCase(), status: "pending" }));
  const client = {
    listQueues: vi.fn(async () => [{ id: "q", name: "First" }, { id: "r", name: "Second" }]),
    listQueueMembers: vi.fn(async (_id: string) => members.slice()),
    listGraphs: vi.fn(async () => [{ id: "graph" }]),
    listAllSpecs: vi.fn(async () => [
      ...members.map(m => ({ ...m, workdir: "/project" })),
      { id: "c", name: "C", status: "pending", graph_id: "graph" },
      { id: "d", name: "D", status: "pending", workdir: "/other" },
      { id: "e", name: "E", status: "failed", workdir: "/project" },
    ]),
    queueAddSpec: vi.fn(async (_q: string, id: string) => members.push({ id, name: "C", status: "pending" })),
    queueRemoveSpec: vi.fn(async (_q: string, id: string) => members.splice(members.findIndex(m => m.id === id), 1)),
    reorderQueue: vi.fn(async (_q: string, order: string[]) =>
      members.sort((a,b) => order.indexOf(a.id) - order.indexOf(b.id))),
  };
  const refreshAfterWrite = vi.fn();
  const projects = { refreshAfterWrite, getProject: () => ({ path: "/project" }) } as never;
  const overview = { getOverview: vi.fn().mockResolvedValue({ queues: [{ id: "r" }], hiddenQueues: [] }) };
  const service = new ProjectWorkspaceService(client as never, projects, {} as never, overview as never);
  const host = new WebviewPanelManager({} as never, projects, {} as never, service, {} as never);
  const post = vi.fn();
  host["panels"].set("p", { itemId: "p", messenger: { post } } as never);
  async function send(change?: MembershipChange, options?: Partial<QueuesRequest>): Promise<QueuesResult> {
    const request = { requestId: "req", projectHash: "p", queueId: "r", change, ...options };
    await host["handleMessage"]("p", { type: "manageQueues", request });
    return post.mock.lastCall?.[0].result;
  }
  warn.mockReset();
  return { send, client, members, post, refreshAfterWrite };
}

it("lists all queues and round trips add, adjacent moves and confirmed removal", async () => {
  const { send, client, members, refreshAfterWrite } = setup();
  expect((await send(undefined, { queueId: undefined })).data?.selected).toBe("q");
  const data = (await send()).data!;
  expect(refreshAfterWrite).not.toHaveBeenCalled();
  expect(data.queues).toHaveLength(2);
  expect(data.candidates).toEqual([{ id: "c", name: "C" }]);
  expect(client.listGraphs).toHaveBeenCalledWith("/project");
  for (const [action, order] of [["add","abc"], ["up","acb"], ["down","abc"], ["remove","ab"]] as const) {
    warn.mockResolvedValue("Remove");
    const result = await send({ action, specId: "c", expected: members.map(m => m.id) });
    expect(result.data?.members.map(m => m.id)).toEqual([...order]);
    expect(result.data?.members).toEqual(members);
  }
  expect(refreshAfterWrite).toHaveBeenCalledTimes(4);
  expect(client.reorderQueue.mock.calls).toEqual([["r", ["a","c","b"]], ["r", ["a","b","c"]]]);
  expect(client.queueAddSpec).toHaveBeenCalledWith("r", "c");
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/C.*Second/), { modal: true }, "Remove");
  expect(client.queueRemoveSpec).toHaveBeenCalledWith("r", "c");
});


it("guards confirmation, cancellation, stale order and daemon refusal", async () => {
  const { send, client, members, refreshAfterWrite } = setup();
  const change: MembershipChange = { action: "remove", specId: "a", expected: ["a", "b"] };
  let release!: () => void;
  warn.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
  const pending = send(change);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  expect((await send(change)).error).toMatch(/progress/);
  release();
  expect((await pending).cancelled).toBe(true);
  warn.mockImplementationOnce(() => { members.reverse(); return "Remove"; });
  expect((await send(change)).error).toMatch(/order changed/);
  expect(client.queueRemoveSpec).not.toHaveBeenCalled();
  members.reverse();
  warn.mockResolvedValueOnce("Remove");
  client.queueRemoveSpec.mockRejectedValueOnce(new Error("running"));
  expect((await send(change)).error).toBe("running");
  expect(refreshAfterWrite).not.toHaveBeenCalled();
});

it("rejects partial, duplicate, stale and boundary moves and out-of-project adds", async () => {
  const { send, client, post } = setup();
  await send(undefined, { projectHash: "other" });
  expect(post).not.toHaveBeenCalled();
  for (const expected of [["a","b","c"], ["a","a"], ["b","a"]]) {
    expect((await send({ action: "down", specId: expected[0], expected })).error).toMatch(/order changed/);
  }
  expect((await send({ action: "up", specId: "a", expected: ["a","b"] })).error).toMatch(/Invalid move/);
  expect((await send({ action: "add", specId: "d", expected: ["a","b"] })).error).toMatch(/eligible/);
  expect(client.queueAddSpec).not.toHaveBeenCalled();
  expect(client.reorderQueue).not.toHaveBeenCalled();
});

it("distinguishes no queues, offline, failed candidate lookup and failed reread", async () => {
  const { send, client, members } = setup();
  client.listQueues.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("offline"));
  expect((await send()).data?.queues).toEqual([]);
  expect((await send()).error).toBe("offline");
  client.listAllSpecs.mockRejectedValueOnce(new Error("specs unavailable"));
  expect((await send()).data).toMatchObject({ members, candidateError: "specs unavailable" });
  client.listQueueMembers.mockResolvedValueOnce(members.slice()).mockRejectedValueOnce(new Error("offline"));
  expect((await send({ action: "down", specId: "a", expected: ["a","b"] })).error).toMatch(/saved.*offline/);
  expect(client.reorderQueue).toHaveBeenCalledOnce();
});

it("never submits a partial permutation when a member has been added externally", async () => {
  const { send, members, client } = setup();
  members.push({ id: "c", name: "C", status: "pending" });
  const result = await send({ action: "down", specId: "a", expected: ["a", "b"] });
  expect(result.error).toMatch(/order changed/);
  expect(client.reorderQueue).not.toHaveBeenCalled();
});
