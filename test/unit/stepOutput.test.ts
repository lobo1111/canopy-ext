import { describe, expect, it, vi, afterEach } from "vitest";
import { StepReader } from "../../src/services/projectWorkspaceService";
import { CanopyClient, type CanopyNodeRunRecord } from "../../src/services/canopyClient";
import type { StepScope, StepSnapshot } from "../../shared/protocol";
import { chooseStep, stepWatch } from "../../webview-ui/src/components/workspace/stepWatch";

function fixture() {
  const rows: CanopyNodeRunRecord[] = ["B", "A"].map(node_id => ({
    id: node_id + "1", node_id, node_name: node_id, status: "running",
  }));
  const client = {
    listGraphs: vi.fn(async () => [{ id: "g", name: "Graph", status: "completed" }]),
    getGraph: vi.fn(async () => ({
      id: "g", name: "Graph", status: "completed", edges: [],
      nodes: ["A", "B"].map(id => ({ id, name: id, kind: "agent" })),
    })),
    listGraphNodeRuns: vi.fn(async (_id: string, { offset = 0 } = {}) => ({
      graph_id: "g", total: rows.length, runs: rows.slice(offset, offset + 1),
    })),
    getNodeRun: vi.fn().mockResolvedValue(undefined),
    listGraphEvents: vi.fn(async () => ({
      graph_id: "g", next_since_id: 3, events: [
        { id: 2, kind: "progress", message: "one" },
        { id: 3, kind: "progress", message: "two", node_run_id: "B1" },
      ],
    })),
  };
  return { rows, client, reader: new StepReader(client, "p", "/work", "g") };
}

describe("node_run decoding", () => {
  it("requests only the exact attempt and handles null, partial and mismatched responses", async () => {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 0);
    const call = vi.fn().mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ run: { id: "A1", partial_output: "# draft", input: "context", prompt: "task", platform: "cursor" } })
      .mockResolvedValueOnce({ id: "A2", output: "wrong" });
    Object.assign(client, { callToolJson: call });
    expect(await client.getNodeRun("A1")).toBeUndefined();
    expect(call).toHaveBeenCalledWith("graph", { action: "node_run", run_id: "A1" });
    expect(await client.getNodeRun("A1")).toMatchObject({ output: "# draft", input: "context", prompt: "task", platform: "cursor" });
    await expect(client.getNodeRun("A1")).rejects.toThrow("attempt ID");
  });
});

