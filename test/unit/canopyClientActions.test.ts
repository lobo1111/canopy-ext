import { describe, expect, it, vi } from "vitest";
import { CanopyClient } from "../../src/services/canopyClient";

describe("CanopyClient queue/graph_control wrappers", () => {
  it("queueAddSpec posts exact queue_id and spec_id once", async () => {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValue({});
    Object.assign(client, { callToolJson: call });
    await client.queueAddSpec("q1", "s1");
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("queue", {
      action: "add_spec",
      queue_id: "q1",
      spec_id: "s1",
    });
  });

  it("queueRemoveSpec posts exact queue_id and spec_id once", async () => {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValue({});
    Object.assign(client, { callToolJson: call });
    await client.queueRemoveSpec("q1", "s1");
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("queue", {
      action: "remove_spec",
      queue_id: "q1",
      spec_id: "s1",
    });
  });

  it("graphControlRun only surfaces explicit execution_id fields", async () => {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi
      .fn()
      .mockResolvedValueOnce({ execution_id: "e-real", status: "running" })
      .mockResolvedValueOnce({ id: "not-an-execution", status: "running" })
      .mockResolvedValueOnce({ run: { execution_id: "e-nested" } });
    Object.assign(client, { callToolJson: call });

    expect((await client.graphControlRun("g1", { queueId: "q1" })).executionId).toBe(
      "e-real",
    );
    expect((await client.graphControlRun("g1", { queueId: "q1" })).executionId).toBeUndefined();
    expect((await client.graphControlRun("g1", { queueId: "q1" })).executionId).toBe(
      "e-nested",
    );
    expect(call).toHaveBeenCalledWith("graph_control", {
      action: "run",
      graph_id: "g1",
      queue_id: "q1",
      workdir: null,
    });
  });
});

function mcpContextClient() {
  const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 7755);
  Object.assign(client, { sessionId: "test", readToken: () => "test" });
  const reply = (data: unknown) => new Response("data: " + JSON.stringify({
    jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(data) }] },
  }));
  return { client, reply };
}

