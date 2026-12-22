import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanopyClient } from "../../src/services/canopyClient";

const h = vi.hoisted(() => ({ spawn: vi.fn(), home: vi.fn() }));

vi.mock("child_process", async (load) => ({
  ...(await load<typeof import("child_process")>()),
  spawn: h.spawn,
}));
vi.mock("../../src/services/canopyHome", async (load) => ({
  ...(await load<typeof import("../../src/services/canopyHome")>()),
  resolveCanopyHome: h.home,
}));

const unknown = (action: string) =>
  new Error(`Unknown action '${action}'. Tool \`project\` accepts:\n- \`register\``);

function clientWith(call: ReturnType<typeof vi.fn>): CanopyClient {
  const logger = { debug: vi.fn() } as unknown as ConstructorParameters<typeof CanopyClient>[0];
  const client = new CanopyClient(logger, 7755);
  Object.assign(client, { callToolJson: call });
  return client;
}

function fakePython(stdout: string) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  queueMicrotask(() => {
    child.stdout.emit("data", Buffer.from(stdout));
    child.emit("close", 0);
  });
  return child;
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "canopy-registry-"));
  writeFileSync(join(dir, "background_agents.db"), "");
  h.spawn.mockReset();
  h.home.mockReset().mockResolvedValue({ dir });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("project registry over MCP", () => {
  it("lists projects through the daemon without opening the database", async () => {
    const call = vi.fn().mockResolvedValue({
      projects: [
        { hash: "66a74fbd", path: "/code/canopy-ext", name: "", description: null, tags: ["ui"] },
      ],
      count: 1,
    });
    expect(await clientWith(call).listProjects()).toEqual([
      {
        workdir_hash: "66a74fbd",
        path: "/code/canopy-ext",
        name: "canopy-ext",
        description: null,
        tags: ["ui"],
      },
    ]);
    expect(call).toHaveBeenCalledWith("project", { action: "list" });
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it("unregisters through the daemon without opening the database", async () => {
    const call = vi.fn().mockResolvedValue({});
    await clientWith(call).unregisterProject("66a74fbd");
    expect(call).toHaveBeenCalledWith("project", {
      action: "unregister",
      project_hash: "66a74fbd",
    });
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it("reads the database when the daemon does not know the list action", async () => {
    h.spawn.mockImplementation(() =>
      fakePython('[{"hash":"a","path":"/code/a","name":"a","description":null,"tags":null}]'));
    const projects = await clientWith(vi.fn().mockRejectedValue(unknown("list"))).listProjects();
    expect(projects.map((project) => project.workdir_hash)).toEqual(["a"]);
  });

  it("deletes the row when the daemon does not know the unregister action", async () => {
    h.spawn.mockImplementation(() => fakePython("1\n"));
    const call = vi.fn().mockRejectedValueOnce(unknown("unregister")).mockResolvedValue({});
    await clientWith(call).unregisterProject("a");
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  it("reports any other daemon error instead of falling back to the database", async () => {
    const list = vi.fn().mockRejectedValue(new Error("fetch failed"));
    await expect(clientWith(list).listProjects()).rejects.toThrow("fetch failed");
    const unregister = vi.fn().mockRejectedValue(new Error("No project registered with hash 'a'"));
    await expect(clientWith(unregister).unregisterProject("a")).rejects.toThrow(
      "No project registered with hash 'a'",
    );
    expect(h.spawn).not.toHaveBeenCalled();
  });
});
