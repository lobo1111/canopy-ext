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
    const args = buildHeadlessArgs(this.config, cwd, buildCliPrompt(request));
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
