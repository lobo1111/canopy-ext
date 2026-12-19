import { afterEach, expect, it, vi } from "vitest";
import type { Logger } from "../../src/output/logger";
import type { CanopyClient } from "../../src/services/canopyClient";
import { ProjectService } from "../../src/services/projectService";
import { createCanopyStatusBar } from "../../src/views/statusBar/canopyStatusBar";
import { COMMANDS } from "../../src/constants";

const create = vi.hoisted(() => vi.fn());
vi.mock("vscode", () => ({
  window: { createStatusBarItem: create },
  StatusBarAlignment: { Right: 2 },
}));

afterEach(() => { vi.useRealTimers(); });

it("tracks pulls and focus while ticking locally until disposal", async () => {
  vi.useFakeTimers();
  const item = {
    text: "",
    tooltip: "",
    command: "",
    accessibilityInformation: undefined as { role?: string; label?: string } | undefined,
    show: vi.fn(),
    dispose: vi.fn(),
  };
  create.mockReturnValue(item);
  const client = {
    status: vi.fn().mockResolvedValue({ connected: true, version: "3.2.3", port: 7755 }),
    listProjects: vi.fn().mockResolvedValue([
      { workdir_hash: "a", path: "/tmp/alpha", name: "Alpha" },
      { workdir_hash: "b", path: "/tmp/bravo", name: "Bravo" },
    ]),
    listGraphs: vi.fn().mockResolvedValue([]),
    listAllSpecs: vi.fn().mockResolvedValue([]),
    resetSession: vi.fn(),
  };
  const projects = new ProjectService({ warn: vi.fn() } as unknown as Logger,
    client as unknown as CanopyClient, 60000);
  let hash = "";
  let focus!: () => void;
  const dispose = vi.fn();
  const bar = createCanopyStatusBar(projects, {
    getActiveProject: () => hash ? { hash, name: hash } : undefined,
    onActiveProjectChanged(listener) {
      focus = () => listener(undefined);
      return { dispose };
    },
  });
  expect(create).toHaveBeenCalledWith(2, 50);
  expect(item.show).toHaveBeenCalledOnce();
  expect(item.command).toBe(COMMANDS.refresh);
  expect(item.text).toBe("$(refresh) Canopy · never · connecting");
  expect(item.tooltip).toContain("Port: unknown");
  const pull = projects.refresh();
  expect(item.text).toContain("$(sync~spin)");
  await pull;
  expect(item.text).toBe("$(refresh) Canopy · just now · connected · 3.2.3 · :7755");
  expect(item.tooltip).toContain(new Date().toLocaleString());
  projects.setFilter("hidden");
  hash = "a";
  focus();
  expect(item.tooltip).toContain("/tmp/alpha");
  hash = "b";
  focus();
  expect(item.tooltip).toContain("/tmp/bravo");
  expect(item.tooltip).not.toContain("/tmp/alpha");
  hash = "";
  focus();
  expect(item.tooltip).not.toContain("Project:");
  const tooltip = item.tooltip;
  vi.advanceTimersByTime(5000);
  expect(item.text).toContain("5s ago");
  vi.advanceTimersByTime(55000);
  expect(item.text).toContain("1m ago");
  vi.advanceTimersByTime(3540000);
  expect(item.text).toContain("1h ago");
  expect(item.tooltip).toBe(tooltip);
  expect(client.status).toHaveBeenCalledOnce();

  client.listGraphs.mockRejectedValueOnce(new Error("read failed"));
  await projects.refresh();
  expect(item.text).toContain("connected");
  expect(item.text).not.toContain("offline");
  expect(item.text).toContain("1h ago · connected");
  expect(item.tooltip).toContain("Last error: read failed");
  expect(item.tooltip).toContain("Connection: connected");
  expect(String(item.accessibilityInformation?.label ?? "")).toContain("Last error: read failed");
  await projects.refresh();
  expect(item.text).toContain("just now · connected");
  expect(item.tooltip).not.toContain("read failed");
  bar.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  expect(item.dispose).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  client.listGraphs.mockRejectedValueOnce(new Error("after disposal"));
  await projects.refresh();
  expect(item.text).toContain("just now · connected");
});

it("status-bar connected-on-refresh-failure keeps connected and Last error", async () => {
  const item = {
    text: "",
    tooltip: "",
    command: "",
    accessibilityInformation: undefined as { role?: string; label?: string } | undefined,
    show: vi.fn(),
    dispose: vi.fn(),
  };
  create.mockReturnValue(item);
  const client = {
    status: vi.fn().mockResolvedValue({ connected: true, version: "3.3.0", port: 7755 }),
    listProjects: vi.fn().mockResolvedValue([
      { workdir_hash: "a", path: "/tmp/alpha", name: "Alpha" },
    ]),
    listGraphs: vi.fn().mockResolvedValue([]),
    listAllSpecs: vi.fn().mockResolvedValue([]),
    resetSession: vi.fn(),
  };
  const projects = new ProjectService({ warn: vi.fn() } as unknown as Logger,
    client as unknown as CanopyClient, 60000);
  const bar = createCanopyStatusBar(projects, {
    getActiveProject: () => undefined,
    onActiveProjectChanged: () => ({ dispose: vi.fn() }),
  });

  await projects.refresh();
  expect(item.text).toContain("connected · 3.3.0 · :7755");

  client.listGraphs.mockRejectedValueOnce(new Error("read failed"));
  await projects.refresh();
  expect(item.text).toContain("connected");
  expect(item.text).not.toContain("offline");
  expect(item.tooltip).toContain("Last error: read failed");
  expect(projects.getConnection()).toBe("connected");
  expect(client.resetSession).not.toHaveBeenCalled();

  await projects.refresh();
  expect(item.text).toContain("connected");
  expect(item.tooltip).not.toContain("read failed");
  bar.dispose();
});
