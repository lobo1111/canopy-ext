import { describe, expect, it, vi } from "vitest";
import type { CanopyGraphRecord } from "../../src/services/canopyClient";
import {
  ItemLifecycleNotifier,
  resolveVisibleQueues,
} from "../../src/services/itemLifecycleNotifier";

function graph(
  partial: Partial<CanopyGraphRecord> & Pick<CanopyGraphRecord, "id">,
): CanopyGraphRecord {
  return {
    name: partial.name ?? partial.id,
    status: partial.status ?? "running",
    blocked: partial.blocked ?? false,
    blocker: partial.blocker ?? null,
    current_node: partial.current_node ?? null,
    current_spec: partial.current_spec ?? null,
    workdir: partial.workdir ?? "/proj",
    archived: partial.archived ?? false,
    queue: partial.queue ?? { id: "q1", name: "Main" },
    ...partial,
  };
}

function setup(opts?: {
  connection?: "connected" | "disconnected";
  autoInvestigate?: boolean;
  graphs?: CanopyGraphRecord[];
  queues?: { id: string; name: string }[];
  specs?: {
    id: string;
    name: string;
    status: string;
    code?: string | null;
    workdir?: string | null;
  }[];
  membersByQueue?: Record<string, { id: string; name: string; status: string }[]>;
  prefs?: { optedIn: string[]; hidden: string[] };
}) {
  const listeners = new Set<() => void>();
  const listGraphs = vi.fn(async () => opts?.graphs ?? []);
  const listQueues = vi.fn(
    async () => opts?.queues ?? [{ id: "q1", name: "Main" }],
  );
  const listAllSpecs = vi.fn(async () =>
    (opts?.specs ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      status: s.status,
      code: s.code ?? null,
      workdir: s.workdir ?? "/proj",
      graph_id: null,
    })),
  );
  const listQueueMembers = vi.fn(async (queueId: string) => {
    const rows = opts?.membersByQueue?.[queueId];
    if (!rows) throw new Error(`no members for ${queueId}`);
    return rows;
  });
  const notify = { info: vi.fn(), warn: vi.fn() };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  const tracked = [
    { workdir_hash: "hash", path: "/proj", name: "Proj" },
  ];

  const notifier = new ItemLifecycleNotifier({
    projects: {
      getConnection: () => opts?.connection ?? ("connected" as const),
      trackedProjects: () => tracked,
      onChanged: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    client: { listGraphs, listQueues, listAllSpecs, listQueueMembers },
    getQueuePrefs: () => opts?.prefs ?? { optedIn: ["q1"], hidden: [] },
    isAutoInvestigateEnabled: () => opts?.autoInvestigate ?? true,
    notify,
    logger,
  });

  return {
    notifier,
    listGraphs,
    listQueues,
    listAllSpecs,
    listQueueMembers,
    notify,
    logger,
    tracked,
    emitChanged: () => {
      for (const listener of listeners) listener();
    },
  };
}

