import { describe, expect, it, vi, beforeEach } from "vitest";
import { ProjectService, countsForProject } from "../../src/services/projectService";
import type { Logger } from "../../src/output/logger";
import type { CanopyClient } from "../../src/services/canopyClient";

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

describe("ProjectService", () => {
  let client: CanopyClient;
  let service: ProjectService;

  beforeEach(async () => {
    client = {
      status: vi.fn(async () => ({
        connected: true,
        raw: "ok",
        version: "3.2.3",
        port: 7755,
      })),
      listProjects: vi.fn(async () => [
        {
          name: "alpha",
          path: "/tmp/alpha",
          workdir_hash: "aaa",
          description: null,
          tags: null,
        },
        {
          name: "bravo-csc",
          path: "/tmp/bravo",
          workdir_hash: "bbb",
          description: null,
          tags: null,
        },
      ]),
      searchProjects: vi.fn(async () => {
        throw new Error("searchProjects must not list the registry");
      }),
      listAllSpecs: vi.fn(async () => [
        { id: "1", name: "a", status: "running", workdir: "/tmp/alpha" },
        { id: "2", name: "b", status: "pending", workdir: "/tmp/alpha" },
        { id: "3", name: "c", status: "completed", workdir: "/tmp/alpha" },
        {
          id: "4",
          name: "d",
          status: "completed",
          workdir: null,
          graph_id: "g-alpha",
        },
        { id: "5", name: "e", status: "completed", workdir: "/tmp/bravo" },
      ]),
      listGraphs: vi.fn(async () => [
        {
          id: "g-alpha",
          name: "alpha-graph",
          status: "completed",
          workdir: "/tmp/alpha",
        },
      ]),
      registerProject: vi.fn(),
      unregisterProject: vi.fn(),
      resetSession: vi.fn(),
    } as unknown as CanopyClient;

    service = new ProjectService(mockLogger(), client, 60_000);
    await service.refresh();
  });

  it("timestamps only completed successful pulls, including recovery", async () => {
    const fresh = new ProjectService(mockLogger(), client, 60_000);
    const states: boolean[] = [];
    fresh.onRefreshStateChanged(() => states.push(fresh.isRefreshing()));
    vi.mocked(client.status).mockResolvedValueOnce({ connected: false });
    await fresh.refresh();
    expect(fresh.getLastSuccessfulRefreshAt()).toBeUndefined();

    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      const pull = fresh.refresh();
      expect(fresh.getLastSuccessfulRefreshAt()).toBeUndefined();
      clock.mockReturnValue(200);
      await Promise.all([pull, fresh.refresh()]);
      expect(states).toEqual([true, false, true, false]);
      expect(fresh.getLastSuccessfulRefreshAt()).toBe(200);
      clock.mockReturnValue(300);
      vi.mocked(client.listGraphs).mockRejectedValueOnce(new Error("read failed"));
      await fresh.refresh();
      expect(fresh.getLastSuccessfulRefreshAt()).toBe(200);
      vi.mocked(client.status).mockResolvedValueOnce({ connected: false });
      await fresh.refresh();
      expect(fresh.getLastSuccessfulRefreshAt()).toBe(200);
      await fresh.refreshAfterWrite();
      expect(fresh.getLastSuccessfulRefreshAt()).toBe(300);
    } finally {
      clock.mockRestore();
    }
  });

  it("aggregates direct and graph-linked specs per project", () => {
    const alpha = service.getProject("aaa");
    expect(alpha?.counts).toEqual({
      active: 1,
      queued: 1,
      done: 2,
      failed: 0,
      skipped: 0,
      total: 4,
    });
    expect(service.getItem("aaa")?.description).toBe("1 / 1 / 2");
  });

  it("serializes writes behind a stale poll and publishes counts before resolving", async () => {
    const releases: Array<() => void> = [];
    vi.mocked(client.listAllSpecs).mockImplementation(() => new Promise(resolve => {
      const queued = releases.length;
      releases.push(() => resolve(Array.from({ length: queued }, (_, i) => ({
        id: String(i), name: "spec", status: "pending", workdir: "/tmp/alpha",
      }))));
    }));
    const poll = service.refresh();
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    const counts = () => service.getProject("aaa")?.counts.queued;
    const first = service.refreshAfterWrite().then(counts);
    const second = service.refreshAfterWrite().then(counts);
    const reader = service.refresh();
    expect(client.status).toHaveBeenCalledTimes(2); // setup + poll
    releases[0]();
    await Promise.all([poll, reader]);
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(counts()).toBe(0);
    const third = service.refreshAfterWrite().then(counts);
    expect(client.status).toHaveBeenCalledTimes(3);
    releases[1]();
    expect(await Promise.all([first, second])).toEqual([1, 1]);
    await vi.waitFor(() => expect(releases).toHaveLength(3));
    releases[2]();
    expect(await third).toBe(2);
    expect(client.status).toHaveBeenCalledTimes(4);
  });

  it("filters by name", () => {
    service.setFilter("csc");
    expect(service.getProjects().map((p) => p.name)).toEqual(["bravo-csc"]);
  });

  it("refresh uses listProjects, not searchProjects", async () => {
    expect(client.listProjects).toHaveBeenCalled();
    expect(client.searchProjects).not.toHaveBeenCalled();
    expect(service.getConnection()).toBe("connected");
    expect(service.getProject("aaa")).toBeDefined();
  });

  it("keeps the daemon connected when listProjects fails after a successful status", async () => {
    const lastAt = service.getLastSuccessfulRefreshAt();
    expect(lastAt).toEqual(expect.any(Number));
    expect(service.getProject("aaa")?.name).toBe("alpha");

    vi.mocked(client.listProjects).mockRejectedValueOnce(new Error("query missing"));
    await service.refresh();

    expect(service.getConnection()).toBe("connected");
    expect(service.getRefreshError()).toBe("query missing");
    expect(service.getConnectionError()).toBeUndefined();
    expect(service.getProject("aaa")?.name).toBe("alpha");
    expect(client.resetSession).not.toHaveBeenCalled();
    expect(service.getLastSuccessfulRefreshAt()).toBe(lastAt);

    await service.refresh();
    expect(service.getConnection()).toBe("connected");
    expect(service.getRefreshError()).toBeUndefined();
    expect(service.getProject("aaa")?.name).toBe("alpha");
    expect(service.getLastSuccessfulRefreshAt()).toEqual(expect.any(Number));
  });
});

