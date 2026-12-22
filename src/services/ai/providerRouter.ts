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
    onThinkStart?: AiCompletionRequest["onThinkStart"];
    onThinkDelta?: AiCompletionRequest["onThinkDelta"];
    onThinkEnd?: AiCompletionRequest["onThinkEnd"];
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
      onThinkStart: input.onThinkStart,
      onThinkDelta: input.onThinkDelta,
      onThinkEnd: input.onThinkEnd,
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

    const { provider: choice, fallbackOrder, timeoutMs } = this.config;
    const ids = choice === "auto" ? fallbackOrder : [choice];
    const candidates = ids.filter(id => this.isProviderConfigEnabled(id))
      .map(id => this.providers.get(id));
    const availability = this.availability;
    const { signal } = request;
    if (signal?.aborted) throw abortError();
    if (choice !== "auto") {
      if (!this.config.providers.has(choice)) {
        throw this.unavailable(`Provider "${choice}" is missing.`, choice);
      }
      if (!candidates.length) throw this.unavailable(`${choice} is disabled.`, choice);
      if (!candidates[0]) throw this.unavailable(`${choice} is unavailable.`, choice);
    }

    let selected: AiProvider | undefined;
    for (const provider of candidates) {
      if (!provider) continue;
      let available = false;
      try {
        available = await provider.isAvailable();
      } catch (err) {
        if (signal?.aborted) throw abortError();
        if (isAbortLike(err)) throw err;
        availability.set(provider.id, false);
        if (choice !== "auto") throw this.providerFailure(provider.id, err);
        this.logger.warn(`Availability check failed for ${provider.id}`, String(err));
        continue;
      }
      if (signal?.aborted) throw abortError();
      availability.set(provider.id, available);
      if (available) {
        selected = provider;
        break;
      }
      if (choice !== "auto") throw this.unavailable(`${choice} is unavailable.`, choice);
    }
    if (!selected) {
      throw this.unavailable("Auto found no available provider. Check the Auto order or choose a provider.");
    }

    this.logger.info(`Using AI provider: ${selected.id}`);
    let result: AiCompletionResult;
    try {
      result = await selected.complete({ ...request, timeoutMs: request.timeoutMs ?? timeoutMs });
    } catch (err) {
      if (signal?.aborted) throw abortError();
      if (isAbortLike(err)) throw err;
      throw this.providerFailure(selected.id, err);
    }
    if (signal?.aborted) throw abortError();
    this.activeProviderId = selected.id;
    this.notice = undefined;
    this.emitStatus();
    return result;
  }

  private providerFailure(id: string, err: unknown): AiUnavailableError {
    const reason = err instanceof Error ? err.message : String(err);
    return this.unavailable(`${id} failed: ${reason}`, id, reason);
  }

  private unavailable(message: string, providerId?: string, reason = message): AiUnavailableError {
    this.activeProviderId = undefined;
    this.notice = this.config.notice?.includes(message) ? undefined : message;
    this.logger.warn(message);
    this.emitStatus();
    return new AiUnavailableError(message, providerId ? [{ providerId, reason }] : []);
  }

  private buildProviderOptions(): AiProviderOption[] {
    const options = Array.from(this.config.providers, ([id, cli]) => ({
      id,
      label: cli.label,
      available: cli.enabled && (this.availability.get(id) ?? true),
    }));
    const { provider, fallbackOrder } = this.config;
    if (provider !== "auto" && !this.config.providers.has(provider)) {
      options.push({ id: provider, label: `${provider} (missing)`, available: false });
    }
    const available = options.some(p => p.available && fallbackOrder.includes(p.id));
    return [{ id: "auto", label: "Auto", available }, ...options];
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

function isAbortLike(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const name = "name" in err ? String((err as { name: unknown }).name) : "";
  const message = "message" in err ? String((err as { message: unknown }).message) : "";
  return name === "AbortError" || /^abort(ed)?[.!]?$/i.test(message);
}

function abortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}
