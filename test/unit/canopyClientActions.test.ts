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

describe("CanopyClient.listGraphs pending_approval", () => {
  function listClient(payload: unknown) {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValue(payload);
    Object.assign(client, { callToolJson: call });
    return { client, call };
  }

  it("FEAT-76: omitted or null pending_approval succeed and a 3.3 object is kept", async () => {
    const { client: omitted } = listClient([{
      id: "g-omit", name: "Feature to VSIX", status: "completed",
    }]);
    expect((await omitted.listGraphs())[0].pendingApproval).toBeUndefined();

    const { client: nulled } = listClient([{
      id: "g-null", name: "Feature to VSIX", status: "completed",
      pending_approval: null,
    }]);
    expect((await nulled.listGraphs())[0].pendingApproval).toBeUndefined();

    const { client: parked } = listClient([{
      id: "g-park", name: "Review", status: "awaiting_approval",
      pending_approval: {
        node_name: "Approve ship",
        prompt: "Ship it",
        artifacts: ["a"],
        run_id: "r1",
        node_id: "n1",
        spec_id: "s1",
        requested_at: "2026-12-19T00:00:00Z",
      },
    }]);
    expect((await parked.listGraphs())[0].pendingApproval).toEqual({
      nodeName: "Approve ship",
      prompt: "Ship it",
      artifacts: ["a"],
      runId: "r1",
      nodeId: "n1",
      specId: "s1",
      requestedAt: "2026-12-19T00:00:00Z",
    });
  });

  it("FEAT-76: non-object list pending_approval or missing node_name stores undefined", async () => {
    const { client: bad } = listClient([{
      id: "g-bad", name: "Bad", status: "idle",
      pending_approval: { prompt: "Ship it" },
    }]);
    expect((await bad.listGraphs())[0].pendingApproval).toBeUndefined();
  });
});

describe("CanopyClient.getGraph pending_approval and approval wrappers", () => {
  function graphClient(payload: unknown) {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValue(payload);
    Object.assign(client, { callToolJson: call });
    return { client, call };
  }

  it("FIX-38: omitted or null pending_approval succeed and a 3.3 object is kept", async () => {
    const { client: omitted } = graphClient({
      id: "g-omit", name: "Feature to VSIX", status: "completed",
      graph: { nodes: [], edges: [] },
    });
    expect((await omitted.getGraph("g-omit")).pendingApproval).toBeUndefined();

    const { client: nulled } = graphClient({
      id: "g-null", name: "Feature to VSIX", status: "completed",
      pending_approval: null,
      graph: { nodes: [], edges: [] },
    });
    expect((await nulled.getGraph("g-null")).pendingApproval).toBeUndefined();

    const { client: parked } = graphClient({
      id: "g-park", name: "Review", status: "awaiting_approval",
      pending_approval: {
        node_name: "Approve ship",
        prompt: "Ship it",
        artifacts: ["a"],
        run_id: "r1",
        node_id: "n1",
        spec_id: "s1",
        requested_at: "2026-12-19T00:00:00Z",
      },
      graph: { nodes: [], edges: [] },
    });
    expect((await parked.getGraph("g-park")).pendingApproval).toEqual({
      nodeName: "Approve ship",
      prompt: "Ship it",
      artifacts: ["a"],
      runId: "r1",
      nodeId: "n1",
      specId: "s1",
      requestedAt: "2026-12-19T00:00:00Z",
    });
  });

  it("FIX-38: non-object pending_approval or missing node_name stores undefined", async () => {
    const { client: bad } = graphClient({
      id: "g-bad", name: "Bad", status: "idle",
      pending_approval: { prompt: "Ship it" },
      graph: { nodes: [], edges: [] },
    });
    expect((await bad.getGraph("g-bad")).pendingApproval).toBeUndefined();
  });

  it("FIX-38: approve and reject wrappers post exact MCP args and omit blank comment", async () => {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValue({});
    Object.assign(client, { callToolJson: call });
    await client.graphControlApprove("g1");
    await client.graphControlReject("g1");
    await client.graphControlApprove("g1", "  ");
    await client.graphControlApprove("g1", "LGTM");
    await client.graphControlReject("g1", "nope");
    expect(call.mock.calls).toEqual([
      ["graph_control", { action: "approve", graph_id: "g1" }],
      ["graph_control", { action: "reject", graph_id: "g1" }],
      ["graph_control", { action: "approve", graph_id: "g1" }],
      ["graph_control", { action: "approve", graph_id: "g1", comment: "LGTM" }],
      ["graph_control", { action: "reject", graph_id: "g1", comment: "nope" }],
    ]);
  });
});

