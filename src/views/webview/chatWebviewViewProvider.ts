import { ChatReadError } from "../../services/chatStorage";
import * as vscode from "vscode";
import {
  chatParentKey,
  withoutChatId,
  type ChatScope,
  type ClipboardUriFileResult,
  type WebviewToExtMessage,
} from "@shared/protocol";
import type { ChatService } from "../../services/chatService";
import type { ProviderRouter } from "../../services/ai";
import type { Logger } from "../../output/logger";
import { notify } from "../../notifications/notify";
import { buildWebviewHtml } from "./webviewHtml";
import { WebviewMessenger } from "./webviewMessenger";
import { publishChatState } from "./chatStatePublisher";
import { applyAiModel, applyAiProvider } from "./aiSettingsBridge";

export class ChatWebviewViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private messenger: WebviewMessenger | undefined;
  private scope: ChatScope | undefined;
  private binding = 0;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly viewId: string,
    private readonly chatService: ChatService,
    private readonly logger: Logger,
    initialScope: ChatScope | undefined,
    private readonly providerRouter?: ProviderRouter,
  ) {
    this.scope = initialScope;
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist", "webview")],
    };

    webviewView.webview.html = buildWebviewHtml({
      extensionUri: this.extensionUri,
      webview: webviewView.webview,
      view: "chat",
      scope: this.scope,
      title: "Canopy Chat",
    });

    this.messenger?.dispose();
    this.messenger = new WebviewMessenger(webviewView.webview, (msg) =>
      this.handleMessage(msg),
    );

    this.bindChatEvents();

    webviewView.onDidDispose(() => {
      this.messenger?.dispose();
      this.messenger = undefined;
    });
  }

  setScope(scope: ChatScope | undefined): void {
    this.binding++;
    this.scope = scope;
    this.messenger?.post({ type: "scopeChanged", scope: scope ?? null });
    this.publish();
  }

  private publish(): void {
    if (!this.scope) return;
    try {
      this.scope = publishChatState(
        this.messenger, this.chatService, this.scope, this.providerRouter,
      );
    } catch (error) {
      if (!(error instanceof ChatReadError)) throw error;
    }
    this.publishStorage();
  }

  private publishStorage(): void {
    if (!this.scope) return;
    this.messenger?.post({
      type: "chatStorage", scope: this.scope, error: this.chatService.storageStatus(this.scope),
    });
  }

  getScope(): ChatScope | undefined {
    return this.scope;
  }

  async show(): Promise<void> {
    await vscode.commands.executeCommand(`${this.viewId}.focus`);
  }

  dispose(): void {
    for (const off of this.unsubscribers) {
      off();
    }
    this.messenger?.dispose();
  }

  private bindChatEvents(): void {
    for (const off of this.unsubscribers) {
      off();
    }
    this.unsubscribers.length = 0;

    this.unsubscribers.push(
      this.chatService.onStorageChange((key) => {
        if (this.scope && key === chatParentKey(this.scope)) this.publishStorage();
      }),
      this.chatService.onMessage((scope, message) => {
        if (!this.sameActiveChat(scope)) {
          return;
        }
        this.messenger?.post({ type: "chatMessage", scope, message });
      }),
      this.chatService.onChunk((scope, messageId, chunk) => {
        if (!this.sameActiveChat(scope)) {
          return;
        }
        this.messenger?.post({ type: "chatChunk", scope, messageId, chunk });
      }),
      this.chatService.onToolCall((scope, toolCall) => {
        if (!this.sameActiveChat(scope)) {
          return;
        }
        this.messenger?.post({ type: "toolCallUpdated", scope, toolCall });
      }),
      this.chatService.onBusy((scope, chatId, busy) => {
        if (!this.scope || chatParentKey(scope) !== chatParentKey(this.scope)) {
          return;
        }
        this.messenger?.post({ type: "chatBusy", scope, chatId, busy });
      }),
      this.chatService.onThreadsChanged((scope, threads, activeChatId) => {
        if (!this.scope || chatParentKey(scope) !== chatParentKey(this.scope)) {
          return;
        }
        if (this.scope.chatId !== activeChatId) {
          this.scope = scope;
          this.publish();
          return;
        }
        this.scope = scope;
        this.messenger?.post({
          type: "chatList",
          scope,
          threads,
          activeChatId,
        });
      }),
    );

    if (this.providerRouter) {
      this.unsubscribers.push(
        this.providerRouter.onStatus((status) => {
          if (this.scope) this.messenger?.post({ type: "aiStatus", status });
        }),
      );
    }
  }

  private sameActiveChat(scope: ChatScope): boolean {
    return (
      !!this.scope && chatParentKey(scope) === chatParentKey(this.scope) &&
      scope.chatId === this.scope.chatId
    );
  }

  private async handleMessage(message: WebviewToExtMessage): Promise<void> {
    if (message.type === "ready") {
      this.setScope(this.scope);
      if (this.scope) void this.providerRouter?.refreshModels();
      return;
    }
    const scope = this.scope;
    if (!scope || ("scope" in message && message.scope && !this.sameActiveChat(message.scope))) return;
    const binding = this.binding;
    const stillActive = () => binding === this.binding && this.sameActiveChat(scope);
    if (message.type === "resolveClipboardUris") {
      const files = await this.resolveClipboardUris(message.uris);
      if (stillActive()) {
        this.messenger?.post({ type: "clipboardUrisResolved", requestId: message.requestId, files });
      }
      return;
    }
    if (message.type === "retryChats") {
      this.chatService.retryStorage(scope);
      this.publish();
      return;
    }
    if (this.chatService.storageStatus(scope) === "read") return;
    switch (message.type) {
      case "sendChat": {
        let accepted = false;
        try {
          await this.chatService.sendUserMessage(
            scope,
            message.text,
            message.attachments,
            {
              onAccepted: () => {
                if (!stillActive()) return;
                accepted = true;
                this.messenger?.post({
                  type: "sendChatResult",
                  scope,
                  ok: true,
                });
              },
            },
          );
          if (!accepted && stillActive()) {
            this.messenger?.post({
              type: "sendChatResult",
              scope,
              ok: true,
            });
          }
        } catch (err) {
          if (!stillActive()) return;
          const error = err instanceof Error ? err.message : String(err);
          this.logger.warn?.("sendChat rejected", error);
          notify.error(error);
          this.messenger?.post({
            type: "sendChatResult",
            scope,
            ok: false,
            error,
          });
        }
        break;
      }
      case "stopChat":
        this.chatService.stopChat(scope);
        break;
      case "createChat": {
        this.chatService.createChat(withoutChatId(scope));
        break;
      }
      case "deleteChat": {
        const target = this.chatService.listThreads(scope).find(t => t.id === message.chatId);
        if (!target) return;
        const label = scope.kind === "general" ? "General" : scope.kind + " · " + scope.label;
        const answer = await vscode.window.showWarningMessage(
          `Permanently delete “${target.title}” from ${label}?`,
          { modal: true, detail: "All messages will be lost and any running turn will be stopped." },
          "Delete",
        );
        if (answer === "Delete" && stillActive()) this.chatService.deleteChat(scope, target.id);
        break;
      }
      case "closeOtherChats": {
        const threads = this.chatService.listThreads(scope);
        const activeId = this.chatService.getActiveChatId(scope);
        const active = threads.find((t) => t.id === activeId);
        const others = threads.length - 1;
        if (others <= 0) {
          notify.info("No other chats to close — only one tab is open.");
          break;
        }
        const label =
          scope.kind === "general" ? "General" : scope.kind + " · " + scope.label;
        const answer = await vscode.window.showWarningMessage(
          `Permanently delete ${others} other chat tab(s) from ${label}?`,
          {
            modal: true,
            detail: `Only “${active?.title ?? "this chat"}” will remain. Messages will be lost; running turns on those tabs will stop.`,
          },
          "Delete",
        );
        if (answer === "Delete" && stillActive()) {
          this.chatService.closeOtherChats(scope, activeId);
        }
        break;
      }
      case "selectChat": {
        if (!this.chatService.listThreads(scope).some(t => t.id === message.chatId)) {
          break;
        }
        this.chatService.selectChat(scope, message.chatId);
        break;
      }
      case "setAiProvider":
        await applyAiProvider(this.providerRouter, message.provider);
        break;
      case "setAiModel":
        await applyAiModel(this.providerRouter, message.model, message.revision);
        break;
      case "refreshModels":
        await this.providerRouter?.refreshModels(false);
        break;
      case "approveToolCall":
        this.chatService.approveToolCall(message.scope, message.toolCallId);
        break;
      case "denyToolCall":
        this.chatService.denyToolCall(message.scope, message.toolCallId);
        break;
      case "notifyUser":
        notify[message.level](message.message);
        break;
      case "log":
        this.logger[message.level](message.message);
        break;
      default:
        break;
    }
  }

  private async resolveClipboardUris(uris: string[]): Promise<ClipboardUriFileResult[]> {
    const files: ClipboardUriFileResult[] = [];
    for (const raw of uris) {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      try {
        const uri = vscode.Uri.parse(trimmed);
        const data = await vscode.workspace.fs.readFile(uri);
        const name = uri.path.split("/").filter(Boolean).at(-1) || "file";
        const mime = guessMimeFromName(name);
        files.push({
          ok: true,
          name,
          mime,
          size: data.byteLength,
          base64: Buffer.from(data).toString("base64"),
        });
      } catch {
        files.push({
          ok: false,
          path: trimmed,
          error: `Could not read ${trimmed}.`,
        });
      }
    }
    return files;
  }
}

function guessMimeFromName(name: string): string {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "json":
      return "application/json";
    case "xml":
      return "application/xml";
    case "html":
    case "htm":
      return "text/html";
    case "css":
      return "text/css";
    case "js":
    case "mjs":
    case "cjs":
      return "text/javascript";
    case "md":
    case "markdown":
      return "text/markdown";
    case "csv":
      return "text/csv";
    case "txt":
    case "log":
      return "text/plain";
    default:
      return "";
  }
}
