import { canUseConversation } from "./services/conversation/access";
import { ConversationService } from "./services/conversation/service";
import { ChatStorage } from "./services/chatStorage";
import * as vscode from "vscode";
import { PROJECT_HIDDEN_QUEUE_REASON, type ChatScope } from "@shared/protocol";
import { SETTINGS, VIEWS } from "./constants";
import { openProjectChat, registerCommands } from "./commands/registerCommands";
import { notify } from "./notifications/notify";
import { Logger } from "./output/logger";
import { CanopyClient } from "./services/canopyClient";
import { resetCanopyHomeCache, resolveCanopyHome, setCanopyHomeSettingsReader, type CanopyHome } from "./services/canopyHome";
import * as path from "path";
import { ProjectService } from "./services/projectService";
import { ProjectOverviewService } from "./services/projectOverviewService";
import { ProjectWorkspaceService } from "./services/projectWorkspaceService";
import { ChatService } from "./services/chatService";
import { BlockedChatInvestigator } from "./services/blockedChatInvestigator";
import { ItemLifecycleNotifier } from "./services/itemLifecycleNotifier";
import { AttachmentStaging } from "./services/attachmentStaging";
import {
  ChatToolBridge,
  CodexCliProvider,
  CursorCliProvider,
  onAiConfigChange,
  ProviderRouter,
  readAiConfig,
} from "./services/ai";
import type { AiConfig } from "./services/ai/types";
import { observeAiStatusNotice } from "./services/ai/aiStatusNoticeNotify";
import { assertTrustedProject, resolveCanopyWorkdir } from "./services/ai/workdir";
import { buildSkillContext } from "./skills/skillContext";
import { ActionRegistry } from "./tools/actionRegistry";
import { CanopyTreeDataProvider } from "./views/tree/canopyTreeDataProvider";
import { ChatWebviewViewProvider } from "./views/webview/chatWebviewViewProvider";
import { createCanopyStatusBar } from "./views/statusBar/canopyStatusBar";
import { WebviewPanelManager } from "./views/webview/webviewPanelManager";

