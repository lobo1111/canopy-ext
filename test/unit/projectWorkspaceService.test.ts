import { describe, expect, it, vi } from "vitest";
import {
  buildGraphTopology,
  detectBackEdges,
  mapEventLevel,
  parseSpecSections,
  ProjectWorkspaceService,
} from "../../src/services/projectWorkspaceService";
import type { CanopyClient, CanopyGraphDetail } from "../../src/services/canopyClient";
import type { ProjectService } from "../../src/services/projectService";
import type { Logger } from "../../src/output/logger";

function mockLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  } as unknown as Logger;
}

describe("parseSpecSections", () => {
  it("extracts XML canonical sections", () => {
    const sections = parseSpecSections(`
      <spec>
        <objective>Do the thing</objective>
        <constraints>Stay on branch</constraints>
        <guidelines></guidelines>
      </spec>
    `);
    expect(sections).toEqual([
      { id: "objective", title: "Objective", body: "Do the thing" },
      { id: "constraints", title: "Constraints", body: "Stay on branch" },
    ]);
  });

  it("falls back to markdown headings", () => {
    const sections = parseSpecSections(`# Goal\nShip it\n\n## Notes\nBe careful`);
    expect(sections.map((s) => s.id)).toEqual(["goal", "notes"]);
    expect(sections[0].body).toContain("Ship it");
  });
});

describe("mapEventLevel", () => {
  it("maps fail/pass/warn/info tones", () => {
    expect(mapEventLevel("node_failed", "Node failed")).toBe("error");
    expect(mapEventLevel("spec_completed", "Spec completed")).toBe("success");
    expect(mapEventLevel("graph_paused", "paused waiting")).toBe("warning");
    expect(mapEventLevel("hook_fired", "Hook fired")).toBe("info");
  });
});

describe("detectBackEdges", () => {
  it("isolates retries by ID and breaks remaining cycles deterministically", () => {
    const nodes = [{ id: "b" }, { id: "a" }];
    const edges = [
      { id: "1", from: "a", to: "b", condition: "pass" },
      { id: "2", from: "a", to: "b", condition: "fail" },
      { id: "3", from: "b", to: "a", condition: "always" },
      { id: "4", from: "b", to: "b", condition: "always" },
    ];
    const result = detectBackEdges(nodes, edges);
    expect(result.map(e => e.isBackEdge)).toEqual([false, true, true, true]);
    expect(detectBackEdges(nodes.reverse(), edges.reverse()).reverse()).toEqual(result);
  });

  it("marks fail conditions and cyclic edges as back-edges", () => {
    const edges = detectBackEdges(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [
        { id: "1", from: "a", to: "b", condition: "pass" },
        { id: "2", from: "b", to: "c", condition: "pass" },
        { id: "3", from: "c", to: "b", condition: "fail" },
      ],
    );
    expect(edges.find((e) => e.id === "3")?.isBackEdge).toBe(true);
    expect(edges.find((e) => e.id === "1")?.isBackEdge).toBeFalsy();
  });

  it("keeps a non-cyclic route edge forward", () => {
    const edges = detectBackEdges(
      [{ id: "router" }, { id: "design" }, { id: "join" }],
      [
        { id: "e-route", from: "router", to: "design", condition: "route", route: "design" },
        { id: "e-error", from: "design", to: "join", condition: "error" },
      ],
    );
    expect(edges.find((e) => e.id === "e-route")?.isBackEdge).toBeFalsy();
    expect(edges.find((e) => e.id === "e-error")?.isBackEdge).toBeFalsy();
  });

  it("may mark a cyclic route edge as a back edge", () => {
    const edges = detectBackEdges(
      [{ id: "a" }, { id: "b" }],
      [
        { id: "fwd", from: "a", to: "b", condition: "route", route: "go" },
        { id: "cyc", from: "b", to: "a", condition: "route", route: "back" },
      ],
    );
    expect(edges.find((e) => e.id === "fwd")?.isBackEdge).toBeFalsy();
    expect(edges.find((e) => e.id === "cyc")?.isBackEdge).toBe(true);
  });

  it("keeps forward quorum edges when Test sorts first beside fail retries", () => {
    const ranks = [
      ["Start"],
      ["Design 1", "Design 2"],
      ["Design"],
      ["UX 1", "UX 2"],
      ["UX"],
      ["Implement 1", "Implement 2"],
      ["Implement"],
      ["Test"],
      ["Package"],
      ["Install"],
    ];
    // Live export can list Test before its upstream members; DFS must not
    // treat fail retries as keeping Test on the active path for forward arcs.
    const ids = ["Test", ...ranks.flat().filter((id) => id !== "Test")];
    const edges = ranks.slice(1).flatMap((targets, i) =>
      ranks[i].flatMap((from) =>
        targets.map((to) => ({
          id: `${from}->${to}`,
          from,
          to,
          condition: "always",
        })),
      ),
    );
    for (const to of ranks[5]) {
      edges.push({
        id: `retry->${to}`,
        from: "Test",
        to,
        condition: "fail",
      });
    }
    const marked = detectBackEdges(
      ids.map((id) => ({ id })),
      edges,
    );
    expect(marked.filter((e) => e.isBackEdge).map((e) => e.id).sort()).toEqual([
      "retry->Implement 1",
      "retry->Implement 2",
    ]);
    expect(marked.find((e) => e.id === "Implement->Test")?.isBackEdge).toBe(false);
    expect(marked.find((e) => e.id === "Implement 2->Implement")?.isBackEdge).toBe(
      false,
    );
    const topology = buildGraphTopology(
      "project",
      {
        id: "g",
        name: "Feature to VSIX",
        status: "running",
        created_at: "",
        queue: { name: "q" },
        nodes: ids.map((id, position) => ({
          id,
          name: id,
          position,
          kind: "agent",
          config: {},
        })),
        edges: edges.map(({ id, from, to, condition }) => ({
          id,
          from_node: from,
          to_node: to,
          condition,
        })),
      },
      [],
      0,
    );
    expect(topology.edges.filter((e) => e.isBackEdge)).toHaveLength(2);
    expect(topology.edges.filter((e) => !e.isBackEdge)).toHaveLength(15);
  });
});

