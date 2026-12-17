import { describe, expect, it } from "vitest";
import { blockedReason, LiveReplay } from "./liveReplay";

function frame(seq: number, content: string | Buffer, t: "snapshot" | "out" = "out") {
  return { id: "owned", seq, t, data: Buffer.from(content).toString("base64") };
}

describe("Live diagnostic replay", () => {
  it("replaces redraws and reconnect snapshots in one record across byte boundaries", () => {
    const turn = new LiveReplay("owned", "ask");
    const record = turn.record;
    turn.accept(frame(0, "", "snapshot"));
    let seq = 0;
    for (const byte of Buffer.from("ask\r\n\x1b]0;title\x07thinking\r\x1b[2K\x1b[32mżółć\x1b[0m")) {
      turn.accept(frame(++seq, Buffer.from([byte])));
    }
    expect(record.text).toBe("żółć");
    turn.accept(frame(seq, "ask\r\nżółć", "snapshot"));
    turn.accept(frame(seq, "duplicate"));
    turn.accept(frame(++seq, "ask\r\nżółć!", "snapshot"));
    turn.accept(frame(++seq, " later"));
    expect(turn.record).toBe(record);
    expect(record).toEqual({ text: "żółć! later", state: "pending" });
  });

  it.each(["timeout", "stop requested", "disconnected", "exited"] as const)(
    "preserves partial output after %s and ignores late replies", reason => {
      const turn = new LiveReplay("owned", "ask");
      turn.accept(frame(1, "ask\npartial", "snapshot"));
      turn.stop(reason);
      turn.accept(frame(2, "late"));
      turn.accept(frame(3, "ask\nlate", "snapshot"));
      expect(turn.record).toEqual({ text: "partial", state: reason });
    },
  );

  it.each([frame(4, "gap"), frame(2, "\x1b[A"), frame(2, "wrong", "snapshot"),
    frame(0, "ask\n", "snapshot"), frame(2, Buffer.from([255]))])(
    "stops on ambiguous terminal state %#", invalid => {
      const turn = new LiveReplay("owned", "ask");
      turn.accept({ ...frame(1, "other", "snapshot"), id: "foreign" });
      turn.accept(frame(1, "ask\nok", "snapshot"));
      turn.accept(invalid);
      expect(turn.record).toEqual({ text: "ok", state: "ambiguous" });
    },
  );

  it("blocks registry changes including unknown, disabled and stale choices", () => {
    const row = { cli: "unknown", models: ["m"] };
    expect(blockedReason([row], row.cli, "m")).toMatch(/unverified/);
    expect(blockedReason([{ ...row, enabled: false }], row.cli, "m")).toMatch(/disabled/);
    expect(blockedReason([row], row.cli, "old")).toMatch(/stale/);
    expect(blockedReason([], row.cli, "m")).toMatch(/missing/);
    expect(blockedReason(undefined, row.cli, "m")).toMatch(/unavailable/);
  });
});
