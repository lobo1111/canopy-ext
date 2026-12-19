import { beforeEach, expect, it, vi } from "vitest";
import { ProviderRouter } from "../../src/services/ai/providerRouter";
import type { AiConfig, AiProvider } from "../../src/services/ai/types";
import type { Logger } from "../../src/output/logger";

const update = vi.fn(async () => undefined);

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ update }),
  },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
}));

function mockLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  } as unknown as Logger;
}

function fakeProvider(id: string): AiProvider {
  return {
    id,
    label: id,
    isAvailable: async () => true,
    complete: async () => ({ content: `${id}-ok`, providerId: id }),
  };
}

function cursorConfig(model = ""): AiConfig {
  return {
    enabled: true,
    provider: "cursor",
    fallbackOrder: ["cursor", "codex"],
    timeoutMs: 5_000,
    providers: new Map([
      [
        "cursor",
        {
          label: "cursor",
          command: "cursor",
          enabled: true,
          model,
          extraArgs: [],
          headlessWords: [],
          yoloWords: [],
          modelFlag: "",
          cwdFlag: "",
        },
      ],
    ]),
  };
}

beforeEach(() => {
  update.mockClear();
});

it("applyAiModel with a matching revision writes canopy.ai.cursor.model and updates selectedModel", async () => {
  const { applyAiModel } = await import("../../src/views/webview/aiSettingsBridge");
  const router = new ProviderRouter([fakeProvider("cursor")], cursorConfig(), mockLogger());
  const revision = router.getStatus().modelRevision ?? 0;

  await applyAiModel(router, "composer-2.5", revision);

  expect(update).toHaveBeenCalledWith("ai.cursor.model", "composer-2.5", 1);
  expect(router.getStatus().selectedModel).toBe("composer-2.5");
});

it("applyAiModel with a stale revision writes nothing and leaves selectedModel unchanged", async () => {
  const { applyAiModel } = await import("../../src/views/webview/aiSettingsBridge");
  const router = new ProviderRouter(
    [fakeProvider("cursor")],
    cursorConfig("kept-model"),
    mockLogger(),
  );
  const revision = router.getStatus().modelRevision ?? 0;

  await applyAiModel(router, "composer-2.5", revision + 1);

  expect(update).not.toHaveBeenCalled();
  expect(router.getStatus().selectedModel).toBe("kept-model");
});

it("applyAiModel writes nothing when the router is missing or has no modelTarget", async () => {
  const { applyAiModel } = await import("../../src/views/webview/aiSettingsBridge");
  await applyAiModel(undefined, "composer-2.5", 0);
  expect(update).not.toHaveBeenCalled();

  const config = cursorConfig();
  config.enabled = false;
  const router = new ProviderRouter([fakeProvider("cursor")], config, mockLogger());
  await applyAiModel(router, "composer-2.5", router.getStatus().modelRevision ?? 0);
  expect(update).not.toHaveBeenCalled();
  expect(router.getStatus().selectedModel).toBe("");
});
