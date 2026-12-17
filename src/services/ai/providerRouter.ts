import { HeadlessCliProvider } from "./headlessCliProvider";
import { EventEmitter } from "events";
import type * as vscode from "vscode";
import type {
  AiModelOption,
  AiProviderChoice,
  AiProviderOption,
  ChatMessage,
  ChatScope,
} from "@shared/protocol";
import type { Logger } from "../../output/logger";
import { listModelsForProvider, modelTarget } from "./modelCatalog";
import {
  getFreshCacheEntry,
  MODEL_CACHE_TTL_MS,
  readModelCache,
  upsertCacheEntry,
  writeModelCache,
  type ModelCacheState,
} from "./modelCache";
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiConfig,
  AiProvider,
  AiProviderId,
  AiProviderStatus,
  AiToolDefinition,
} from "./types";
import { AiDisabledError, AiUnavailableError } from "./types";

export class ProviderRouter {
  private modelRevision = 0;
  private readonly adapters = new Map<string, AiProvider>();
  private readonly providers = new Map<string, AiProvider>();
  private readonly emitter = new EventEmitter();
  private config: AiConfig;
  private activeProviderId: string | undefined;
  private notice: string | undefined;
  private cwdResolver: (scope: ChatScope) => string;
  private models: AiModelOption[] = [{ id: "", label: "Default" }];
  private modelsLoading = false;
  private modelsError: string | undefined;
  private modelsProviderKey: string | undefined;
  private refreshInFlight: Promise<void> | undefined;
  private availability = new Map<string, boolean>();
  private modelCache: ModelCacheState = {};
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(
    providers: AiProvider[],
    initialConfig: AiConfig,
    private readonly logger: Logger,
    cwdResolver?: (scope: ChatScope) => string,
    private readonly globalState?: vscode.Memento,
  ) {
    for (const provider of providers) {
      this.adapters.set(provider.id, provider);
    }
    this.config = initialConfig;
    this.reconcile();
    this.cwdResolver = cwdResolver ?? (() => process.cwd());
    if (this.globalState) {
      this.modelCache = readModelCache(this.globalState);
      this.hydrateModelsFromCache();
    }
  }

  /** Start the periodic 3h model cache refresh. */
  startModelCacheRefresh(): void {
    if (this.refreshTimer) {
      return;
    }
    this.refreshTimer = setInterval(() => {
      void this.refreshModels(true);
    }, MODEL_CACHE_TTL_MS);
    this.refreshTimer.unref?.();
  }