describe("buildGraphTopology", () => {
  it("merges latest runs into nodes and detects retry edges", () => {
    const graph: CanopyGraphDetail = {
      id: "g1",
      name: "demo",
      status: "completed",
      queue: { name: "q1" },
      created_at: "2026-12-11T00:00:00Z",
      nodes: [
        {
          id: "a",
          name: "Start",
          kind: "check",
          position: 1,
          config: { command: "true" },
        },
        {
          id: "b",
          name: "Dev",
          kind: "agent",
          position: 2,
          config: { model: "auto", platform: "cursor" },
          infra_config: { infra_retry_limit: { value: 2 } },
        },
      ],
      edges: [
        {
          id: "e1",
          from_node: "a",
          to_node: "b",
          condition: "always",
        },
        {
          id: "e2",
          from_node: "b",
          to_node: "a",
          condition: "fail",
        },
      ],
    };

    const topology = buildGraphTopology(
      "hash",
      graph,
      [
        {
          id: "r1",
          node_id: "b",
          node_name: "Dev",
          status: "pass",
          started_at: "2026-12-11T00:00:00Z",
          completed_at: "2026-12-11T00:01:00Z",
        },
      ],
      12,
    );

    expect(topology.nodeCount).toBe(2);
    expect(topology.edgeCount).toBe(2);
    expect(topology.runCount).toBe(12);
    expect(topology.nodes.find((n) => n.id === "b")?.retries).toBe(2);
    expect(topology.nodes.find((n) => n.id === "b")?.lastStatus).toBe("pass");
    expect(topology.edges.find((e) => e.id === "e2")?.isBackEdge).toBe(true);
    expect(topology.nodes.find((n) => n.id === "a")?.kind).toBe("check");
    expect(topology.nodes.find((n) => n.id === "b")?.kind).toBe("agent");
    expect(topology.nodes.every((n) => n.routes === undefined)).toBe(true);
    expect(topology.edges.every((e) => e.route === undefined)).toBe(true);
  });

  it("keeps router and join topology including route labels", () => {
    const topology = buildGraphTopology(
      "hash",
      {
        id: "g-router",
        name: "Router join",
        status: "idle",
        nodes: [
          {
            id: "router",
            name: "Choose",
            kind: "router",
            position: 1,
            config: { fanout: "one", decider: "agent" },
            routes: [{
              label: "design",
              edge_id: "e-design",
              to_node: "design",
              fallback: false,
              description: "Pick design",
            }],
          },
          {
            id: "design",
            name: "Design",
            kind: "agent",
            position: 2,
            config: { model: "auto", platform: "cursor" },
          },
          {
            id: "join",
            name: "Wait",
            kind: "join",
            position: 3,
            config: { policy: "all", fail_fast: true, output: "collect", min_pass: 1 },
          },
          {
            id: "gate",
            name: "Gate",
            kind: "gate",
            position: 4,
            config: {},
          },
          {
            id: "mystery",
            name: "Mystery",
            kind: "widget",
            position: 5,
            config: {},
          },
          {
            id: "ensemble",
            name: "Design (quorum)",
            kind: "quorum",
            position: 6,
            config: { policy: "all" },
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
          },
        ],
      },
      [],
      0,
    );

    expect(topology.nodes.find((n) => n.id === "router")?.kind).toBe("router");
    expect(topology.nodes.find((n) => n.id === "router")?.fanout).toBe("one");
    expect(topology.nodes.find((n) => n.id === "router")?.decider).toBe("agent");
    expect(topology.nodes.find((n) => n.id === "router")?.routes).toEqual([{
      label: "design",
      fallback: false,
      edgeId: "e-design",
      toNode: "design",
    }]);
    expect(topology.nodes.find((n) => n.id === "join")?.kind).toBe("join");
    expect(topology.nodes.find((n) => n.id === "join")?.policy).toBe("all");
    expect(topology.nodes.find((n) => n.id === "join")?.minPass).toBe(1);
    expect(topology.nodes.find((n) => n.id === "join")?.failFast).toBe(true);
    expect(topology.nodes.find((n) => n.id === "join")?.joinOutput).toBe("collect");
    expect(topology.nodes.find((n) => n.id === "gate")?.kind).toBe("gate");
    expect(topology.nodes.find((n) => n.id === "mystery")?.kind).toBe("other");
    expect(topology.nodes.find((n) => n.id === "ensemble")?.kind).toBe("quorum");
    expect(topology.nodes.find((n) => n.id === "ensemble")?.policy).toBeUndefined();
    expect(topology.edges.find((e) => e.id === "e-design")?.route).toBe("design");
    expect(topology.edges.find((e) => e.id === "e-error")?.route).toBeUndefined();
    expect(topology.edges.find((e) => e.id === "e-error")?.isBackEdge).toBeFalsy();
    expect(topology.nodes.find((n) => n.id === "design")?.model).toBe("auto");
    expect(topology.nodes.find((n) => n.id === "design")?.platform).toBe("cursor");
  });

  it("leaves join and router config undefined when types do not match", () => {
    const topology = buildGraphTopology(
      "hash",
      {
        id: "g-bad",
        name: "Bad config",
        status: "idle",
        nodes: [
          {
            id: "router",
            name: "Choose",
            kind: "router",
            config: { fanout: 1, decider: true },
          },
          {
            id: "join",
            name: "Wait",
            kind: "join",
            config: { policy: 1, min_pass: "1", fail_fast: "true", output: false },
          },
        ],
        edges: [],
      },
      [],
      0,
    );
    expect(topology.nodes[0].fanout).toBeUndefined();
    expect(topology.nodes[0].decider).toBeUndefined();
    expect(topology.nodes[1].policy).toBeUndefined();
    expect(topology.nodes[1].minPass).toBeUndefined();
    expect(topology.nodes[1].failFast).toBeUndefined();
    expect(topology.nodes[1].joinOutput).toBeUndefined();
  });

  it("copies Feature ensemble groups and keeps daemon nodeCount 17", () => {
    const names = [
      "Start", "Design [1]", "Design [2]", "Design (quorum)",
      "UX UI [1]", "UX UI [2]", "UX UI (quorum)",
      "Implement [1]", "Implement [2]", "Implement (quorum)",
      "Test", "Land", "Package", "Install",
      "Fix Package [1]", "Fix Package [2]", "Fix Package (quorum)",
    ];
    const topology = buildGraphTopology("hash", {
      id: "g",
      name: "Feature to VSIX",
      status: "idle",
      nodes: names.map((name, position) => ({
        id: name, name, position, kind: name.endsWith("(quorum)") ? "quorum" : "agent", config: {},
      })),
      edges: [
        { id: "s1", from_node: "Start", to_node: "Design [1]", condition: "pass" },
        { id: "s2", from_node: "Start", to_node: "Design [2]", condition: "pass" },
        { id: "d1", from_node: "Design [1]", to_node: "Design (quorum)", condition: "always" },
        { id: "d2", from_node: "Design [2]", to_node: "Design (quorum)", condition: "always" },
      ],
      ensembles: [{
        id: "197af196-1703-495d-b4a1-c89d19883a81",
        name: "Design",
        kind: "cascade",
        join_node_id: "Design (quorum)",
        members: [
          { node_id: "Design [1]", position: 0 },
          { node_id: "Design [2]", position: 1 },
        ],
      }],
    }, [], 0);
    expect(topology.nodeCount).toBe(17);
    expect(topology.groups).toEqual([{
      id: "197af196-1703-495d-b4a1-c89d19883a81",
      name: "Design",
      kind: "cascade",
      joinNodeId: "Design (quorum)",
      memberNodeIds: ["Design [1]", "Design [2]"],
    }]);
  });

  it("infers a Design group from quorum ensemble_id when ensembles are omitted", () => {
    const topology = buildGraphTopology("hash", {
      id: "g",
      name: "Feature to VSIX",
      status: "idle",
      nodes: [
        { id: "d1", name: "Design [1]", kind: "agent", position: 1, config: {} },
        { id: "d2", name: "Design [2]", kind: "agent", position: 2, config: {} },
        { id: "q", name: "Design (quorum)", kind: "quorum", position: 3, config: { ensemble_id: "ens-design" } },
      ],
      edges: [
        { id: "e1", from_node: "d1", to_node: "q", condition: "always" },
        { id: "e2", from_node: "d2", to_node: "q", condition: "always" },
      ],
    }, [], 0);
    expect(topology.groups).toEqual([{
      id: "ens-design",
      name: "Design",
      joinNodeId: "q",
      memberNodeIds: ["d1", "d2"],
    }]);
  });

  it("does not infer a group from [1] / [2] names alone", () => {
    const topology = buildGraphTopology("hash", {
      id: "g",
      name: "Named",
      status: "idle",
      nodes: [
        { id: "d1", name: "Design [1]", kind: "agent", position: 1, config: {} },
        { id: "d2", name: "Design [2]", kind: "agent", position: 2, config: {} },
      ],
      edges: [],
    }, [], 0);
    expect(topology.groups).toEqual([]);
  });
});

