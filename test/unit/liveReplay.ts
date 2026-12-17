// Diagnostic only. No path from registry metadata or PTY text to a CLI or tool.
export type Candidate = { cli: string; models: string[]; enabled?: boolean };

export function blockedReason(rows: Candidate[] | undefined, cli: string, model: string) {
  if (!rows) return "daemon unavailable";
  const matches = rows.filter(row => row.cli === cli);
  if (matches.length !== 1) return "missing or ambiguous provider";
  if (matches[0].enabled === false) return "disabled provider";
  if (!matches[0].models.includes(model)) return "stale model";
  return "unverified resolution, turns and tools";
}

type Output = { id: string; t: "snapshot" | "out"; seq: number; data: string };
type Stop = "stop requested" | "timeout" | "disconnected" | "exited" | "ambiguous";

// Restricted line-oriented VT subset for replay. Reject unknown cursor motion.
class Screen {
  private decoder = new TextDecoder("utf-8", { fatal: true });
  private escape = "";
  private lines = [""] as string[];
  private column = 0;

  write(data: string) {
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) throw Error("Invalid base64");
    for (const ch of this.decoder.decode(bytes, { stream: true })) {
      const row = this.lines.length - 1;
      const cells = Array.from(this.lines[row]);
      if (this.escape || ch === "\x1b") {
        this.escape += ch;
        if (this.escape.length > 4096) throw Error("Oversized escape");
        if (this.escape === "\x1b") continue;
        if (this.escape.startsWith("\x1b]")) {
          if (!this.escape.endsWith("\x07") && !this.escape.endsWith("\x1b\\")) continue;
        } else if (/^\x1b\[[0-9;]*$/.test(this.escape)) {
          continue;
        } else if (/^\x1b\[0?K$/.test(this.escape)) {
          this.lines[row] = cells.slice(0, this.column).join("");
        } else if (this.escape === "\x1b[2K") {
          this.lines[row] = "";
        } else if (!/^\x1b\[[0-9;]*m$/.test(this.escape)) {
          throw Error("Unsupported VT sequence");
        }
        this.escape = "";
      } else if (ch === "\r") {
        this.column = 0;
      } else if (ch === "\n") {
        this.lines.push("");
        this.column = 0;
      } else if (ch === "\b") {
        this.column = Math.max(0, this.column - 1);
      } else {
        if (/[\x00-\x1f\x7f-\x9f]/.test(ch)) throw Error("Unsupported control");
        while (cells.length < this.column) cells.push(" ");
        cells[this.column++] = ch;
        this.lines[row] = cells.join("");
      }
    }
    return this.lines.join("\n");
  }
}

// One fixture turn per owned PTY. Require an exact first-line echo, even
// after resync. Nothing in v2 is sufficient to move to a success state.
export class LiveReplay {
  private screen = new Screen();
  private seq = -1;
  readonly record: { text: string; state: "pending" | Stop } = { text: "", state: "pending" };

  constructor(private readonly id: string, private readonly prompt: string) {}

  stop(reason: Stop) {
    if (this.record.state === "pending") this.record.state = reason;
  }

  accept(frame: Output) {
    if (frame.id !== this.id || this.record.state !== "pending") return;
    if (!Number.isSafeInteger(frame.seq) || frame.seq < 0) return this.stop("ambiguous");
    if (frame.t === "snapshot") {
      if (frame.seq < this.seq) return this.stop("ambiguous");
      this.screen = new Screen();
    } else {
      if (frame.seq <= this.seq) return;
      if (this.seq < 0 || frame.seq !== this.seq + 1) return this.stop("ambiguous");
    }
    this.seq = frame.seq;
    try {
      const text = this.screen.write(frame.data);
      const echo = this.prompt + "\n";
      if (echo.startsWith(text) && !this.record.text) return;
      if (!text.startsWith(echo)) return this.stop("ambiguous");
      const next = text.slice(echo.length);
      if (frame.t === "snapshot" && !next.startsWith(this.record.text)) return this.stop("ambiguous");
      this.record.text = next;
    } catch {
      this.stop("ambiguous");
    }
  }
}
