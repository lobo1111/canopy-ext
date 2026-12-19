import { describe, expect, it, vi } from "vitest";
import type { ProjectService } from "../../src/services/projectService";

vi.mock("vscode", () => ({
  EventEmitter: class {
    event = vi.fn();
    fire = vi.fn();
    dispose = vi.fn();
  },
  TreeItem: class {
    label: unknown;
    constructor(label: unknown) {
      this.label = label;
    }
  },
  TreeItemCollapsibleState: { None: 0 },
  ThemeIcon: class {
    constructor(public readonly id: string) {}
  },
  Uri: { file: (value: string) => value },
  MarkdownString: class {
    constructor(public readonly value: string) {}
  },
}));

function project(name: string, hash: string) {
  return {
    name,
    path: `/tmp/${name}`,
    workdir_hash: hash,
    description: null,
    tags: null,
    counts: { active: 0, queued: 0, done: 0, failed: 0, skipped: 0, total: 0 },
  };
}

function service(overrides: Partial<ProjectService> & Record<string, unknown> = {}) {
  return {
    onChanged: vi.fn(() => () => undefined),
    onConnectionChanged: vi.fn(() => () => undefined),
    getFilter: vi.fn(() => ""),
    getConnection: vi.fn((): "connected" => "connected"),
    getConnectionError: vi.fn(() => undefined),
    getRefreshError: vi.fn(() => undefined),
    getProjects: vi.fn(() => [project("alpha", "aaa")]),
    getProject: vi.fn(),
    ...overrides,
  } as unknown as ProjectService;
}

describe("CanopyTreeDataProvider refresh errors", () => {
  it("shows the raw refresh error after the filter and keeps last project rows", async () => {
    const { CanopyTreeDataProvider } = await import("../../src/views/tree/canopyTreeDataProvider");
    const provider = new CanopyTreeDataProvider(
      service({
        getRefreshError: vi.fn(() => "query missing"),
        getProjects: vi.fn(() => [project("alpha", "aaa")]),
      }),
    );

    const rows = await provider.getChildren();
    const labels = rows.map((row) => String(row.label));
    expect(labels[0]).toContain("Filter");
    expect(labels).toContain("query missing");
    expect(labels).toContain("alpha");
    expect(labels.join("\n")).not.toContain("Daemon offline");
    expect(rows[1].id).toBe("__canopy_status__");
    expect((rows[1].iconPath as { id: string }).id).toBe("info");
    expect(rows[1].tooltip).toBe("query missing");
    expect(rows[2].id).toBe("aaa");
  });

  it("replaces empty copy with the refresh error when no projects are shown", async () => {
    const { CanopyTreeDataProvider } = await import("../../src/views/tree/canopyTreeDataProvider");
    const provider = new CanopyTreeDataProvider(
      service({
        getRefreshError: vi.fn(() => "read failed"),
        getProjects: vi.fn(() => []),
      }),
    );

    const rows = await provider.getChildren();
    const labels = rows.map((row) => String(row.label));
    expect(labels).toEqual(["Filter projects by name…", "read failed"]);
    expect(labels.join("\n")).not.toContain("Daemon offline");
    expect(labels.join("\n")).not.toContain("No projects registered");
  });

  it("keeps Daemon offline copy when the daemon status call failed", async () => {
    const { CanopyTreeDataProvider } = await import("../../src/views/tree/canopyTreeDataProvider");
    const provider = new CanopyTreeDataProvider(
      service({
        getConnection: vi.fn((): "disconnected" => "disconnected"),
        getConnectionError: vi.fn(() => "ECONNREFUSED"),
        getRefreshError: vi.fn(() => undefined),
      }),
    );

    const rows = await provider.getChildren();
    expect(String(rows[1].label)).toBe("Daemon offline — ECONNREFUSED");
    expect((rows[1].iconPath as { id: string }).id).toBe("debug-disconnect");
  });
});