describe("ProjectWorkspaceService", () => {
  it("returns undefined when project is missing", async () => {
    const client = {} as CanopyClient;
    const projects = {
      getProject: vi.fn(() => undefined),
    } as unknown as ProjectService;
    const service = new ProjectWorkspaceService(client, projects, mockLogger(), { getOverview: vi.fn() } as never);
    expect(await service.getKnowledge("missing")).toBeUndefined();
    expect(await service.getSpecDetail("missing", "s1")).toBeUndefined();
  });

  it("loads knowledge with partial-failure resilience", async () => {
    const client = {
      getProjectContext: vi.fn(async () => ({
        activity: [],
        project_knowledge: [
          {
            id: "k1",
            title: "Fact",
            body: "Body",
            kind: "fact",
          },
        ],
      })),
    } as unknown as CanopyClient;
    const projects = {
      getProject: vi.fn(() => ({
        workdir_hash: "h1",
        path: "/tmp/p",
        name: "p",
      })),
    } as unknown as ProjectService;

    const service = new ProjectWorkspaceService(client, projects, mockLogger(), { getOverview: vi.fn() } as never);
    const knowledge = await service.getKnowledge("h1");
    expect(knowledge?.entries).toHaveLength(1);
    expect(knowledge?.entries[0].tags).toContain("fact");
  });

  it("assembles spec detail from get + notes", async () => {
    const client = {
      getSpec: vi.fn(async () => ({
        id: "s1",
        name: "Ship",
        status: "completed",
        code: "FEAT-1",
        scope: "svc",
        type: "feat",
        description: "<objective>Goal</objective><constraints>Stay</constraints>",
      })),
      getSpecNotes: vi.fn(async () => [
        {
          owner_name: "Designer",
          owner_kind: "node",
          body: "Plan written",
          updated_at: "2026-12-11T12:00:00Z",
        },
      ]),
      listGraphs: vi.fn(async () => []),
      listQueues: vi.fn(async () => []),
    } as unknown as CanopyClient;
    const projects = {
      getProject: vi.fn(() => ({
        workdir_hash: "h1",
        path: "/tmp/p",
        name: "p",
      })),
      trackedProjects: vi.fn(() => [{ workdir_hash: "h1", path: "/tmp/p" }]),
    } as unknown as ProjectService;

    const service = new ProjectWorkspaceService(client, projects, mockLogger(), {
      getOverview: vi.fn(),
      queuePrefs: () => ({ optedIn: [], hidden: [] }),
    } as never);
    const detail = await service.getSpecDetail("h1", "s1");
    expect(detail?.code).toBe("FEAT-1");
    expect(detail?.sections).toHaveLength(2);
    expect(detail?.notes).toHaveLength(1);
    expect(detail?.notes[0].author).toBe("Designer");
  });

  describe("getEvents latest-100 newest-first", () => {
    const graph = { id: "g1", name: "Feature to VSIX", status: "idle" };
    const projects = {
      getProject: vi.fn(() => ({
        workdir_hash: "h1",
        path: "/tmp/p",
        name: "p",
      })),
    } as unknown as ProjectService;

    function eventRows(from: number, to: number) {
      const events = [];
      for (let id = from; id <= to; id += 1) {
        events.push({
          id,
          kind: "info",
          message: `event ${id}`,
          created_at: `2026-12-18T00:00:${String(id % 60).padStart(2, "0")}Z`,
        });
      }
      return events;
    }

    function serviceWithEvents(
      listGraphEvents: CanopyClient["listGraphEvents"],
    ) {
      return new ProjectWorkspaceService(
        {
          listGraphs: vi.fn(async () => [graph]),
          listGraphEvents,
        } as unknown as CanopyClient,
        projects,
        mockLogger(),
        { getOverview: vi.fn() } as never,
      );
    }

    it("pages past 100 and returns the newest 100 newest-first", async () => {
      const listGraphEvents = vi.fn(async (_graphId, options?: { sinceId?: number }) => {
        const since = options?.sinceId ?? 0;
        if (since === 0) {
          return { graph_id: "g1", events: eventRows(1, 100), next_since_id: 100 };
        }
        if (since === 100) {
          return { graph_id: "g1", events: eventRows(101, 200), next_since_id: 200 };
        }
        if (since === 200) {
          return { graph_id: "g1", events: eventRows(201, 250), next_since_id: 250 };
        }
        return { graph_id: "g1", events: [] };
      });

      const snapshot = await serviceWithEvents(listGraphEvents).getEvents("h1");
      expect(snapshot?.events).toHaveLength(100);
      expect(snapshot?.events[0].id).toBe("250");
      expect(snapshot?.events[99].id).toBe("151");
      expect(listGraphEvents).toHaveBeenCalledTimes(3);
      expect(listGraphEvents).toHaveBeenNthCalledWith(1, "g1", {
        limit: 100,
        sinceId: undefined,
        includePayload: true,
      });
      expect(listGraphEvents).toHaveBeenNthCalledWith(2, "g1", {
        limit: 100,
        sinceId: 100,
        includePayload: true,
      });
      expect(listGraphEvents).toHaveBeenNthCalledWith(3, "g1", {
        limit: 100,
        sinceId: 200,
        includePayload: true,
      });
    });

    it("reverses a single full page and stops on empty follow-up", async () => {
      const listGraphEvents = vi
        .fn()
        .mockResolvedValueOnce({
          graph_id: "g1",
          events: eventRows(1, 100),
          next_since_id: 100,
        })
        .mockResolvedValueOnce({ graph_id: "g1", events: [] });

      const snapshot = await serviceWithEvents(listGraphEvents).getEvents("h1");
      expect(snapshot?.events).toHaveLength(100);
      expect(snapshot?.events[0].id).toBe("100");
      expect(snapshot?.events[99].id).toBe("1");
      expect(listGraphEvents).toHaveBeenCalledTimes(2);
    });

    it("returns all events newest-first when fewer than 100", async () => {
      const listGraphEvents = vi.fn(async () => ({
        graph_id: "g1",
        events: eventRows(1, 7),
        next_since_id: 7,
      }));

      const snapshot = await serviceWithEvents(listGraphEvents).getEvents("h1");
      expect(snapshot?.events.map((e) => e.id)).toEqual([
        "7",
        "6",
        "5",
        "4",
        "3",
        "2",
        "1",
      ]);
      expect(listGraphEvents).toHaveBeenCalledTimes(1);
    });

    it("returns an empty snapshot when the graph has no events", async () => {
      const listGraphEvents = vi.fn(async () => ({
        graph_id: "g1",
        events: [],
      }));

      const snapshot = await serviceWithEvents(listGraphEvents).getEvents("h1");
      expect(snapshot?.events).toEqual([]);
      expect(listGraphEvents).toHaveBeenCalledTimes(1);
    });

    it("stops when next_since_id is missing on a full page", async () => {
      const listGraphEvents = vi.fn(async () => ({
        graph_id: "g1",
        events: eventRows(1, 100),
      }));

      const snapshot = await serviceWithEvents(listGraphEvents).getEvents("h1");
      expect(snapshot?.events).toHaveLength(100);
      expect(snapshot?.events[0].id).toBe("100");
      expect(listGraphEvents).toHaveBeenCalledTimes(1);
    });

    it("stops when next_since_id does not advance", async () => {
      const listGraphEvents = vi
        .fn()
        .mockResolvedValueOnce({
          graph_id: "g1",
          events: eventRows(1, 100),
          next_since_id: 100,
        })
        .mockResolvedValueOnce({
          graph_id: "g1",
          events: eventRows(101, 200),
          next_since_id: 100,
        });

      const snapshot = await serviceWithEvents(listGraphEvents).getEvents("h1");
      expect(snapshot?.events).toHaveLength(100);
      expect(snapshot?.events[0].id).toBe("200");
      expect(snapshot?.events[99].id).toBe("101");
      expect(listGraphEvents).toHaveBeenCalledTimes(2);
    });

    it("honors the page safety cap and returns the newest window scanned", async () => {
      const listGraphEvents = vi.fn(async (_graphId, options?: { sinceId?: number }) => {
        const since = options?.sinceId ?? 0;
        const from = since + 1;
        const to = since + 100;
        return {
          graph_id: "g1",
          events: eventRows(from, to),
          next_since_id: to,
        };
      });

      const snapshot = await serviceWithEvents(listGraphEvents).getEvents("h1");
      expect(listGraphEvents).toHaveBeenCalledTimes(500);
      expect(snapshot?.events).toHaveLength(100);
      expect(snapshot?.events[0].id).toBe("50000");
      expect(snapshot?.events[99].id).toBe("49901");
    });
  });
});