describe("CanopyClient.getGraph route wiring", () => {
  function graphClient(payload: unknown) {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValue(payload);
    Object.assign(client, { callToolJson: call });
    return { client, call };
  }

  it("keeps 3.3 router routes, join kind, and edge route labels", async () => {
    const { client, call } = graphClient({
      id: "g-router",
      name: "Router join",
      status: "idle",
      graph: {
        nodes: [
          {
            id: "router",
            name: "Choose",
            kind: "router",
            routes: [{
              label: "design",
              edge_id: "e-design",
              to_node: "design",
              fallback: false,
            }],
          },
          {
            id: "join",
            name: "Wait",
            kind: "join",
            config: { policy: "all", fail_fast: true, output: "collect" },
            routes: null,
          },
        ],
        edges: [
          {
            id: "e-design",
            from_node: "router",
            to_node: "design",
            condition: "route",
            route: "design",
          },
          {
            id: "e-error",
            from_node: "design",
            to_node: "join",
            condition: "error",
            route: null,
          },
        ],
      },
    });

    const graph = await client.getGraph("g-router");
    expect(call).toHaveBeenCalledWith("graph", { action: "get", graph_id: "g-router" });
    expect(graph.nodes.find((n) => n.id === "router")?.kind).toBe("router");
    expect(graph.nodes.find((n) => n.id === "router")?.routes).toEqual([{
      label: "design",
      edge_id: "e-design",
      to_node: "design",
      fallback: false,
    }]);
    expect(graph.nodes.find((n) => n.id === "join")?.kind).toBe("join");
    expect(graph.nodes.find((n) => n.id === "join")?.routes).toBeUndefined();
    expect(graph.edges.find((e) => e.id === "e-design")).toMatchObject({
      condition: "route",
      route: "design",
    });
    expect(graph.edges.find((e) => e.id === "e-error")).toMatchObject({
      condition: "error",
    });
    expect(graph.edges.find((e) => e.id === "e-error")?.route).toBeUndefined();
  });

  it("treats 3.2 routes null and route null as missing without throwing", async () => {
    const { client } = graphClient({
      id: "g-32",
      name: "Feature to VSIX",
      status: "idle",
      graph: {
        nodes: [
          { id: "start", name: "Start", kind: "agent", routes: null },
          { id: "check", name: "Check", kind: "check", routes: null },
          { id: "join", name: "Design (quorum)", kind: "quorum", routes: null },
        ],
        edges: [
          { id: "e1", from_node: "start", to_node: "check", condition: "pass", route: null },
        ],
      },
    });

    const graph = await client.getGraph("g-32");
    expect(graph.nodes.map((n) => n.kind)).toEqual(["agent", "check", "quorum"]);
    expect(graph.nodes.every((n) => n.routes === undefined)).toBe(true);
    expect(graph.edges[0].condition).toBe("pass");
    expect(graph.edges[0].route).toBeUndefined();
  });

  it("skips invalid route rows and missing optional fields without throwing", async () => {
    const { client } = graphClient({
      id: "g-bad",
      name: "Malformed",
      status: "idle",
      graph: {
        nodes: [
          {
            id: "router",
            name: "Choose",
            kind: "router",
            routes: [
              { label: "" },
              { description: "no label" },
              {
                label: "ok",
                description: 12,
                fallback: "yes",
                edge_id: 9,
                to_node: null,
              },
              "skip",
            ],
          },
          { id: "other", name: "Other", kind: "agent", routes: "not-an-array" },
        ],
        edges: [
          { id: "e1", from_node: "router", to_node: "other", condition: null, route: "" },
        ],
      },
    });

    const graph = await client.getGraph("g-bad");
    expect(graph.nodes.find((n) => n.id === "router")?.routes).toEqual([{ label: "ok" }]);
    expect(graph.nodes.find((n) => n.id === "other")?.routes).toBeUndefined();
    expect(graph.edges[0].condition).toBe("always");
    expect(graph.edges[0].route).toBeUndefined();
  });
});

