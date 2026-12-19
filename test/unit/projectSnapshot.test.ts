import { describe, expect, it, vi } from "vitest";
import { buildProjectSnapshotText } from "../../src/skills/projectSnapshot";
import type { ProjectOverviewService } from "../../src/services/projectOverviewService";
import type { ProjectService } from "../../src/services/projectService";

function projects(overrides: Partial<ProjectService> = {}): ProjectService {
  return {
    getConnection: vi.fn((): "connected" => "connected"),
    getConnectionError: vi.fn(() => undefined),
    getRefreshError: vi.fn(() => undefined),
    getFilter: vi.fn(() => ""),
    getProjects: vi.fn(() => [
      {
        name: "alpha",
        path: "/tmp/alpha",
        workdir_hash: "aaa",
        counts: { active: 1, queued: 0, done: 0, failed: 0, skipped: 0, total: 1 },
      },
    ]),
    ...overrides,
  } as unknown as ProjectService;
}

describe("buildProjectSnapshotText", () => {
  it("keeps the daemon connected and reports a refresh error without Daemon offline", async () => {
    const text = await buildProjectSnapshotText(
      projects({ getRefreshError: vi.fn(() => "query missing") }),
      { getOverview: vi.fn() } as unknown as ProjectOverviewService,
    );
    expect(text).toContain("connected (refresh:");
    expect(text).toContain("query missing");
    expect(text).not.toContain("Daemon offline");
    expect(text).not.toMatch(/Daemon: disconnected/);
  });

  it("reports disconnected when the daemon status call failed", async () => {
    const text = await buildProjectSnapshotText(
      projects({
        getConnection: vi.fn((): "disconnected" => "disconnected"),
        getConnectionError: vi.fn(() => "ECONNREFUSED"),
        getProjects: vi.fn(() => []),
      }),
      { getOverview: vi.fn() } as unknown as ProjectOverviewService,
    );
    expect(text).toContain("- Daemon: disconnected (ECONNREFUSED)");
  });
});