it("distinguishes empty context from failure and retries full knowledge", async () => {
  const getProjectContext = vi.fn()
    .mockResolvedValueOnce({ project_knowledge: [] })
    .mockRejectedValueOnce(new Error("private daemon response"))
    .mockResolvedValueOnce({ project_knowledge: [
      { id: "abcd1234", title: "Project conventions", body: "Saved" },
    ] });
  const service = new ProjectWorkspaceService(
    { getProjectContext } as unknown as CanopyClient,
    { getProject: (workdir_hash: string) => ({ workdir_hash }) } as unknown as ProjectService,
    mockLogger(),
    { getOverview: vi.fn() } as never,
  );
  const empty = await service.getKnowledge("a1b2c3d4");
  expect(empty?.entries).toEqual([]);
  expect(empty?.error).toBeUndefined();
  const failed = await service.getKnowledge("a1b2c3d4");
  expect(failed?.error).toBeTruthy();
  expect(failed?.error).not.toContain("private");
  const saved = await service.getKnowledge("a1b2c3d4");
  expect(saved?.entries[0].title).toBe("Project conventions");
  expect(saved?.error).toBeUndefined();
  expect(getProjectContext).toHaveBeenLastCalledWith("a1b2c3d4", "full");
});

describe("FIX-38 settleGraphApproval", () => {
  function setup(listed?: { id: string; archived?: boolean; workdir?: string; queue?: { id: string } }) {
    const listGraphs = vi.fn().mockResolvedValue(listed ? [listed] : []);
    const getGraph = vi.fn().mockResolvedValue({
      id: listed?.id ?? "g", name: "Build", status: "awaiting_approval",
      workdir: listed?.workdir ?? "/p",
    });
    const graphControlApprove = vi.fn().mockResolvedValue(undefined);
    const graphControlReject = vi.fn().mockResolvedValue(undefined);
    const refreshAfterWrite = vi.fn().mockResolvedValue(undefined);
    const service = new ProjectWorkspaceService(
      { listGraphs, getGraph, graphControlApprove, graphControlReject } as never,
      { getProject: () => ({ path: "/p" }), refreshAfterWrite } as never,
      mockLogger(),
      { getOverview: vi.fn() } as never,
    );
    return { service, listGraphs, getGraph, graphControlApprove, graphControlReject };
  }

  it("approves an owned graph and omits a blank comment", async () => {
    const { service, graphControlApprove } = setup({ id: "g", workdir: "/p", queue: { id: "q-approve" } });
    await service.settleGraphApproval("p", { graphId: "g", decision: "approve", comment: "  " });
    expect(graphControlApprove).toHaveBeenCalledWith("g", undefined);
  });

  it("rejects an owned graph with a trimmed comment", async () => {
    const { service, graphControlReject } = setup({ id: "g", workdir: "/p" });
    await service.settleGraphApproval("p", { graphId: "g", decision: "reject", comment: "no" });
    expect(graphControlReject).toHaveBeenCalledWith("g", "no");
  });

  it("refuses a graph that the project does not own", async () => {
    const { service, graphControlApprove, graphControlReject } = setup();
    await expect(service.settleGraphApproval("p", { graphId: "other", decision: "approve" }))
      .rejects.toThrow("Graph unavailable. Refresh and try again.");
    expect(graphControlApprove).not.toHaveBeenCalled();
    expect(graphControlReject).not.toHaveBeenCalled();
  });
});

