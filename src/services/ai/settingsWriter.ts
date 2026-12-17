import * as vscode from "vscode";
import type { AiProviderChoice } from "@shared/protocol";
import type { AiProviderId } from "./types";

export async function writeAiProviderSetting(
  provider: AiProviderChoice,
): Promise<void> {
  const config = vscode.workspace.getConfiguration("canopy");
  await config.update("ai.provider", provider, vscode.ConfigurationTarget.Global);
}

export async function writeAiModelSetting(
  provider: AiProviderId,
  model: string,
): Promise<void> {
  if (provider !== "cursor" && provider !== "codex") return;
  const config = vscode.workspace.getConfiguration("canopy");
  await config.update(
    `ai.${provider}.model`,
    model,
    vscode.ConfigurationTarget.Global,
  );
}