describe("CanopyClient.getGraph ensembles", () => {
  function graphClient(payload: unknown) {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValue(payload);
    Object.assign(client, { callToolJson: call });
    return { client, call };
  }

  it("keeps Feature-shaped ensembles with Design members in position order", async () => {
    const { client } = graphClient({
      id: "g-feat",
      name: "Feature to VSIX",
      status: "idle",
      graph: {
        nodes: [
          { id: "8c5ffc1a-eec5-4017-83bb-95bdd6ed0c4b", name: "Design [1]", kind: "agent", config: {} },
          { id: "design-2", name: "Design [2]", kind: "agent", config: {} },
          {
            id: "d1dc5099-4788-4625-b5d4-4daf33154236",
            name: "Design (quorum)",
            kind: "quorum",
            config: { ensemble_id: "197af196-1703-495d-b4a1-c89d19883a81" },
          },
        ],
        edges: [],
        ensembles: [{
          id: "197af196-1703-495d-b4a1-c89d19883a81",
          name: "Design",
          kind: "cascade",
          join_node_id: "d1dc5099-4788-4625-b5d4-4daf33154236",
          members: [
            { node_id: "design-2", position: 1 },
            { node_id: "8c5ffc1a-eec5-4017-83bb-95bdd6ed0c4b", position: 0 },
          ],
        }],
      },
    });
    const graph = await client.getGraph("g-feat");
    expect(graph.ensembles).toEqual([{
      id: "197af196-1703-495d-b4a1-c89d19883a81",
      name: "Design",
      kind: "cascade",
      join_node_id: "d1dc5099-4788-4625-b5d4-4daf33154236",
      members: [
        { node_id: "8c5ffc1a-eec5-4017-83bb-95bdd6ed0c4b", position: 0 },
        { node_id: "design-2", position: 1 },
      ],
    }]);
    expect(graph.nodes.find(node => node.id === "d1dc5099-4788-4625-b5d4-4daf33154236")?.config)
      .toEqual({ ensemble_id: "197af196-1703-495d-b4a1-c89d19883a81" });
  });

  it("treats missing ensembles as [] and reads raw.ensembles without throwing", async () => {
    const { client: missing } = graphClient({
      id: "g-32", name: "Release", status: "idle",
      graph: { nodes: [], edges: [] },
    });
    await expect(missing.getGraph("g-32")).resolves.toMatchObject({ ensembles: [] });

    const { client: rooted } = graphClient({
      id: "g-root", name: "Root", status: "idle",
      nodes: [],
      edges: [],
      ensembles: [{ id: "e1", name: "Design", members: [{ node_id: "a", position: 0 }] }],
    });
    expect((await rooted.getGraph("g-root")).ensembles?.[0]?.id).toBe("e1");

    const { client: bad } = graphClient({
      id: "g-bad", name: "Bad", status: "idle",
      graph: {
        nodes: [],
        edges: [],
        ensembles: [null, { name: "no-id" }, { id: "ok", name: "Keep", members: [null, { position: 1 }, { node_id: "m", position: 0 }] }],
      },
    });
    await expect(bad.getGraph("g-bad")).resolves.toMatchObject({
      ensembles: [{ id: "ok", name: "Keep", members: [{ node_id: "m", position: 0 }] }],
    });
  });
});

it("creates a named queue once and rejects missing identity", async () => {
  const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
  const call = vi.fn().mockResolvedValueOnce({ queue: { id: "b" } }).mockResolvedValueOnce({});
  Object.assign(client, { callToolJson: call });
  await expect(client.createQueue("Beta")).resolves.toBe("b");
  expect(call.mock.calls).toEqual([["queue", { action: "create", name: "Beta" }]]);
  await expect(client.createQueue("Missing")).rejects.toThrow("Missing created queue ID");
});