  dispose(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  register(provider: AiProvider): void {
    this.adapters.set(provider.id, provider);
    this.reconcile();
    this.emitStatus();
  }

  private reconcile(): void {
    this.providers.clear();
    this.availability = new Map();
    for (const [id, cli] of this.config.providers) {
      const adapter = this.adapters.get(id);
      if (adapter) this.providers.set(id, adapter);
      else if (id !== "cursor" && id !== "codex") {
        this.providers.set(id, new HeadlessCliProvider(id, cli));
      }
    }
  }

  updateConfig(config: AiConfig): void {
    const previous = modelTarget(this.config);
    const target = modelTarget(config);
    if (previous !== target || (target && this.config.providers.get(target)?.command !== config.providers.get(target)?.command)) {
      this.modelRevision++;
      this.refreshInFlight = undefined;
      this.modelsProviderKey = undefined;
      this.models = [];
      this.modelsError = undefined;
      this.modelsLoading = false;
    }
    this.config = config;
    this.reconcile();
    this.activeProviderId = undefined;
    this.notice = undefined;
    this.emitStatus();
    void this.refreshModels();
  }

  getStatus(): AiProviderStatus {
    const target = modelTarget(this.config);
    const selectedModel = target ? this.config.providers.get(target)?.model ?? "" : "";
    return {
      enabled: this.config.enabled,
      configuredProvider: this.config.provider,
      activeProvider: this.activeProviderId,
      autoFallback: this.config.autoFallback,
      notice: [this.config.notice, this.notice].filter(Boolean).join(" ") || undefined,
      modelTarget: target,
      modelRevision: this.modelRevision,
      selectedModel,
      providers: this.buildProviderOptions(),
      models: ensureSelectedModelOption(this.models, selectedModel),
      modelsLoading: this.modelsLoading,
      modelsError: this.modelsError,
    };
  }

  onStatus(listener: (status: AiProviderStatus) => void): () => void {
    this.emitter.on("status", listener);
    return () => this.emitter.off("status", listener);
  }

  private async refreshAvailability(): Promise<void> {
    const availability = this.availability;
    await Promise.all([...this.providers.values()].map(async provider => {
      if (!this.isProviderConfigEnabled(provider.id)) return;
      try {
        availability.set(provider.id, await provider.isAvailable());
      } catch {
        availability.set(provider.id, false);
      }
    }));
    if (availability === this.availability) this.emitStatus();
  }

  async refreshModels(force = false): Promise<void> {
    if (this.config.enabled) void this.refreshAvailability();
    const target = modelTarget(this.config);
    if (!target) return;
    const command = this.config.providers.get(target)!.command;
    const key = `${target}:${command}`;

    if (!force) {
      const cached = getFreshCacheEntry(this.modelCache, target, command);
      if (cached) {
        this.models = cached.models;
        this.modelsProviderKey = key;
        this.modelsError = undefined;
        this.emitStatus();
        return;
      }
      if (this.modelsProviderKey === key && this.models.length > 0) {
        return;
      }
    }

    if (!force && this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.modelsLoading = true;
    this.modelsError = undefined;
    this.emitStatus();

    const revision = this.modelRevision;
    this.refreshInFlight = (async () => {
      try {
        const cwd = this.cwdResolver({ kind: "general" });
        const models = await listModelsForProvider(target, this.config, cwd);
        if (revision !== this.modelRevision) return;
        this.models = models;
        this.modelsProviderKey = key;
        this.modelsError = undefined;
        this.modelCache = upsertCacheEntry(
          this.modelCache,
          target,
          command,
          models,
        );
        if (this.globalState) {
          await writeModelCache(this.globalState, this.modelCache);
        }
        this.logger.debug(
          `Cached ${models.length} models for ${target} (TTL ${MODEL_CACHE_TTL_MS}ms)`,
        );
      } catch (err) {
        if (revision !== this.modelRevision) return;
        this.modelsError = err instanceof Error ? err.message : String(err);
        this.logger.warn("Failed to refresh AI models", this.modelsError);
        // Keep serving stale cache if fetch fails.
        const stale = this.modelCache[target];
        if (stale?.command === command && stale.models?.length) {
          this.models = stale.models;
          this.modelsProviderKey = key;
        }
      } finally {
        if (revision === this.modelRevision) {
          this.modelsLoading = false;
          this.refreshInFlight = undefined;
          this.emitStatus();
        }
      }
    })();

    return this.refreshInFlight;
  }

  async setProvider(provider: AiProviderChoice): Promise<void> {
    if (provider !== "auto" && !this.config.providers.has(provider)) return;
    this.updateConfig({ ...this.config, provider });
    await this.refreshInFlight;
  }

  async setModel(model: string): Promise<void> {
    const target = modelTarget(this.config);
    if (!target) return;
    this.config.providers.get(target)!.model = model;
    this.emitStatus();
  }

  async complete(input: {
    messages: ChatMessage[];
    tools: AiToolDefinition[];
    scope?: ChatScope;
    cwd?: string;
    skillContext?: string;
    attachmentFiles?: AiCompletionRequest["attachmentFiles"];
    toolBridge?: AiCompletionRequest["toolBridge"];
    onChunk?: (chunk: string) => void;
    onReplace?: (text: string) => void;
    signal?: AbortSignal;
    onCodexApproval?: AiCompletionRequest["onCodexApproval"];
  }): Promise<AiCompletionResult> {
    const scope = input.scope ?? { kind: "general" as const };
    return this.completeWithProviders({
      scope,
      messages: input.messages,
      tools: input.tools,
      cwd: input.cwd ?? this.cwdResolver(scope),
      skillContext: input.skillContext,
      attachmentFiles: input.attachmentFiles,
      toolBridge: input.toolBridge,
      onChunk: input.onChunk,
      onReplace: input.onReplace,
      signal: input.signal,
      onCodexApproval: input.onCodexApproval,
    });
  }

  async completeWithProviders(
    request: Omit<AiCompletionRequest, "timeoutMs"> & { timeoutMs?: number },
  ): Promise<AiCompletionResult> {
    if (!this.config.enabled) {
      this.notice = "AI is disabled in Canopy settings.";
      this.activeProviderId = undefined;
      this.emitStatus();
      throw new AiDisabledError();
    }

    const candidates = this.buildCandidateOrder();
    if (candidates.length === 0) {
      this.notice = "No AI providers are enabled.";
      this.activeProviderId = undefined;
      this.emitStatus();
      throw new AiUnavailableError("No AI providers are enabled.");
    }

    const failures: Array<{ providerId: string; reason: string }> = [];
    const timeoutMs = request.timeoutMs ?? this.config.timeoutMs;

    for (let index = 0; index < candidates.length; index += 1) {
      if (request.signal?.aborted) {
        throw abortError();
      }

      const provider = candidates[index];
      const availability = this.availability;
      const available = await provider.isAvailable();
      availability.set(provider.id, available);
      if (!available) {
        const reason = `${provider.label} CLI is not available`;
        failures.push({ providerId: provider.id, reason });
        this.logger.warn(`AI provider unavailable: ${provider.id}`, reason);
        if (!this.config.autoFallback) {
          break;
        }
        continue;
      }

      try {
        this.logger.info(`Using AI provider: ${provider.id}`);
        const result = await provider.complete({
          ...request,
          timeoutMs,
        });
        this.activeProviderId = provider.id;
        this.notice = undefined;
        this.emitStatus();
        return result;
      } catch (err) {
        if (request.signal?.aborted || isAbortLike(err)) {
          throw err;
        }
        const reason = err instanceof Error ? err.message : String(err);
        failures.push({ providerId: provider.id, reason });
        this.logger.warn(`AI provider failed: ${provider.id}`, reason);
        const hasNext = index < candidates.length - 1;
        if (!this.config.autoFallback || !hasNext) {
          break;
        }
      }
    }

    this.activeProviderId = undefined;
    this.notice = "No AI provider could complete the request.";
    this.emitStatus();
    throw new AiUnavailableError(formatFailures(failures), failures);
  }

  private buildProviderOptions(): AiProviderOption[] {
    const options = Array.from(this.config.providers, ([id, cli]) => ({
      id,
      label: cli.label,
      available: cli.enabled && (this.availability.get(id) ?? true),
    }));
    return [{ id: "auto", label: "Auto", available: options.some(p => p.available) }, ...options];
  }

  private buildCandidateOrder(): AiProvider[] {
    const enabledIds = this.config.fallbackOrder.filter((id) =>
      this.isProviderConfigEnabled(id),
    );

    let orderedIds: AiProviderId[];
    if (this.config.provider === "auto") {
      orderedIds = enabledIds;
    } else if (this.isProviderConfigEnabled(this.config.provider)) {
      orderedIds = [this.config.provider];
      if (this.config.autoFallback) {
        for (const id of enabledIds) {
          if (!orderedIds.includes(id)) {
            orderedIds.push(id);
          }
        }
      }
    } else {
      orderedIds = this.config.autoFallback ? enabledIds : [];
    }

    return orderedIds
      .map((id) => this.providers.get(id))
      .filter((provider): provider is AiProvider => Boolean(provider));
  }

  private isProviderConfigEnabled(id: AiProviderId): boolean {
    return this.config.providers.get(id)?.enabled ?? false;
  }

  private hydrateModelsFromCache(): void {
    const target = modelTarget(this.config);
    if (!target) return;
    const command = this.config.providers.get(target)!.command;
    const cached = getFreshCacheEntry(this.modelCache, target, command);
    if (!cached) {
      return;
    }
    this.models = cached.models;
    this.modelsProviderKey = `${target}:${command}`;
  }

  private emitStatus(): void {
    this.emitter.emit("status", this.getStatus());
  }
}

function ensureSelectedModelOption(
  models: AiModelOption[],
  selectedModel: string,
): AiModelOption[] {
  if (!selectedModel) {
    return models;
  }
  if (models.some((model) => model.id === selectedModel)) {
    return models;
  }
  return [...models, { id: selectedModel, label: `${selectedModel} (custom)` }];
}

function formatFailures(
  failures: Array<{ providerId: string; reason: string }>,
): string {
  if (failures.length === 0) {
    return "No AI provider could complete the request.";
  }
  return failures
    .map((failure) => `${failure.providerId}: ${failure.reason}`)
    .join("; ");
}

function isAbortLike(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const name = "name" in err ? String((err as { name: unknown }).name) : "";
  const message = "message" in err ? String((err as { message: unknown }).message) : "";
  return name === "AbortError" || /aborted|abort/i.test(message);
}

function abortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}
