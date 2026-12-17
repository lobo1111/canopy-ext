import { spawn } from "child_process";
import { accessSync, constants as fsConstants } from "fs";
import { delimiter, isAbsolute, join } from "path";

export interface CliRunOptions {
  command: string;
  args: string[];
  cwd: string;
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  onStdoutChunk?: (chunk: string) => void;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface CliRunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export class CliRunnerError extends Error {
  constructor(
    message: string,
    readonly result?: Partial<CliRunResult>,
  ) {
    super(message);
    this.name = "CliRunnerError";
  }
}

export async function isCommandAvailable(command: string): Promise<boolean> {
  if (!command.trim()) {
    return false;
  }
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    try {
      accessSync(command, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = join(dir, command);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}

export function runCli(options: CliRunOptions): Promise<CliRunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new CliRunnerError("CLI run aborted before start"));
      return;
    }

    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });

    let stdout = "";
    let stderr = "";
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let settled = false;
    let timedOut = false;

    const finish = (result: CliRunResult, error?: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onAbort);
      if (error) {
        reject(error);
        return;
      }
      resolve(result);
    };

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!settled) {
          child.kill("SIGKILL");
        }
      }, 2_000).unref();
    }, options.timeoutMs);

    const onAbort = () => {
      child.kill("SIGTERM");
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      options.onStdoutChunk?.(chunk);
      stdoutBuffer = emitLines(stdoutBuffer + chunk, options.onStdoutLine);
    });

    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      stderrBuffer = emitLines(stderrBuffer + chunk, options.onStderrLine);
    });

    child.on("error", (err) => {
      finish(
        {
          exitCode: null,
          signal: null,
          stdout,
          stderr,
          timedOut,
        },
        new CliRunnerError(
          `Failed to start "${options.command}": ${err.message}`,
          { stdout, stderr, timedOut },
        ),
      );
    });

    child.on("close", (exitCode, signal) => {
      if (stdoutBuffer) {
        options.onStdoutLine?.(stdoutBuffer);
        stdoutBuffer = "";
      }
      if (stderrBuffer) {
        options.onStderrLine?.(stderrBuffer);
        stderrBuffer = "";
      }

      const result: CliRunResult = {
        exitCode,
        signal,
        stdout,
        stderr,
        timedOut,
      };

      if (timedOut) {
        finish(
          result,
          new CliRunnerError(
            `Command timed out after ${options.timeoutMs}ms: ${options.command}`,
            result,
          ),
        );
        return;
      }

      if (options.signal?.aborted) {
        finish(result, new CliRunnerError("CLI run aborted", result));
        return;
      }

      if (exitCode !== 0) {
        const detail = (stderr || stdout).trim();
        finish(
          result,
          new CliRunnerError(
            detail
              ? `Command failed (${exitCode ?? signal}): ${detail.slice(0, 500)}`
              : `Command failed with exit code ${exitCode ?? signal}`,
            result,
          ),
        );
        return;
      }

      finish(result);
    });

    if (options.stdin != null) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

function emitLines(
  buffer: string,
  onLine?: (line: string) => void,
): string {
  if (!onLine) {
    return "";
  }
  const parts = buffer.split(/\r?\n/);
  const rest = parts.pop() ?? "";
  for (const line of parts) {
    if (line.length > 0) {
      onLine(line);
    }
  }
  return rest;
}