let chatStorage: ChatStorage | undefined;
let chatServiceRef: ChatService | undefined;
let chatToolBridgeRef: ChatToolBridge | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const logger = new Logger();
  logger.info("Canopy extension activating");
  setCanopyHomeSettingsReader(() => {
    const canopy = vscode.workspace.getConfiguration("canopy");
    return {
      home: (canopy.get<string>("home", "") ?? "").trim(),
      wslDistro: (canopy.get<string>("wslDistro", "") ?? "").trim(),
    };
  });

  const config = vscode.workspace.getConfiguration();
  const port = config.get<number>(SETTINGS.daemonPort, 7755);
  const daemonUrl = (config.get<string>(SETTINGS.daemonUrl, "") ?? "").trim();
  const pollMs = config.get<number>(SETTINGS.refreshIntervalMs, 5000);

  const canopyClient = new CanopyClient(logger, { daemonUrl, daemonPort: port });
  const projects = new ProjectService(logger, canopyClient, pollMs);
  const overview = new ProjectOverviewService(canopyClient, projects, logger, context.workspaceState);
  projects.setAfterAdd(async (hash) => {
    try {
      await overview.ensureGraphQueues(hash);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message !== PROJECT_HIDDEN_QUEUE_REASON) notify.error(message);
    }
  });
  const workspace = new ProjectWorkspaceService(canopyClient, projects, logger, overview);

  const treeProvider = new CanopyTreeDataProvider(projects);
  const treeView = vscode.window.createTreeView(VIEWS.explorer, {
    treeDataProvider: treeProvider,
    showCollapseAll: false,
  });

  const updateViewChrome = () => {
    const connected = projects.getConnection() === "connected";
    const filter = projects.getFilter();
    const parts = [
      connected ? "connected" : "offline",
      filter ? `filter: ${filter}` : undefined,
    ].filter(Boolean);
    treeView.description = parts.join(" · ");
    treeView.message = filter
      ? `Showing projects matching “${filter}”`
      : undefined;
  };

  projects.onChanged(updateViewChrome);
  projects.onConnectionChanged(updateViewChrome);
  updateViewChrome();

  let panelManager: WebviewPanelManager;
  let contextChat: ChatWebviewViewProvider;

  const actionRegistry = new ActionRegistry({
    logger,
    projects,
    overview,
    refresh: async () => {
      await projects.refresh();
      treeProvider.refresh();
    },
    revealTreeItem: async (itemId: string) => {
      const item = treeProvider.findById(itemId);
      if (item) {
        await treeView.reveal(item, { select: true, focus: true });
      }
    },
    openWebview: async (itemId: string) => {
      await panelManager.openItem(itemId);
    },
    openContextChat: (itemId) => openProjectChat(panelManager, contextChat, itemId),
  });

  let aiConfig = readAiConfig();
  const resolveCwd = (scope: ChatScope): string => {
    const workspaceFolders = vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath) ?? [];
    const workdir = resolveCanopyWorkdir({
      scope,
      projects: projects.getProjects().map((p) => ({
        path: p.path,
        workdir_hash: p.workdir_hash,
      })),
      workspaceFolders,
      fallbackCwd: process.cwd(),
    });
    if (scope.kind === "context") {
      assertTrustedProject(workdir, vscode.workspace.isTrusted, workspaceFolders);
    }
    logger.debug(`AI workdir for ${scope.kind}: ${workdir}`);
    return workdir;
  };

  const getAiConfig = () => aiConfig;
  const providerRouter = new ProviderRouter(
    [
      new CursorCliProvider(getAiConfig, logger),
      new CodexCliProvider(getAiConfig, logger),
    ],
    aiConfig,
    logger,
    resolveCwd,
    context.globalState,
  );
  providerRouter.startModelCacheRefresh();

  let lastAiNotice: string | undefined;
  const aiNoticeSub = providerRouter.onStatus((status) => {
    const result = observeAiStatusNotice(lastAiNotice, status.notice);
    lastAiNotice = result.nextPrev;
    if (result.message && result.level) {
      notify[result.level](result.message);
    }
  });
  context.subscriptions.push({ dispose: aiNoticeSub });

  chatStorage = new ChatStorage(context.workspaceState, (message) => {
    logger.error(message);
    notify.error(message);
  });
  const chatService = new ChatService(actionRegistry, providerRouter, logger, chatStorage);
  chatServiceRef = chatService;
  const chatToolBridge = new ChatToolBridge(logger);
  chatToolBridgeRef = chatToolBridge;
  chatService.setToolBridge(chatToolBridge);
  actionRegistry.setChatTabs({
    createChat: (scope) => chatService.createChatForTool(scope),
    selectChat: (scope, chatId) => chatService.selectChatForTool(scope, chatId),
    closeOtherChats: (scope, keepChatId) =>
      chatService.closeOtherChats(scope, keepChatId),
    stopChat: (scope, chatId) => chatService.stopChatForTool(scope, chatId),
    deleteChat: (scope, chatId) => {
      const title =
        chatService.listThreads(scope).find((t) => t.id === chatId)?.title ??
        chatId;
      const next = chatService.deleteChat(scope, chatId);
      const activeId = next.chatId ?? chatService.getActiveChatId(scope);
      return {
        deletedId: chatId,
        activeId,
        title,
        message: `Deleted “${title}” (${chatId}). Active chat is now ${activeId}.`,
      };
    },
    listThreads: (scope) => chatService.listThreads(scope),
    getActiveChatId: (scope) => chatService.getActiveChatId(scope),
  });
  chatService.setCwdResolver(resolveCwd);
  chatService.setSkillContextResolver((scope) =>
    buildSkillContext({ scope, projects, overview }),
  );
  chatService.setAttachmentStaging(
    new AttachmentStaging(context.globalStorageUri.fsPath),
  );
  void providerRouter.refreshModels();

  const conversations = new ConversationService(context.globalStorageUri.fsPath, canopyClient, projects,
    () => canUseConversation({
      isTrusted: vscode.workspace.isTrusted,
      remoteName: vscode.env.remoteName,
      storageScheme: context.globalStorageUri.scheme,
    }));
  context.subscriptions.push(conversations);
  panelManager = new WebviewPanelManager(
    context.extensionUri,
    projects,
    overview,
    workspace,
    logger,
    conversations,
  );

  const generalChat = new ChatWebviewViewProvider(
    context.extensionUri,
    VIEWS.generalChat,
    chatService,
    logger,
    { kind: "general" },
    providerRouter,
  );

  contextChat = new ChatWebviewViewProvider(
    context.extensionUri,
    VIEWS.contextChat,
    chatService,
    logger,
    undefined,
    providerRouter,
  );

  const bindProjectChat = (
    project: { hash: string; name: string } | undefined,
  ) => {
    if (project) {
      contextChat.setScope({
        kind: "context",
        contextId: project.hash,
        label: project.name,
      });
      return;
    }
    contextChat.setScope(undefined);
  };

  bindProjectChat(panelManager.getActiveProject());
  const activeProjectSub = panelManager.onActiveProjectChanged((project) => {
    bindProjectChat(project);
  });

  const autoInvestigateEnabled = () =>
    vscode.workspace
      .getConfiguration()
      .get<boolean>(SETTINGS.autoInvestigateBlockers, true);

  const blockedInvestigator = new BlockedChatInvestigator({
    projects,
    client: canopyClient,
    chatService,
    contextChat,
    logger,
    notify,
    isEnabled: autoInvestigateEnabled,
  });

  const itemLifecycleNotifier = new ItemLifecycleNotifier({
    projects,
    client: canopyClient,
    getQueuePrefs: (projectHash) => overview.queuePrefs(projectHash),
    isAutoInvestigateEnabled: autoInvestigateEnabled,
    notify,
    logger,
  });

  context.subscriptions.push(createCanopyStatusBar(projects, panelManager));
  projects.start();

  // The AI CLI file lives in Canopy's data directory, which may be in WSL.
  let aiConfigWatch: vscode.Disposable | undefined;
  const bindAiConfig = (home: CanopyHome) => {
    const apply = (next: AiConfig) => {
      aiConfig = next;
      providerRouter.updateConfig(next);
      logger.info(
        `AI config updated: enabled=${next.enabled} provider=${next.provider}`,
      );
    };
    aiConfigWatch?.dispose();
    // The AI config functions take the home that contains `.canopy`.
    const userHome = path.dirname(home.dir);
    aiConfigWatch = onAiConfigChange(apply, userHome);
    apply(readAiConfig(undefined, userHome));
  };
  const reportHomeError = (err: unknown) => {
    logger.error(`Canopy home resolution failed: ${err instanceof Error ? err.message : String(err)}`);
  };
  void resolveCanopyHome().then(bindAiConfig, reportHomeError);

  context.subscriptions.push(
    logger,
    blockedInvestigator,
    itemLifecycleNotifier,
    {
      dispose: () => {
        chatToolBridge.dispose();
        chatToolBridgeRef = undefined;
        projects.dispose();
        providerRouter.dispose();
      },
    },
    treeProvider,
    treeView,
    panelManager,
    activeProjectSub,
    generalChat,
    contextChat,
    vscode.window.registerWebviewViewProvider(VIEWS.generalChat, generalChat),
    vscode.window.registerWebviewViewProvider(VIEWS.contextChat, contextChat),
    { dispose: () => aiConfigWatch?.dispose() },
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("canopy.home") && !event.affectsConfiguration("canopy.wslDistro")) return;
      resetCanopyHomeCache();
      void resolveCanopyHome().then(bindAiConfig, reportHomeError);
    }),
    ...registerCommands({
      logger,
      projects,
      treeProvider,
      treeView,
      panelManager,
      contextChat,
    }),
  );

  logger.info("Canopy extension activated");
}

export async function deactivate(): Promise<void> {
  chatToolBridgeRef?.dispose();
  chatToolBridgeRef = undefined;
  await chatStorage?.flush();
  await chatServiceRef?.cleanupAttachments();
  chatServiceRef = undefined;
}
