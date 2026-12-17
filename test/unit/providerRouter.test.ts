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
    autoFallback: true,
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

  it("uses the preferred provider when fallback is disabled", async () => {
    const cursor = fakeProvider("cursor");
    const codex = fakeProvider("codex", {
      complete: async () => {
        throw new Error("should not run");
      },
    });
    const router = new ProviderRouter(
      [cursor, codex],
      baseConfig({ provider: "cursor", autoFallback: false }),
      mockLogger(),
    );

    const result = await router.complete({
      messages: [],
      tools: [],
      scope: { kind: "general" },
    });
    expect(result.providerId).toBe("cursor");
    expect(result.content).toBe("cursor-ok");
  });

  it("falls back when preferred provider is unavailable", async () => {
    const cursor = fakeProvider("cursor", { available: false });
    const codex = fakeProvider("codex");
    const router = new ProviderRouter(
      [cursor, codex],
      baseConfig({ provider: "cursor", autoFallback: true }),
      mockLogger(),
    );

    const result = await router.complete({
      messages: [],
      tools: [],
      scope: { kind: "general" },
    });
    expect(result.providerId).toBe("codex");
  });

  it("falls back when preferred provider fails at runtime", async () => {
    const cursor = fakeProvider("cursor", {
      complete: async () => {
        throw new Error("boom");
      },
    });
    const codex = fakeProvider("codex");
    const router = new ProviderRouter(
      [cursor, codex],
      baseConfig({ provider: "auto", autoFallback: true }),
      mockLogger(),
    );

    const result = await router.complete({
      messages: [],
      tools: [],
      scope: { kind: "general" },
    });
    expect(result.providerId).toBe("codex");
  });

  it("respects fallback order in auto mode", async () => {
    const calls: string[] = [];
    const cursor = fakeProvider("cursor", {
      available: false,
      complete: async () => {
        calls.push("cursor");
        return { content: "c", providerId: "cursor" };
      },
    });
    const codex = fakeProvider("codex", {
      complete: async () => {
        calls.push("codex");
        return { content: "x", providerId: "codex" };
      },
    });
    const router = new ProviderRouter(
      [cursor, codex],
      baseConfig({
        provider: "auto",
        fallbackOrder: ["codex", "cursor"],
      }),
      mockLogger(),
    );

    const result = await router.complete({
      messages: [],
      tools: [],
      scope: { kind: "general" },
    });
    expect(result.providerId).toBe("codex");
    expect(calls).toEqual(["codex"]);
  });

  it("reports all failures when every provider fails", async () => {
    const router = new ProviderRouter(
      [
        fakeProvider("cursor", {
          complete: async () => {
            throw new Error("cursor down");
          },
        }),
        fakeProvider("codex", {
          complete: async () => {
            throw new Error("codex down");
          },
        }),
      ],
      baseConfig(),
      mockLogger(),
    );

    try {
      await router.complete({
        messages: [],
        tools: [],
        scope: { kind: "general" },
      });
      expect.fail("expected failure");
    } catch (err) {
      expect(err).toBeInstanceOf(AiUnavailableError);
      const unavailable = err as AiUnavailableError;
      expect(unavailable.failures).toHaveLength(2);
      expect(unavailable.message).toContain("cursor down");
      expect(unavailable.message).toContain("codex down");
    }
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
      baseConfig({ provider: "codex", autoFallback: false }),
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
