import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  mapProjectRegistryRow,
  readProjectRegistry,
} from "../../src/services/canopyClient";

describe("listProjects mapping", () => {
  it("maps the canopy-ext registry fixture to workdir_hash and the same name/path/description", () => {
    expect(
      mapProjectRegistryRow({
        hash: "66a74fbd",
        path: "/home/tomas/code/canopy-ext",
        name: "canopy-ext",
        description: "ActionRegistry",
        tags: null,
      }),
    ).toEqual({
      workdir_hash: "66a74fbd",
      path: "/home/tomas/code/canopy-ext",
      name: "canopy-ext",
      description: "ActionRegistry",
      tags: null,
    });
  });

  it("maps an empty name to the path basename", () => {
    expect(
      mapProjectRegistryRow({
        hash: "abc",
        path: "/home/tomas/code/canopy-ext",
        name: "",
        description: null,
        tags: null,
      }).name,
    ).toBe("canopy-ext");
  });

  it("maps tags TEXT '[\"ui\"]' to [\"ui\"]", () => {
    expect(
      mapProjectRegistryRow({
        hash: "66a74fbd",
        path: "/home/tomas/code/canopy-ext",
        name: "canopy-ext",
        description: "ActionRegistry",
        tags: '["ui"]',
      }).tags,
    ).toEqual(["ui"]);
  });

  it("throws when the database path is missing", async () => {
    const missing = join(tmpdir(), "canopy-missing-projects.db");
    await expect(readProjectRegistry(missing)).rejects.toThrow(
      `Canopy database not found at ${missing}`,
    );
  });

  it("reads fixture rows from a sqlite registry and returns [] for an empty table", async () => {
    const dir = mkdtempSync(join(tmpdir(), "canopy-projects-"));
    const dbPath = join(dir, "background_agents.db");
    try {
      const created = spawnSync(
        "python3",
        [
          "-c",
          "import sqlite3,sys; conn=sqlite3.connect(sys.argv[1]); conn.execute('CREATE TABLE projects (hash TEXT, path TEXT, name TEXT, description TEXT, tags TEXT)'); conn.execute('INSERT INTO projects VALUES (?,?,?,?,?)', ('66a74fbd','/home/tomas/code/canopy-ext','canopy-ext','ActionRegistry',None)); conn.execute('INSERT INTO projects VALUES (?,?,?,?,?)', ('emptyname','/tmp/empty-name','','', '[\"ui\"]')); conn.commit()",
          dbPath,
        ],
        { encoding: "utf8" },
      );
      expect(created.status, created.stderr).toBe(0);

      const rows = await readProjectRegistry(dbPath);
      expect(rows).toEqual([
        {
          workdir_hash: "66a74fbd",
          path: "/home/tomas/code/canopy-ext",
          name: "canopy-ext",
          description: "ActionRegistry",
          tags: null,
        },
        {
          workdir_hash: "emptyname",
          path: "/tmp/empty-name",
          name: "empty-name",
          description: "",
          tags: ["ui"],
        },
      ]);

      const emptyPath = join(dir, "empty.db");
      const emptied = spawnSync(
        "python3",
        [
          "-c",
          "import sqlite3,sys; conn=sqlite3.connect(sys.argv[1]); conn.execute('CREATE TABLE projects (hash TEXT, path TEXT, name TEXT, description TEXT, tags TEXT)'); conn.commit()",
          emptyPath,
        ],
        { encoding: "utf8" },
      );
      expect(emptied.status, emptied.stderr).toBe(0);
      expect(await readProjectRegistry(emptyPath)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
