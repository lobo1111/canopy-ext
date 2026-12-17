import type { AiProviderChoice } from "@shared/protocol";
import type { ProviderRouter } from "../../services/ai";
import {
  writeAiModelSetting,
  writeAiProviderSetting,
} from "../../services/ai/settingsWriter";

export async function applyAiProvider(
  router: ProviderRouter | undefined,
  provider: AiProviderChoice,
): Promise<void> {
  await writeAiProviderSetting(provider);
  await router?.setProvider(provider);
}

export async function applyAiModel(
  router: ProviderRouter | undefined,
  model: string,
  revision: number,
): Promise<void> {
  if (!router) {
    return;
  }
  const status = router.getStatus();
  if (!status.modelTarget || status.modelRevision !== revision) return;
  await writeAiModelSetting(status.modelTarget, model);
  if (router.getStatus().modelRevision === revision) await router.setModel(model);
}