it("identifies the extension on context requests and rejects missing knowledge", async () => {
  const { client, reply } = mcpContextClient();
  const request = vi.fn()
    .mockResolvedValueOnce(reply({ project_knowledge: [{ id: "1", title: "Saved" }] }))
    .mockResolvedValueOnce(reply({}));
  vi.stubGlobal("fetch", request);
  try {
    const context = await client.getProjectContext("a1b2c3d4", "full");
    const options = request.mock.calls[0][1];
    expect(options.headers["x-canopy-agent-id"]).toBe("canopy-ext");
    expect(JSON.parse(options.body).params).toEqual({
      name: "intelligence_get_context", arguments: { project_hash: "a1b2c3d4", scope: "full" },
    });
    expect(context.project_knowledge[0].title).toBe("Saved");
    expect(context.project_knowledge[0].body).toBe("");
    await expect(client.getProjectContext("a1b2c3d4")).rejects.toThrow("Invalid project knowledge");
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("getProjectContext light knowledge mapping", () => {
  it("maps a 3.2 light node body", async () => {
    const { client, reply } = mcpContextClient();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({
      project_knowledge: [{ id: "k1", title: "Signal", body: "A durable project fact" }],
    })));
    try {
      const context = await client.getProjectContext("a1b2c3d4", "light");
      expect(context.project_knowledge[0].body).toBe("A durable project fact");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("maps a 3.3 light node body_excerpt when body is missing", async () => {
    const { client, reply } = mcpContextClient();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({
      project_knowledge: [{ id: "k1", title: "Signal", body_excerpt: "Excerpt from 3.3 light context" }],
    })));
    try {
      const context = await client.getProjectContext("a1b2c3d4", "light");
      expect(context.project_knowledge[0].body).toBe("Excerpt from 3.3 light context");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a non-empty body when body_excerpt is also present", async () => {
    const { client, reply } = mcpContextClient();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({
      project_knowledge: [{ id: "k1", title: "Signal", body: "Full body", body_excerpt: "Excerpt" }],
    })));
    try {
      const context = await client.getProjectContext("a1b2c3d4", "light");
      expect(context.project_knowledge[0].body).toBe("Full body");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to body_excerpt when body is an empty string", async () => {
    const { client, reply } = mcpContextClient();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({
      project_knowledge: [{
        id: "k1",
        title: "Signal",
        body: "",
        body_excerpt: "Excerpt from 3.3 light context",
      }],
    })));
    try {
      const context = await client.getProjectContext("a1b2c3d4", "light");
      expect(context.project_knowledge[0].body).toBe("Excerpt from 3.3 light context");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it("reads ordered queue members, rejects malformed lists and sends spec_ids", async () => {
  const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
  const call = vi.fn();
  Object.assign(client, { callToolJson: call });
  const a = { id: "a", name: "A", status: "pending" };
  const b = { ...a, id: "b" };
  const queue = { id: "q", total_members: 2, members: [b, a] };
  call.mockResolvedValueOnce({ queue });
  expect(await client.listQueueMembers("q")).toEqual([b, a]);
  expect(call).toHaveBeenCalledWith("queue", { action: "list", queue_id: "q" });
  await client.reorderQueue("q", ["a", "b"]);
  expect(call).toHaveBeenLastCalledWith("queue", { action: "reorder", queue_id: "q", spec_ids: ["a", "b"] });
  for (const bad of [{ id: "x" }, { total_members: 3 }, { members: [a, a] }, { members: [a, {}] }]) {
    call.mockResolvedValueOnce({ queue: { ...queue, ...bad } });
    await expect(client.listQueueMembers("q")).rejects.toThrow();
  }
});

it("reopens through spec_edit and propagates MCP refusals", async () => {
  const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
  const rpc = vi.fn()
    .mockResolvedValueOnce({ body: { result: { content: [{ type: "text", text: "Reopened" }] } } })
    .mockResolvedValueOnce({ body: { result: { isError: true, content: [{ type: "text", text: "Denied" }] } } });
  Object.assign(client, { ensureSession: async () => "session", rpc });
  await client.reopenSkippedSpec("s1");
  expect(rpc.mock.calls[0][0].params).toEqual({
    name: "spec_edit",
    arguments: { action: "set_status", spec_id: "s1", status: "pending", reason: "Re-queue spec from Ops Backlog" },
  });
  await expect(client.reopenSkippedSpec("s1")).rejects.toThrow("Denied");
});

it("lists queues without a queue_id and rejects missing or duplicate IDs", async () => {
  const client = new CanopyClient({} as never, 0);
  const call = vi.fn();
  Object.assign(client, { callToolJson: call });
  const queue = { id: "q", name: "Queue" };
  call.mockResolvedValueOnce({ queues: [queue] });
  expect(await client.listQueues()).toEqual([queue]);
  expect(call).toHaveBeenCalledWith("queue", { action: "list" });
  for (const raw of [{}, [{}], [queue, queue]]) {
    call.mockResolvedValueOnce(raw);
    await expect(client.listQueues()).rejects.toThrow();
  }
});

it("scopes knowledge deletion to the entry and project and propagates errors", async () => {
  const client = new CanopyClient({} as never, 0);
  const call = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("denied"));
  Object.assign(client, { callToolJson: call });
  await client.deleteKnowledgeEntry("a1b2c3d4", "abcd1234");
  expect(call).toHaveBeenCalledWith("intelligence_admin", {
    action: "delete_node", node_id: "abcd1234", project_hash: "a1b2c3d4",
  });
  await expect(client.deleteKnowledgeEntry("a1b2c3d4", "abcd1234")).rejects.toThrow("denied");
  await expect(client.deleteKnowledgeEntry("a1b2c3d4", "project:a1b2c3d4")).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(2);
});

it("creates a named queue once and rejects missing identity", async () => {
  const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
  const call = vi.fn().mockResolvedValueOnce({ queue: { id: "b" } }).mockResolvedValueOnce({});
  Object.assign(client, { callToolJson: call });
  await expect(client.createQueue("Beta")).resolves.toBe("b");
  expect(call.mock.calls).toEqual([["queue", { action: "create", name: "Beta" }]]);
  await expect(client.createQueue("Missing")).rejects.toThrow("Missing created queue ID");
});