describe("ItemLifecycleNotifier", () => {
  it("seed tick: no notify", async () => {
    const ctx = setup({
      graphs: [graph({ id: "g1", blocked: true })],
      specs: [
        { id: "s1", name: "Spec", status: "running", code: "FEAT-69" },
      ],
      membersByQueue: {
        q1: [{ id: "s1", name: "Spec", status: "running" }],
      },
    });
    await ctx.notifier.pollOnce();
    expect(ctx.notify.info).not.toHaveBeenCalled();
    expect(ctx.notify.warn).not.toHaveBeenCalled();
    ctx.notifier.dispose();
  });

  it("calls notify.info/warn with Working / Blocked / Done prefixes", async () => {
    const members = {
      q1: [{ id: "s1", name: "Spec", status: "pending" }],
    };
    const specs = [
      { id: "s1", name: "Spec", status: "pending", code: "FEAT-69" },
    ];
    const graphs = [
      graph({ id: "g1", blocked: false, status: "idle", queue: { id: "q1", name: "Main" } }),
    ];
    const ctx = setup({
      autoInvestigate: false,
      graphs,
      specs,
      membersByQueue: members,
    });

    await ctx.notifier.pollOnce(); // seed

    members.q1 = [{ id: "s1", name: "Spec", status: "running" }];
    specs[0].status = "running";
    graphs[0] = graph({
      id: "g1",
      blocked: false,
      status: "running",
      queue: { id: "q1", name: "Main" },
    });
    await ctx.notifier.pollOnce();
    expect(ctx.notify.info).toHaveBeenCalledWith("Working: FEAT-69 Spec");

    graphs[0] = graph({
      id: "g1",
      blocked: true,
      status: "running",
      queue: { id: "q1", name: "Main" },
    });
    await ctx.notifier.pollOnce();
    expect(ctx.notify.warn).toHaveBeenCalledWith("Blocked: FEAT-69 Spec");

    members.q1 = [{ id: "s1", name: "Spec", status: "completed" }];
    specs[0].status = "completed";
    graphs[0] = graph({
      id: "g1",
      blocked: false,
      status: "completed",
      queue: { id: "q1", name: "Main" },
    });
    await ctx.notifier.pollOnce();
    expect(ctx.notify.info).toHaveBeenCalledWith("Done: FEAT-69 Spec");
    ctx.notifier.dispose();
  });

  it("setting on + graph rising blocked → no lifecycle Blocked warn", async () => {
    const members = {
      q1: [{ id: "s1", name: "Spec", status: "running" }],
    };
    const graphs = [
      graph({
        id: "g1",
        blocked: false,
        status: "running",
        current_spec: "s1",
        queue: { id: "q1", name: "Main" },
      }),
    ];
    const ctx = setup({
      autoInvestigate: true,
      graphs,
      specs: [{ id: "s1", name: "Spec", status: "running", code: "FEAT-69" }],
      membersByQueue: members,
    });
    await ctx.notifier.pollOnce();
    graphs[0] = graph({
      id: "g1",
      blocked: true,
      status: "running",
      current_spec: "s1",
      queue: { id: "q1", name: "Main" },
    });
    await ctx.notifier.pollOnce();
    expect(
      ctx.notify.warn.mock.calls.some((c) =>
        String(c[0]).startsWith("Blocked:"),
      ),
    ).toBe(false);
    ctx.notifier.dispose();
  });

  it("setting off → lifecycle Blocked warn fires", async () => {
    const graphs = [
      graph({
        id: "g1",
        blocked: false,
        status: "running",
        queue: { id: "q1", name: "Main" },
      }),
    ];
    const ctx = setup({
      autoInvestigate: false,
      graphs,
      specs: [{ id: "s1", name: "Spec", status: "running" }],
      membersByQueue: {
        q1: [{ id: "s1", name: "Spec", status: "running" }],
      },
    });
    await ctx.notifier.pollOnce();
    graphs[0] = graph({
      id: "g1",
      blocked: true,
      status: "running",
      queue: { id: "q1", name: "Main" },
    });
    await ctx.notifier.pollOnce();
    expect(ctx.notify.warn).toHaveBeenCalledWith("Blocked: Spec");
    ctx.notifier.dispose();
  });

  it("disconnected → no scan side effects; uses trackedProjects universe", async () => {
    const listGraphs = vi.fn(async () => []);
    const listeners = new Set<() => void>();
    const trackedProjects = vi.fn(() => [
      { workdir_hash: "hash", path: "/proj", name: "Proj" },
      { workdir_hash: "other", path: "/other", name: "Other" },
    ]);
    const notifier = new ItemLifecycleNotifier({
      projects: {
        getConnection: () => "disconnected" as const,
        trackedProjects,
        onChanged: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      client: {
        listGraphs,
        listQueues: vi.fn(async () => []),
        listAllSpecs: vi.fn(async () => []),
        listQueueMembers: vi.fn(async () => []),
      },
      getQueuePrefs: () => ({ optedIn: [], hidden: [] }),
      isAutoInvestigateEnabled: () => true,
      notify: { info: vi.fn(), warn: vi.fn() },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    });
    await notifier.pollOnce();
    expect(listGraphs).not.toHaveBeenCalled();
    expect(trackedProjects).not.toHaveBeenCalled();
    notifier.dispose();

    // Connected path scans all tracked projects (not panel-only).
    const connected = setup({
      graphs: [],
      queues: [],
      prefs: { optedIn: [], hidden: [] },
    });
    await connected.notifier.pollOnce();
    expect(connected.listGraphs).toHaveBeenCalled();
    connected.notifier.dispose();
  });
});

describe("resolveVisibleQueues", () => {
  it("does not add a foreign same-named queue to this project's visible set by name alone", () => {
    const graphs = [
      graph({
        id: "ga",
        name: "Feature to VSIX",
        workdir: "/proj",
        queue: { id: "qa", name: "Alpha" },
      }),
      graph({
        id: "gb",
        name: "Feature to VSIX",
        workdir: "/other",
        queue: { id: "qb", name: "Feature to VSIX" },
      }),
    ];
    const queues = [
      { id: "qa", name: "Alpha" },
      { id: "qb", name: "Feature to VSIX" },
    ];
    const visible = resolveVisibleQueues(
      graphs,
      queues,
      { optedIn: [], hidden: [] },
      "/proj",
      {
        projectHash: "hash",
        projectPath: "/proj",
        queues,
        allGraphs: graphs,
        scopedGraphIds: new Set(["ga"]),
        tracked: [
          { workdir_hash: "hash", path: "/proj" },
          { workdir_hash: "other", path: "/other" },
        ],
        optedInFor: (hash) => hash === "other" ? ["qb"] : [],
        hiddenFor: () => [],
      },
    );
    expect([...visible.visibleQueueIds]).toEqual(["qa"]);
    expect(visible.visibleQueueIds.has("qb")).toBe(false);
  });

  it("includes a usable mismatched bind while the graph is busy", () => {
    const graphs = [
      graph({
        id: "ga",
        name: "Homelab Spec Loop",
        status: "running",
        workdir: "/proj",
        queue: { id: "qa", name: "Homelab specs" },
      }),
    ];
    const queues = [
      { id: "qa", name: "Homelab specs" },
      { id: "leftover", name: "Homelab Spec Loop" },
    ];
    const visible = resolveVisibleQueues(
      graphs,
      queues,
      { optedIn: ["leftover"], hidden: [] },
      "/proj",
      {
        projectHash: "hash",
        projectPath: "/proj",
        queues,
        allGraphs: graphs,
        scopedGraphIds: new Set(["ga"]),
        tracked: [{ workdir_hash: "hash", path: "/proj" }],
        optedInFor: () => ["leftover"],
        hiddenFor: () => [],
      },
    );
    expect(visible.visibleQueueIds.has("qa")).toBe(true);
    expect(visible.visibleQueueIds.has("leftover")).toBe(true);
    expect(visible.lifecycleGraphs[0].queueId).toBe("qa");
  });
});