describe("ProjectService addProject", () => {
  it("invokes afterAdd with the registered hash after a successful add", async () => {
    const client = {
      status: vi.fn(async () => ({ connected: true, raw: "ok", version: "3.2.3", port: 7755 })),
      listProjects: vi.fn(async () => [{
        name: "scratch", path: "/tmp/scratch", workdir_hash: "ccc", description: null, tags: null,
      }]),
      listAllSpecs: vi.fn(async () => []),
      listGraphs: vi.fn(async () => []),
      registerProject: vi.fn(async () => ({
        name: "scratch", path: "/tmp/scratch", workdir_hash: "ccc", description: null, tags: null,
      })),
      unregisterProject: vi.fn(),
      resetSession: vi.fn(),
    } as unknown as CanopyClient;
    const service = new ProjectService(mockLogger(), client, 60_000);
    const afterAdd = vi.fn(async () => undefined);
    service.setAfterAdd(afterAdd);
    const project = await service.addProject("/tmp/scratch");
    expect(project.workdir_hash).toBe("ccc");
    expect(afterAdd).toHaveBeenCalledOnce();
    expect(afterAdd).toHaveBeenCalledWith("ccc");
  });

  it("does not call afterAdd when register fails", async () => {
    const client = {
      status: vi.fn(async () => ({ connected: true, raw: "ok" })),
      listProjects: vi.fn(async () => []),
      listAllSpecs: vi.fn(async () => []),
      listGraphs: vi.fn(async () => []),
      registerProject: vi.fn(async () => { throw new Error("register refused"); }),
      unregisterProject: vi.fn(),
      resetSession: vi.fn(),
    } as unknown as CanopyClient;
    const service = new ProjectService(mockLogger(), client, 60_000);
    const afterAdd = vi.fn(async () => undefined);
    service.setAfterAdd(afterAdd);
    await expect(service.addProject("/tmp/scratch")).rejects.toThrow("register refused");
    expect(afterAdd).not.toHaveBeenCalled();
  });

  it("still returns the project when afterAdd throws", async () => {
    const client = {
      status: vi.fn(async () => ({ connected: true, raw: "ok", version: "3.2.3", port: 7755 })),
      listProjects: vi.fn(async () => [{
        name: "scratch", path: "/tmp/scratch", workdir_hash: "ccc", description: null, tags: null,
      }]),
      listAllSpecs: vi.fn(async () => []),
      listGraphs: vi.fn(async () => []),
      registerProject: vi.fn(async () => ({
        name: "scratch", path: "/tmp/scratch", workdir_hash: "ccc", description: null, tags: null,
      })),
      unregisterProject: vi.fn(),
      resetSession: vi.fn(),
    } as unknown as CanopyClient;
    const service = new ProjectService(mockLogger(), client, 60_000);
    service.setAfterAdd(async () => { throw new Error("ensure failed"); });
    await expect(service.addProject("/tmp/scratch")).resolves.toMatchObject({ workdir_hash: "ccc" });
  });
});

describe("countsForProject", () => {
  it("includes specs linked only by graph id", () => {
    const counts = countsForProject(
      {
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
      },
      [
        {
          id: "1",
          name: "linked",
          status: "running",
          workdir: null,
          graph_id: "g1",
        },
      ],
      [
        {
          id: "g1",
          name: "graph",
          status: "running",
          workdir: "/tmp/alpha",
        },
      ],
    );
    expect(counts.active).toBe(1);
    expect(counts.total).toBe(1);
  });
});