describe("StepReader", () => {
  it("uses explicit execution membership while keeping older IDs inspectable", async () => {
    const { rows, client, reader } = fixture();
    rows[0].execution_id = "current";
    rows[1].execution_id = "prior";
    const graph = await client.getGraph();
    client.getGraph.mockResolvedValue(Object.assign(graph, { active_execution_id: "current" }));
    const data = await reader.read();
    expect(chooseStep(data)?.id).toBe("B1");
    expect(client.getNodeRun).toHaveBeenCalledWith("B1");
    expect(chooseStep(data, { node: "A", id: "A1" })?.id).toBe("A1");
    expect(data.attempts).toHaveLength(2);
  });

  it("plumbs daemon spec_id and resolves activeSpecId from running graph.specs", async () => {
    const { rows, client, reader } = fixture();
    rows[0].spec_id = "spec-b";
    rows[1].spec_id = "spec-a";
    const graph = await client.getGraph();
    client.getGraph.mockResolvedValue(Object.assign(graph, {
      specs: [
        { id: "spec-b", status: "running", current_node: "B", name: "FIX-13" },
        { id: "spec-a", status: "completed", name: "FIX-12" },
      ],
    }));
    const data = await reader.read();
    expect(data.activeSpecId).toBe("spec-b");
    expect(data.attempts.map(a => a.spec_id)).toEqual(["spec-b", "spec-a"]);
  });

  it("falls back to newest attempt.spec_id when graph.specs is empty", async () => {
    const { rows, reader } = fixture();
    rows[0].spec_id = "from-attempt";
    rows[1].spec_id = "older";
    const data = await reader.read();
    expect(data.activeSpecId).toBe("from-attempt");
  });

  it.each(["pass", "fail", "cancelled"])("drains %s while another step is pinned", async status => {
    const { rows, client, reader } = fixture();
    const first = await reader.read();
    expect(chooseStep(first)).toEqual({ node: "A", id: "A1" });
    expect(first.attempts[1].output).toBeUndefined();
    expect(client.listGraphNodeRuns).toHaveBeenCalledTimes(2);
    rows[1].status = status;
    client.getNodeRun.mockImplementation(async id => id === "A1" ?
      { id, output: "# final", error: status === "fail" ? "failed" : null } : undefined);
    const second = await reader.read("B1");
    expect(second.attempts[1].output).toBe("# final");
    if (status === "fail") expect(second.attempts[1].error).toBe("failed");
    expect(second.events.map(e => e.id)).toEqual(["2", "3"]);
    expect(client.listGraphEvents).toHaveBeenLastCalledWith("g", { sinceId: 3, limit: 100 });
    rows[0].status = "cancelled";
    expect((await reader.read("A1")).live).toBe(false);
  });

  it("replaces partial snapshots and keeps the selected retry separate", async () => {
    const { rows, reader, client } = fixture();
    const pin = { node: "A", id: "A1" };
    client.getNodeRun.mockResolvedValueOnce({ id: "A1", output: "abc" });
    await reader.read(pin.id);
    client.getNodeRun.mockResolvedValueOnce({ id: "A1", output: "abcdef" });
    rows.unshift({ ...rows[1], id: "A2" });
    const data = await reader.read(pin.id);
    expect(chooseStep(data, pin)).toEqual(pin);
    expect(data.attempts.map(a => a.output)).toEqual([undefined, undefined, "abcdef"]);
    expect(chooseStep(data, { node: "B", id: "B1" })?.id).toBe("B1");
  });

  it("FIX-38: live stays true for awaiting_approval even when attempts are settled", async () => {
    const { rows, client, reader } = fixture();
    rows[0].status = "passed";
    rows[1].status = "passed";
    client.listGraphs.mockResolvedValue([{ id: "g", name: "Graph", status: "awaiting_approval" }]);
    client.getGraph.mockResolvedValue(Object.assign(await client.getGraph(), {
      status: "awaiting_approval",
      pendingApproval: { nodeName: "Ship gate", prompt: "Ship it" },
    }));
    const data = await reader.read();
    expect(data.live).toBe(true);
    expect(data.pendingApproval).toEqual({ nodeName: "Ship gate", prompt: "Ship it" });
  });

  it("rejects foreign details, retries transport errors and distinguishes empty output", async () => {
    const { rows, client, reader } = fixture();
    rows[1].status = "fail";
    client.getNodeRun.mockResolvedValueOnce({ id: "A1", node_id: "B", output: "foreign" })
      .mockRejectedValueOnce(new Error("offline"));
    for (let i = 0; i < 2; i++) {
      const row = (await reader.read("A1")).attempts[1];
      expect(row.lookupError).toBeTruthy();
      expect(row.output).toBeUndefined();
    }
    expect((await reader.read("A1")).attempts[1].checked).toBe(true);
    client.listGraphs.mockResolvedValueOnce([]);
    await expect(reader.read()).rejects.toThrow("project");
  });
});

