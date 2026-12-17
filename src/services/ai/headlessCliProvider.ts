import { constants } from "fs";
import { open } from "fs/promises";
import { basename, join } from "path";
import { CliRunnerError, isCommandAvailable, runCli } from "./cliRunner";
import { buildCliPrompt } from "./promptBuilder";
import type { AiCompletionRequest, AiProvider, AiProviderCliConfig } from "./types";

export function buildHeadlessArgs(
  config: AiProviderCliConfig,
  cwd: string,
  prompt: string,
  streamFlags: string[] = [],
): string[] {
  const args = [...config.headlessWords, ...streamFlags];
  const { yoloWords, modelFlag, model, cwdFlag, singleTurn } = config;
  if (yoloWords.length && !args.includes(yoloWords[0])) args.push(...yoloWords);
  if (modelFlag && model) args.push(modelFlag, model);
  if (cwdFlag) args.push(cwdFlag, cwd);
  args.push(...config.extraArgs);
  if (singleTurn) args.push(singleTurn);
  args.push(prompt);
  return args;
}

async function readRootInstructions(cwd: string): Promise<string | undefined> {
  const file = await open(join(cwd, "AGENTS.md"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  if (!file) return undefined;
  try {
    if (!(await file.stat()).isFile()) throw new Error("Expected a regular AGENTS.md file");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

export class HeadlessCliProvider implements AiProvider {
  constructor(readonly id: string, private readonly config: AiProviderCliConfig) {}

  get label() {
    return this.config.label;
  }

  async isAvailable() {
    return this.config.enabled && isCommandAvailable(this.config.command);
  }

  async complete(request: AiCompletionRequest) {
    const { cwd, timeoutMs, signal, onChunk } = request;
    // Claude Code loads CLAUDE.md natively. Other agents may already load AGENTS.md.
    const repositoryInstructions = request.scope.kind === "context" &&
      /^claude(?:\.exe|\.cmd)?$/i.test(basename(this.config.command))
      ? await readRootInstructions(cwd)
      : undefined;
    const prompt = buildCliPrompt({ ...request, repositoryInstructions });
    const args = buildHeadlessArgs(this.config, cwd, prompt);
    const result = await runCli({
      command: this.config.command, args, cwd, timeoutMs, signal, onStdoutChunk: onChunk,
    }).catch((error: unknown) => {
      if (!(error instanceof CliRunnerError) || signal?.aborted) throw error;
      const tail = error.result?.stderr?.trim().slice(-500);
      const code = error.result?.exitCode;
      if (code != null && !error.result?.timedOut && tail) {
        throw new Error(`${this.id} exited with code ${code}: ${tail}`);
      }
      throw new Error(`${this.id}: ${error.message}`);
    });
    if (!result.stdout.trim()) throw new Error(`${this.id} returned empty output`);
    return { content: result.stdout, providerId: this.id };
  }
}
