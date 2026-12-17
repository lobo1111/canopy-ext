import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { blockedReason, type Candidate } from "./liveReplay";
import { expect, it } from "vitest";

type Frame = { t: string; req?: string; id?: string; proto?: number; data?: string;
  items?: { id: string }[]; clis?: Candidate[] };

async function connect() {
  const { WebSocket } = await import("undici");
  const token = readFileSync(join(homedir(), ".canopy/daemon.token"), "utf8").trim();
  const socket = new WebSocket("ws://127.0.0.1:7755/sessions/ws", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const queue: Frame[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  socket.onmessage = event => {
    queue.push(JSON.parse(String(event.data)));
    wake?.();
  };
  socket.onclose = socket.onerror = () => {
    closed = true;
    wake?.();
  };
  async function until(matches: (frame: Frame) => boolean, ms = 3000): Promise<Frame> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const frame = queue.shift();
      if (frame) {
        if (frame.t === "error") throw Error("Daemon rejected probe request");
        if (matches(frame)) return frame;
      } else {
        if (closed) throw Error("Live unavailable or disconnected");
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, end - Date.now());
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
    }
    throw Error("Live probe timeout");
  }
  function send(frame: object) {
    socket.send(JSON.stringify(frame));
  }
  async function request(frame: object, reply: string) {
    const req = randomUUID();
    send({ ...frame, req });
    return until(f => f.t === reply && f.req === req);
  }
  return {
    send, request, until, close: () => socket.close(),
    async hello() {
      expect((await until(f => f.t === "hello")).proto).toBe(2);
      const catalog = await request({ t: "catalog" }, "catalog");
      expect(Array.isArray(catalog.clis)).toBe(true);
      for (const row of catalog.clis!) {
        expect(Array.isArray(row.models)).toBe(true);
        for (const model of row.models) {
          expect(blockedReason(catalog.clis, row.cli, model)).toMatch(/unverified|disabled/);
        }
      }
      return catalog.clis!.map(row => row.cli);
    },
  };
}

it.runIf(process.env.CANOPY_LIVE_SHELL === "1")("probes only a newly spawned local shell", async () => {
  let client = await connect();
  const workdir = mkdtempSync(join(tmpdir(), "canopy-ext-live-"));
  let id: string | undefined;
  async function prompt(command: string, marker: string, ms?: number) {
    const req = randomUUID();
    let acknowledged = false;
    let text = "";
    client.send({ t: "prompt", req, id, text: command });
    await client.until(f => {
      if (f.t === "ok" && f.req === req) acknowledged = true;
      if (f.id === id && f.t === "exited") throw Error("Shell exited during probe");
      if (f.id === id && f.t === "out") text += Buffer.from(f.data!, "base64").toString();
      return acknowledged && text.includes(marker);
    }, ms);
  }
  try {
    console.info("Live catalog", await client.hello());
    const spawned = await client.request({
      t: "spawn", kind: "terminal", cli: "/bin/sh", workdir, name: "canopy-ext-shell-test",
    }, "spawned");
    if (typeof spawned.id !== "string" || !spawned.id.trim()) throw Error("Missing owned id");
    id = spawned.id;
    client.send({ t: "attach", id });
    await client.until(f => f.t === "snapshot" && f.id === id);
    await prompt("pwd -P", realpathSync(workdir));
    await prompt("v=473; echo first=$v", "first=473");
    client.close();
    client = await connect();
    await client.hello();
    client.send({ t: "attach", id });
    const snapshot = await client.until(f => f.t === "snapshot" && f.id === id);
    expect(Buffer.from(snapshot.data!, "base64").toString()).toContain("first=473");
    await prompt("sleep 0.3; echo second=$((v+1))", "second=474");
    await prompt("echo waiting=$v; sleep 6", "waiting=473");
    client.send({ t: "input", id, data: "Aw==" });
    await prompt("echo resumed=$v", "resumed=473", 2000);
  } finally {
    client.close();
    if (id) {
      const cleanup = await connect();
      try {
        await cleanup.until(f => f.t === "hello" && f.proto === 2);
        await cleanup.request({ t: "kill", id }, "ok");
        const list = await cleanup.request({ t: "list" }, "sessions");
        expect(list.items?.some(item => item.id === id)).toBe(false);
      } finally {
        cleanup.close();
      }
    }
    rmdirSync(workdir);
  }
}, 35000);