describe("step polling", () => {
  afterEach(() => vi.useRealTimers());
  it("serializes selection, ignores stale replies, suspends and cleans up", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const update = vi.fn();
    const watch = stepWatch("p", "g", "gen", send, update);
    watch.visibility(true);
    const scope = send.mock.calls[0][0] as StepScope;
    const reply = { ...scope, type: "stepSnapshot" as const, snapshot: { live: true } as StepSnapshot };
    watch.select("B1");
    watch.receive(reply);
    expect(send.mock.calls[1][0].attemptId).toBe("B1");
    watch.receive(reply);
    watch.receive({ ...reply, sequence: 2, generation: "old" });
    watch.receive({ ...reply, sequence: 2, projectHash: "other" });
    watch.receive({ ...reply, sequence: 2, graphId: "other" });
    expect(update).not.toHaveBeenCalled();
    watch.receive({ ...reply, sequence: 2 });
    vi.advanceTimersByTime(2000);
    expect(send).toHaveBeenCalledTimes(3);
    watch.visibility(false);
    watch.receive({ ...reply, sequence: 3 });
    vi.advanceTimersByTime(5000);
    expect(send).toHaveBeenCalledTimes(3);
    watch.visibility(true);
    watch.receive({ ...reply, sequence: 4 });
    watch.refresh();
    expect(send.mock.calls[4][0]).toMatchObject({ attemptId: "B1", sequence: 5 });
    watch.receive({ ...reply, sequence: 5 });
    watch.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});


it("retains removed nodes beyond 500 attempts and keeps evidence host-only", async () => {
  const { reader, rows } = fixture();
  for (let i=0; i<505; i++) rows.push({ ...rows[0], id: String(i), node_id: "gone", status: "failed",
    output: { token: "PRIVATE", reasoning: "PRIVATE" }, session_id: "PRIVATE" });
  const data = await reader.read("504");
  expect(data.attempts.at(-1)?.id).toBe("504");
  expect(JSON.stringify(data)).not.toContain("PRIVATE");
  expect(reader.target("504").row.session_id).toBe("PRIVATE");
  expect(() => reader.target("foreign")).toThrow();
});

it("reconciles head insertions during paging and reports a stalled index", async () => {
  const { client, reader, rows } = fixture();
  const first = rows[0];
  client.listGraphNodeRuns.mockImplementationOnce(async () => {
    rows.unshift({ ...first, id:"new" });
    return { graph_id:"g", total:2, runs:[first] };
  });
  const result = await reader.read();
  expect(result.attempts.map(row => row.id)).toEqual(["new","B1","A1"]);
  client.listGraphNodeRuns.mockResolvedValue({ graph_id:"g", total: 3, runs:[first] });
  expect((await reader.read()).truncated).toBe(true);
});

it("retries failed progress snapshots and polls a pausing processor until idle", () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    const update = vi.fn();
    let busy = true;
    const watch = stepWatch("p", "g", "gen", send, update, () => busy);
    watch.visibility(true);
    const reply = () => ({ ...send.mock.calls.at(-1)![0], type: "stepSnapshot" });
    watch.receive({ ...reply(), error: "Offline" });
    expect(update).toHaveBeenCalledWith(undefined, "Offline");
    vi.advanceTimersByTime(2000);
    watch.receive({ ...reply(), snapshot: { live: false } });
    vi.advanceTimersByTime(2000);
    expect(send).toHaveBeenCalledTimes(3);
    busy = false;
    watch.receive({ ...reply(), snapshot: { live: false } });
    expect(vi.getTimerCount()).toBe(0);
    watch.close();
  } finally {
    vi.useRealTimers();
  }
});

it("does not promote a finished spec while a new active execution awaits attempts", async () => {
  const { rows, client, reader } = fixture();
  client.listGraphs.mockResolvedValue([{ id: "g", name: "Graph", status: "running" }]);
  client.getGraph.mockResolvedValue(Object.assign(await client.getGraph(), {
    status: "running", active_execution_id: "new", specs: [{ id: "old", status: "completed" }],
  }));
  for (const row of rows) Object.assign(row, { status: "passed", spec_id: "old", execution_id: "old-run" });
  const page = await reader.read();
  expect(page.activeExecutionId).toBe("new");
  expect(page.activeSpecId).toBeUndefined();
});

it("uses the daemon's running attempt ID when graph metadata omits the current execution", async () => {
  const { rows, client, reader } = fixture();
  client.listGraphs.mockResolvedValue([{ id: "g", name: "Graph", status: "running" }]);
  Object.assign(rows[0], { spec_id: "s", execution_id: "current" });
  Object.assign(rows[1], { spec_id: "s", execution_id: "previous", status: "passed" });
  const snapshot = await reader.read();
  expect(snapshot.activeExecutionId).toBe("current");
  expect(snapshot.activeSpecId).toBe("s");
});

it.each(["cursor", "codex"])("keeps verified %s evidence and sanitized input across sparse reads", async platform => {
  const { client, reader, rows } = fixture();
  rows[0].input = "first";
  expect((await reader.read("B1")).attempts[0].input).toBe("first");
  delete rows[0].input;
  client.getNodeRun.mockResolvedValueOnce({ id: "B1", platform, prompt: "task password=PRIVATE",
    input: { context: "prior", token: "PRIVATE", instructions: "PRIVATE" } });
  for (const data of [await reader.read("B1"), await reader.read("B1")]) {
    expect(data.attempts[0]).toMatchObject({ prompt: "task [redacted]", input: { context: "prior" } });
    expect(data.attempts[0].execution_id).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain("PRIVATE");
    expect(reader.target("B1").row.platform).toBe(platform);
  }
});

it("rejects input and provider from a different node", async () => {
  const { client, reader } = fixture();
  client.getNodeRun.mockResolvedValue({ id: "B1", node_id: "A", input: "wrong", platform: "cursor" });
  const data = await reader.read("B1");
  expect(data.attempts[0].lookupError).toBeTruthy();
  expect(data.attempts[0].input).toBeUndefined();
  expect(() => reader.target("B1")).toThrow("Unknown attempt");
});
