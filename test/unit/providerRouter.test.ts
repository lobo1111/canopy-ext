import { describe, expect, it, vi } from "vitest";
import { ProviderRouter } from "../../src/services/ai/providerRouter";
import type { AiConfig, AiProvider } from "../../src/services/ai/types";
import {
  AiDisabledError,
  AiUnavailableError,
} from "../../src/services/ai/types";
import type { Logger } from "../../src/output/logger";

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

function baseConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  const base: AiConfig = {
    enabled: true,
    provider: "auto",
    fallbackOrder: ["cursor", "codex"],
    timeoutMs: 5_000,
    providers: new Map(["cursor", "codex"].map(id => [id, {
      label: id, command: id, enabled: true, model: "", extraArgs: [],
      headlessWords: [], yoloWords: [], modelFlag: "", cwdFlag: "",
    }])),
  };
  return { ...base, ...overrides };
}

function fakeProvider(
  id: string,
  opts: {
    available?: boolean;
    complete?: AiProvider["complete"];
  } = {},
): AiProvider {
  return {
    id,
    label: id,
    isAvailable: async () => opts.available ?? true,
    complete:
      opts.complete ??
      (async () => ({
        content: `${id}-ok`,
        providerId: id,
      })),
  };
}

describe("ProviderRouter", () => {
  it("throws when AI is disabled", async () => {
    const router = new ProviderRouter(
      [fakeProvider("cursor"), fakeProvider("codex")],
      baseConfig({ enabled: false }),
      mockLogger(),
    );

    await expect(
      router.complete({
        messages: [],
        tools: [],
        scope: { kind: "general" },
      }),
    ).rejects.toBeInstanceOf(AiDisabledError);
  });

  it("throws when no providers are enabled", async () => {
    const router = new ProviderRouter(
      [fakeProvider("cursor"), fakeProvider("codex")],
      baseConfig({
        providers: new Map([...baseConfig().providers].map(([id, cli]) => [id, { ...cli, enabled: false }])),
      }),
      mockLogger(),
    );

    await expect(
      router.complete({
        messages: [],
        tools: [],
        scope: { kind: "general" },
      }),
    ).rejects.toBeInstanceOf(AiUnavailableError);
  });

  const turn = { messages: [], tools: [] };
  function tracked(id: string) {
    const provider = fakeProvider(id);
    return {
      ...provider,
      isAvailable: vi.fn(provider.isAvailable),
      complete: vi.fn(provider.complete),
    };
  }

  it("pins a provider independently of Auto order", async () => {
    const cursor = tracked("cursor");
    const codex = tracked("codex");
    const router = new ProviderRouter([cursor, codex],
      baseConfig({ provider: "cursor", fallbackOrder: ["codex"] }), mockLogger());
    await expect(router.complete(turn)).resolves.toMatchObject({ providerId: "cursor", content: "cursor-ok" });
    expect(cursor.complete).toHaveBeenCalledOnce();
    expect(codex.isAvailable).not.toHaveBeenCalled();
    expect(codex.complete).not.toHaveBeenCalled();
  });

  it.each(["missing", "disabled", "unavailable", "probe failure"])("fails a %s pin in isolation", async state => {
    const cursor = tracked("cursor");
    const codex = tracked("codex");
    const config = baseConfig({ provider: "cursor" });
    if (state === "missing") config.providers.delete("cursor");
    if (state === "disabled") config.providers.get("cursor")!.enabled = false;
    if (state === "unavailable") cursor.isAvailable.mockResolvedValue(false);
    if (state === "probe failure") cursor.isAvailable.mockRejectedValue(new Error(state));
    const router = new ProviderRouter([cursor, codex], config, mockLogger());
    await expect(router.complete(turn)).rejects.toMatchObject({
      name: "AiUnavailableError", failures: [{ providerId: "cursor", reason: expect.stringContaining(state) }],
    });
    expect(router.getStatus().providers).toContainEqual(expect.objectContaining({ id: "cursor", available: false }));
    expect(router.getStatus().notice).toContain("cursor");
    expect(cursor.complete).not.toHaveBeenCalled();
    expect(codex.isAvailable).not.toHaveBeenCalled();
    expect(codex.complete).not.toHaveBeenCalled();
  });

  it.each(["auto", "cursor"])("ends a failed %s turn and recovers on the next turn", async provider => {
    const cursor = tracked("cursor");
    const codex = tracked("codex");
    const router = new ProviderRouter([cursor, codex], baseConfig({ provider, notice: "warning" }), mockLogger());
    await router.complete(turn);
    expect(router.getStatus().activeProvider).toBe("cursor");
    cursor.complete.mockClear().mockRejectedValueOnce(new Error("connection aborted by server"));
    await expect(router.complete(turn)).rejects.toMatchObject({
      name: "AiUnavailableError", failures: [{ providerId: "cursor", reason: "connection aborted by server" }],
    });
    expect(cursor.complete).toHaveBeenCalledOnce();
    expect(router.getStatus().activeProvider).toBeUndefined();
    expect(router.getStatus().notice).toBe("warning cursor failed: connection aborted by server");
    await router.complete(turn);
    expect(router.getStatus().notice).toBe("warning");
    expect(codex.isAvailable).not.toHaveBeenCalled();
    expect(codex.complete).not.toHaveBeenCalled();
  });

  it("uses live Auto priority and skips failed probes", async () => {
    const cursor = tracked("cursor");
    const codex = tracked("codex");
    const router = new ProviderRouter([cursor, codex],
      baseConfig({ fallbackOrder: ["codex", "cursor"] }), mockLogger());
    codex.isAvailable.mockRejectedValueOnce(new Error("offline"));
    expect((await router.complete(turn)).providerId).toBe("cursor");
    expect(codex.complete).not.toHaveBeenCalled();
    expect((await router.complete(turn)).providerId).toBe("codex");
    expect(cursor.isAvailable).toHaveBeenCalledOnce();
    expect(cursor.complete).toHaveBeenCalledOnce();
    expect(codex.complete).toHaveBeenCalledOnce();
  });

  it.each([true, false])("reports Auto exhaustion without an attempt (empty order %s)", async empty => {
    const cursor = tracked("cursor");
    const codex = tracked("codex");
    cursor.isAvailable.mockResolvedValue(false);
    codex.isAvailable.mockResolvedValue(false);
    const router = new ProviderRouter([cursor, codex], baseConfig(empty ? { fallbackOrder: [] } : {}), mockLogger());
    await expect(router.complete(turn)).rejects.toMatchObject({ name: "AiUnavailableError", failures: [] });
    expect(router.getStatus().notice).toContain("Auto found no available provider");
    expect(cursor.isAvailable).toHaveBeenCalledTimes(empty ? 0 : 1);
    expect(codex.isAvailable).toHaveBeenCalledTimes(empty ? 0 : 1);
    expect(cursor.complete).not.toHaveBeenCalled();
    expect(codex.complete).not.toHaveBeenCalled();
  });

  it.each(["probe", "stream"])("stops during %s without another probe", async stage => {
    const controller = new AbortController();
    const cursor = tracked("cursor");
    const codex = tracked("codex");
    if (stage === "probe") cursor.isAvailable.mockImplementation(async () => {
      controller.abort();
      return false;
    });
    cursor.complete.mockImplementation(async request => {
      request.onChunk?.("partial");
      throw new Error("cancelled");
    });
    const router = new ProviderRouter([cursor, codex], baseConfig(), mockLogger());
    await expect(router.complete({
      ...turn, signal: controller.signal, onChunk: () => controller.abort(),
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(router.getStatus().notice).toBeUndefined();
    expect(cursor.complete).toHaveBeenCalledTimes(stage === "probe" ? 0 : 1);
    expect(codex.isAvailable).not.toHaveBeenCalled();
    expect(codex.complete).not.toHaveBeenCalled();
  });

  it("supports registering a custom provider", async () => {
    const router = new ProviderRouter([], baseConfig(), mockLogger());
    router.register(
      fakeProvider("cursor", {
        complete: async () => ({ content: "custom", providerId: "cursor" }),
      }),
    );

    const result = await router.complete({
      messages: [],
      tools: [],
      scope: { kind: "general" },
    });
    expect(result.content).toBe("custom");
  });

  it("forwards onCodexApproval to the active provider", async () => {
    const onCodexApproval = vi.fn(async () => "decline" as const);
    const router = new ProviderRouter(
      [
        fakeProvider("codex", {
          complete: async (request) => {
            expect(request.onCodexApproval).toBe(onCodexApproval);
            const decision = await request.onCodexApproval?.({
              method: "item/commandExecution/requestApproval",
              threadId: "th",
              turnId: "tu",
              itemId: "item",
              title: "rm",
              replyKind: "decision",
            });
            return { content: decision ?? "", providerId: "codex" };
          },
        }),
      ],
      baseConfig({ provider: "codex" }),
      mockLogger(),
    );
    const result = await router.complete({
      messages: [],
      tools: [],
      scope: { kind: "general" },
      onCodexApproval,
    });
    expect(result.content).toBe("decline");
    expect(onCodexApproval).toHaveBeenCalledOnce();
  });
});

it("keeps the native picker and Auto order independent of the shell probe", async () => {
  const calls: string[] = [];
  const router = new ProviderRouter(["cursor", "codex"].map(id => ({
    ...fakeProvider(id),
    isAvailable: async () => {
      calls.push(id);
      return id === "codex";
    },
  })), baseConfig(), mockLogger());
  expect(router.getStatus().providers.map(option => option.id)).toEqual(["auto", "cursor", "codex"]);
  const result = await router.complete({ messages: [], tools: [], scope: { kind: "general" } });
  expect(calls).toEqual(["cursor", "codex"]);
  expect(result.providerId).toBe("codex");
});

it("drops stale model suggestions when the configured binary changes", async () => {
  const catalog = await import("../../src/services/ai/modelCatalog");
  let finish!: (models: { id: string; label: string }[]) => void;
  const spy = vi.spyOn(catalog, "listModelsForProvider")
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue([{ id: "new", label: "New" }]);
  try {
    const router = new ProviderRouter([fakeProvider("cursor")], baseConfig(), mockLogger());
    const pending = router.refreshModels();
    const next = baseConfig();
    next.providers.get("cursor")!.command = "/fixture/replacement";
    router.updateConfig(next);
    await router.refreshModels();
    finish([{ id: "old", label: "Old" }]);
    await pending;
    expect(router.getStatus().models).toEqual([{ id: "new", label: "New" }]);
    expect(router.getStatus().modelRevision).toBe(1);
  } finally {
    spy.mockRestore();
  }
});

it("keeps a config warning after a successful custom turn and removes unloaded options", async () => {
  const config = baseConfig({ fallbackOrder: ["custom"], notice: "missing example" });
  config.providers = new Map([["custom", { ...config.providers.get("cursor")!, label: "My CLI" }]]);
  const router = new ProviderRouter([fakeProvider("custom")], config, mockLogger());
  expect((await router.complete({ messages: [], tools: [] })).providerId).toBe("custom");
  expect(router.getStatus().notice).toBe("missing example");
  expect(router.getStatus().modelTarget).toBeUndefined();
  router.updateConfig({ ...config, providers: new Map(), fallbackOrder: [] });
  expect(router.getStatus().providers.map(p => p.id)).toEqual(["auto"]);
});