it("revalidates registration, ownership, snapshot and panel before deleting", async () => {
  const hash = "a1b2c3d4";
  const node = { id: "abcd1234", title: "Project conventions", body: "Saved" };
  const getProjectContext = vi.fn().mockResolvedValue({ project_knowledge: [node] });
  const deleteKnowledgeEntry = vi.fn();
  const getProject = vi.fn().mockReturnValue({ workdir_hash: hash });
  const service = new ProjectWorkspaceService(
    { getProjectContext, deleteKnowledgeEntry } as never, { getProject } as never, mockLogger(),
    { getOverview: vi.fn() } as never,
  );
  const entry = (await service.getKnowledge(hash))!.entries[0];
  const remove = (live = true) => service.removeKnowledgeEntry(hash, entry, () => live);
  getProject.mockReturnValueOnce(undefined).mockReturnValueOnce({ workdir_hash: "h1" });
  expect(await remove()).toBe(false);
  expect(await remove()).toBe(false);
  getProjectContext.mockRejectedValueOnce(new Error("offline"));
  await expect(remove()).rejects.toThrow("Could not read");
  for (const project_knowledge of [[], [{ ...node, title: "Changed" }], [{ ...node, project_hash: "h1" }]]) {
    getProjectContext.mockResolvedValueOnce({ project_knowledge });
    expect(await remove()).toBe(false);
  }
  expect(await remove(false)).toBe(false);
  expect(deleteKnowledgeEntry).not.toHaveBeenCalled();
  expect(await remove()).toBe(true);
  expect(deleteKnowledgeEntry).toHaveBeenCalledWith(hash, node.id);
});
