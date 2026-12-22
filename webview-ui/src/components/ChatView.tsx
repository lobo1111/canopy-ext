import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type {
  AiProviderChoice,
  AiProviderStatus,
  ChatMessage,
  ChatScope,
  ChatThreadSummary,
  ExtToWebviewMessage,
  ToolCallRecord,
} from "@shared/protocol";
import { chatScopeKey } from "@shared/protocol";
import { formatAttachmentSize } from "@shared/attachments";
import { useExtensionMessage } from "../hooks/useExtensionMessage";
import { notifyUser, postMessage } from "../vscodeApi";
import {
  base64ToBlob,
  canSubmitComposer,
  draftsToPayloads,
  emptyComposerDraft,
  formatBytes,
  inspectPasteClipboard,
  nextDraftId,
  removeDraftAttachment,
  revokeDraftAttachments,
  stageFilesOntoDraft,
  type ComposerDraft,
  type DraftAttachment,
} from "../attachments";
import { Markdown } from "./Markdown";
import { Tooltip } from "./Tooltip";
import {
  ChatTabContextMenu,
  type ChatTabMenuAction,
} from "./ChatTabContextMenu";

interface ChatViewProps {
  ready?: boolean;
  scope: ChatScope;
  messages: ChatMessage[];
  toolCalls?: Record<string, ToolCallRecord>;
  aiStatus?: AiProviderStatus;
  threads?: ChatThreadSummary[];
  activeChatId?: string;
  busy?: boolean;
  compact?: boolean;
}

export function ChatView({
  ready = true,
  scope,
  messages,
  toolCalls = {},
  aiStatus,
  threads = [],
  activeChatId,
  busy = false,
  compact = false,
}: ChatViewProps) {
  const draftsRef = useRef<Map<string, ComposerDraft>>(new Map());
  const scopeKey = chatScopeKey(scope);
  const [draft, setDraft] = useState<ComposerDraft>(() =>
    draftsRef.current.get(scopeKey) ?? emptyComposerDraft(),
  );
  const [pendingSend, setPendingSend] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const uriRequestRef = useRef<string | undefined>(undefined);
  const aiEnabled = aiStatus?.enabled !== false;
  const inputLocked = !aiEnabled || busy || pendingSend;

  const scopeLabel = useMemo(() => {
    switch (scope.kind) {
      case "general":
        return "General";
      case "context":
        return `Project · ${scope.label}`;
      case "item":
        return `Item · ${scope.label}`;
    }
  }, [scope]);

  const follow = useRef(true);
  const creating = useRef(false);
  const deleting = useRef<string | undefined>(undefined);
  const closingOthers = useRef<number | undefined>(undefined);
  const tabs = useRef<HTMLDivElement>(null);
  const [focusedId, setFocusedId] = useState<string>();
  const [tabMenu, setTabMenu] = useState<{
    x: number;
    y: number;
    targetChatId: string;
  } | null>(null);
  const tabStop = threads.some(t => t.id === focusedId) ? focusedId : activeChatId;
  const canCloseOthers = threads.length > 1;

  const dismissTabMenu = useCallback(() => {
    const returnId = tabMenu?.targetChatId ?? activeChatId;
    setTabMenu(null);
    requestAnimationFrame(() => {
      const target = returnId
        ? document.getElementById(`tab-${returnId}`)
        : tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      (target ?? tabs.current)?.focus();
    });
  }, [tabMenu?.targetChatId, activeChatId]);

  const persistDraft = useCallback(
    (next: ComposerDraft) => {
      draftsRef.current.set(scopeKey, next);
      setDraft(next);
    },
    [scopeKey],
  );

  useEffect(() => {
    const stored = draftsRef.current.get(scopeKey) ?? emptyComposerDraft();
    setDraft(stored);
    setPendingSend(false);
  }, [scopeKey]);

  useEffect(() => {
    if (!ready) return;
    setFocusedId(activeChatId);
    follow.current = true;
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    if (creating.current && activeChatId) {
      creating.current = false;
      setAnnouncement("Created new chat");
      inputRef.current?.focus();
    }
  }, [ready, activeChatId]);

  useEffect(() => {
    if (ready && deleting.current && !threads.some(t => t.id === deleting.current)) {
      deleting.current = undefined;
      setAnnouncement("Chat removed from this view.");
      tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    }
  }, [threads, ready]);

  useEffect(() => {
    if (
      ready &&
      closingOthers.current !== undefined &&
      threads.length <= 1
    ) {
      const closed = closingOthers.current;
      closingOthers.current = undefined;
      setAnnouncement(
        closed > 0
          ? `Closed ${closed} other chats.`
          : "No other chats to close — only one tab is open.",
      );
      tabs.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.focus();
    }
  }, [threads.length, ready]);

  useEffect(() => {
    if (ready && follow.current) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, activeChatId, ready]);

  const remove = (chatId: string) => {
    setAnnouncement("");
    deleting.current = chatId;
    postMessage({ type: "deleteChat", scope, chatId });
  };

  const closeOthers = (keepChatId?: string) => {
    const keep = keepChatId ?? activeChatId;
    if (!canCloseOthers || !keep) {
      setAnnouncement("No other chats to close — only one tab is open.");
      return;
    }
    setAnnouncement("");
    closingOthers.current = threads.filter((t) => t.id !== keep).length;
    postMessage({ type: "closeOtherChats", scope, keepChatId: keep });
  };

  const createChat = () => {
    setAnnouncement("");
    creating.current = true;
    postMessage({ type: "createChat", scope });
  };

  const openTabMenu = (event: ReactMouseEvent, chatId?: string) => {
    event.preventDefault();
    const targetChatId = chatId ?? activeChatId;
    if (!targetChatId) return;
    const pad = 4;
    const menuWidth = 180;
    const menuHeight = 108;
    const maxX = typeof window !== "undefined" ? window.innerWidth - menuWidth - pad : event.clientX;
    const maxY = typeof window !== "undefined" ? window.innerHeight - menuHeight - pad : event.clientY;
    setTabMenu({
      x: Math.max(pad, Math.min(event.clientX, maxX)),
      y: Math.max(pad, Math.min(event.clientY, maxY)),
      targetChatId,
    });
  };

  const onTabMenuAction = (action: ChatTabMenuAction) => {
    const targetId = tabMenu?.targetChatId;
    setTabMenu(null);
    if (action === "close" && targetId) {
      remove(targetId);
      return;
    }
    if (action === "closeOthers") {
      if (!canCloseOthers) {
        setAnnouncement("No other chats to close — only one tab is open.");
        return;
      }
      closeOthers(targetId);
      return;
    }
    if (action === "newChat") createChat();
  };

  const providerRef = useRef<HTMLSelectElement>(null);
  const modelFocused = useRef(false);
  const modelEnabled = Boolean(aiStatus?.modelTarget);
  useEffect(() => {
    if (!modelEnabled && modelFocused.current) {
      modelFocused.current = false;
      providerRef.current?.focus();
    }
  }, [modelEnabled]);
  const selectedModel = aiStatus?.selectedModel ?? "";
  const catalogModels = aiStatus?.models ?? [];
  const showModelLoading =
    modelEnabled &&
    Boolean(aiStatus?.modelsLoading) &&
    !selectedModel &&
    catalogModels.length === 0;
  const modelOptions = !modelEnabled
    ? [{ id: "", label: "CLI default" }]
    : showModelLoading
      ? [{ id: "", label: "Loading…" }]
      : catalogModels.length > 0
        ? catalogModels
        : [{ id: "", label: "Default" }];
  const modelListErrorId = aiStatus?.modelsError ? "canopy-model-list-error" : undefined;

  const commitModel = (value: string) => {
    if (value === selectedModel) {
      return;
    }
    if (modelEnabled && aiStatus?.modelRevision !== undefined) {
      postMessage({ type: "setAiModel", model: value, revision: aiStatus.modelRevision });
    }
  };

  const readDraft = useCallback(
    () => draftsRef.current.get(scopeKey) ?? emptyComposerDraft(),
    [scopeKey],
  );

  const clearDraftAfterSend = useCallback(() => {
    const current = readDraft();
    revokeDraftAttachments(current.attachments);
    const cleared = emptyComposerDraft();
    draftsRef.current.set(scopeKey, cleared);
    setDraft(cleared);
    setPendingSend(false);
  }, [readDraft, scopeKey]);

  /** Webview-local operational failure → native toast; keep draft.error for clear-on-edit. */
  const reportDraftError = useCallback(
    (current: ComposerDraft, message: string) => {
      notifyUser("error", message);
      persistDraft({ ...current, error: message });
    },
    [persistDraft],
  );

  const onHostMessage = useCallback(
    (message: ExtToWebviewMessage) => {
      if (message.type === "sendChatResult") {
        if (chatScopeKey(message.scope) !== scopeKey) {
          return;
        }
        if (message.ok) {
          clearDraftAfterSend();
          return;
        }
        // Host already toasts send failures; keep draft.error for clear-on-edit only.
        setPendingSend(false);
        const current = readDraft();
        persistDraft({
          ...current,
          error: message.error || "Could not send message.",
        });
        return;
      }

      if (message.type === "clipboardUrisResolved") {
        if (message.requestId !== uriRequestRef.current) {
          return;
        }
        uriRequestRef.current = undefined;
        void (async () => {
          const current = readDraft();
          const errors: string[] = [];
          const files: File[] = [];
          for (const file of message.files) {
            if (!file.ok) {
              errors.push(file.error);
              continue;
            }
            const blob = base64ToBlob(file.base64, file.mime);
            files.push(
              new File([blob], file.name, {
                type: file.mime || "application/octet-stream",
              }),
            );
          }
          if (files.length === 0 && errors.length === 0) {
            reportDraftError(current, "Clipboard had no usable image or file.");
            inputRef.current?.focus();
            return;
          }
          const staged = await stageFilesOntoDraft(current, files, {
            syntheticImageNames: false,
          });
          const allErrors = [...errors, ...staged.errors];
          if (allErrors.length > 0) {
            const message = allErrors.join(" ");
            notifyUser("error", message);
            persistDraft({ ...staged.draft, error: message });
          } else {
            persistDraft({ ...staged.draft, error: undefined });
          }
          if (staged.added > 0) {
            setAnnouncement(
              `Added ${staged.added} attachment${staged.added === 1 ? "" : "s"}`,
            );
          }
          inputRef.current?.focus();
        })();
      }
    },
    [clearDraftAfterSend, persistDraft, readDraft, reportDraftError, scopeKey],
  );

  useExtensionMessage(onHostMessage);

  const submit = () => {
    if (inputLocked) {
      return;
    }
    if (!canSubmitComposer(draft)) {
      return;
    }
    setPendingSend(true);
    void (async () => {
      try {
        const attachments =
          draft.attachments.length > 0
            ? await draftsToPayloads(draft.attachments)
            : undefined;
        postMessage({
          type: "sendChat",
          scope,
          text: draft.text,
          attachments,
        });
      } catch (err) {
        setPendingSend(false);
        reportDraftError(
          draft,
          err instanceof Error ? err.message : "Could not read attachments.",
        );
      }
    })();
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (inputLocked || !aiEnabled) {
      return;
    }
    const inspected = inspectPasteClipboard(event.clipboardData);
    if (inspected.mode === "text") {
      return;
    }
    event.preventDefault();

    if (inspected.mode === "uri-list") {
      const requestId = nextDraftId("uri");
      uriRequestRef.current = requestId;
      postMessage({
        type: "resolveClipboardUris",
        requestId,
        uris: inspected.uris,
      });
      return;
    }

    void (async () => {
      const current = readDraft();
      const staged = await stageFilesOntoDraft(current, inspected.files);
      if (staged.added === 0 && staged.errors.length === 0) {
        reportDraftError(current, "Clipboard had no usable image or file.");
      } else if (staged.errors.length > 0) {
        const message = staged.errors.join(" ");
        notifyUser("error", message);
        persistDraft({ ...staged.draft, error: message });
        if (staged.added > 0) {
          setAnnouncement(
            `Added ${staged.added} attachment${staged.added === 1 ? "" : "s"}`,
          );
        }
      } else {
        persistDraft({ ...staged.draft, error: undefined });
        if (staged.added > 0) {
          setAnnouncement(
            `Added ${staged.added} attachment${staged.added === 1 ? "" : "s"}`,
          );
        }
      }
      inputRef.current?.focus();
    })();
  };

  const onRemoveAttachment = (id: string) => {
    const target = draft.attachments.find((a) => a.id === id);
    const next = removeDraftAttachment(draft, id);
    persistDraft({ ...next, error: undefined });
    if (target) {
      setAnnouncement(`Removed ${target.name}`);
    }
    inputRef.current?.focus();
  };

  return (
    <div className={`chat-view ${compact ? "compact" : ""}`}>
      <div className="chat-header">
        <span className="scope-badge">{scopeLabel}</span>
        <div className="chat-controls">
          <label className="control">
            <span>Provider</span>
            <select
              value={aiStatus?.configuredProvider ?? "auto"}
              disabled={!aiEnabled || busy}
              onChange={(e) =>
                postMessage({
                  type: "setAiProvider",
                  provider: e.target.value as AiProviderChoice,
                })
              }
              ref={providerRef}
              aria-label="AI provider"
            >
              {(aiStatus?.providers ?? defaultProviders()).map((provider) => (
                <option
                  key={provider.id}
                  value={provider.id}
                  disabled={!provider.available && provider.id !== "auto"}
                >
                  {provider.label}
                </option>
              ))}
            </select>
          </label>
          <label className="control model-control">
            <span>Model</span>
            <select
              aria-label="AI model"
              aria-describedby={modelListErrorId}
              value={modelEnabled ? selectedModel : ""}
              disabled={!modelEnabled || !aiEnabled || busy}
              onChange={(event) => commitModel(event.target.value)}
              onFocus={() => { modelFocused.current = true; }}
              onBlur={() => { modelFocused.current = false; }}
            >
              {modelOptions.map((model) => (
                <option
                  key={`${model.id || "default"}`}
                  value={model.id}
                  disabled={showModelLoading}
                >
                  {model.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="chat-tabs" onContextMenu={(event) => openTabMenu(event)}>
        <div ref={tabs} className="chat-tab-list" role="tablist" aria-label={`${scopeLabel} chats`}>
          {threads.map((thread, index) => {
            const select = () =>
              postMessage({
                type: "selectChat",
                scope,
                chatId: thread.id,
              });
            return (
            <div
              key={thread.id}
              role="tab"
              id={`tab-${thread.id}`}
              aria-controls="chat-transcript"
              tabIndex={thread.id === tabStop ? 0 : -1}
              onFocus={() => setFocusedId(thread.id)}
              onKeyDown={(event) => {
                if (event.key === "Delete") {
                  event.preventDefault();
                  return remove(thread.id);
                }
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  return select();
                }
                const positions: Record<string, number> = {
                  ArrowLeft: (index + threads.length - 1) % threads.length,
                  ArrowRight: (index + 1) % threads.length,
                  Home: 0, End: threads.length - 1,
                };
                const next = positions[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const target = tabs.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next];
                target?.focus();
              }}
              className={`chat-tab ${thread.id === activeChatId ? "active" : ""}`}
              aria-selected={thread.id === activeChatId}
              onClick={select}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                remove(thread.id);
              }}
              onContextMenu={(event) => openTabMenu(event, thread.id)}
            >
              <Tooltip content={thread.title}>
                <span className="chat-tab-title">{thread.busy ? "… " : ""}{thread.title}</span>
              </Tooltip>
              <Tooltip content={`Delete chat ${thread.title}`}>
                <button
                  type="button"
                  className="chat-tab-close"
                  tabIndex={-1}
                  aria-label={`Delete chat ${thread.title}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    remove(thread.id);
                  }}
                >
                  ×
                </button>
              </Tooltip>
            </div>
            );
          })}
        </div>
        <button
          type="button"
          className="chat-tab add"
          title="New chat"
          aria-label="New chat"
          onClick={createChat}
        >
          +
        </button>
        <span className="chat-announcement" role="status">{announcement}</span>
        {tabMenu && (
          <ChatTabContextMenu
            x={tabMenu.x}
            y={tabMenu.y}
            closeOthersDisabled={!canCloseOthers}
            onAction={onTabMenuAction}
            onDismiss={dismissTabMenu}
          />
        )}
      </div>

      <div className="chat-messages" role="tabpanel" id="chat-transcript"
        aria-labelledby={activeChatId ? `tab-${activeChatId}` : undefined}
        onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
        }}>
        {!aiEnabled && !messages.length ? (
          <div className="empty ai-disabled">
            Enable canopy.ai.enabled in Settings to chat.
          </div>
        ) : messages.length === 0 ? (
          <div className="empty">
            {scope.kind === "general"
              ? "Ask about projects or extension settings — list, summarize, add, open, or tweak canopy.*. Enter sends. Paste screenshots or files to attach."
              : "Ask Canopy anything. Enter sends, Shift+Enter adds a new line. Paste screenshots or files to attach."}
          </div>
        ) : (
          messages.map((message, index) => {
            const workingIndex = busyWorkingIndex(messages, busy);
            return (
              <MessageBubble
                key={`${chatScopeKey(scope)}-${message.id}`}
                message={message}
                toolCalls={toolCalls}
                scope={scope}
                threads={threads}
                working={index === workingIndex}
              />
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <form className="chat-composer" onSubmit={onSubmit}>
        {draft.attachments.length > 0 ? (
          <div
            className="attachment-strip"
            role="list"
            aria-label="Staged attachments"
          >
            {draft.attachments.map((attachment) => (
              <AttachmentChip
                key={attachment.id}
                attachment={attachment}
                disabled={inputLocked}
                onRemove={() => onRemoveAttachment(attachment.id)}
              />
            ))}
          </div>
        ) : null}
        <div className="chat-composer-row">
          <textarea
            ref={inputRef}
            value={draft.text}
            onChange={(e) =>
              persistDraft({ ...draft, text: e.target.value, error: undefined })
            }
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={
              !aiEnabled
                ? "AI is disabled"
                : busy || pendingSend
                  ? "Assistant is working…"
                  : "Message Canopy…"
            }
            aria-label="Chat message"
            disabled={inputLocked}
            rows={2}
          />
          {busy ? (
            <button
              className="btn secondary"
              type="button"
              onClick={() => postMessage({ type: "stopChat", scope })}
            >
              Stop
            </button>
          ) : null}
        </div>
      </form>
      {aiStatus?.modelsError ? (
        <div className="chat-footnote" id={modelListErrorId}>
          Model list: {aiStatus.modelsError}
        </div>
      ) : null}
    </div>
  );
}

function AttachmentChip({
  attachment,
  disabled,
  onRemove,
}: {
  attachment: DraftAttachment;
  disabled: boolean;
  onRemove: () => void;
}) {
  const sizeLabel = formatBytes(attachment.size);
  return (
    <div
      className="attachment-chip"
      role="listitem"
      aria-label={`${attachment.name}, ${sizeLabel}`}
    >
      {attachment.kind === "image" && attachment.objectUrl ? (
        <img
          className="attachment-thumb"
          src={attachment.objectUrl}
          alt=""
        />
      ) : (
        <span className="attachment-file-glyph" aria-hidden="true">
          ▣
        </span>
      )}
      <span className="attachment-meta">
        <Tooltip content={attachment.name}>
          <span className="attachment-name">{attachment.name}</span>
        </Tooltip>
        <span className="attachment-size">{sizeLabel}</span>
      </span>
      <button
        type="button"
        className="attachment-remove"
        aria-label={`Remove ${attachment.name}`}
        disabled={disabled}
        onClick={onRemove}
      >
        ×
      </button>
    </div>
  );
}

function defaultProviders() {
  return [
    { id: "auto" as const, label: "Auto", available: true },
  ];
}

function lastAssistantIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "assistant") {
      return i;
    }
  }
  return -1;
}

function busyWorkingIndex(messages: ChatMessage[], busy: boolean): number {
  if (!busy || messages.length === 0) {
    return -1;
  }
  const lastIndex = messages.length - 1;
  const last = messages[lastIndex];
  if (last?.role === "think") {
    return lastIndex;
  }
  if (last?.role === "assistant") {
    const previous = messages[lastIndex - 1];
    const emptyAssistant =
      !last.content && !(last.toolCalls && last.toolCalls.length > 0);
    if (emptyAssistant && previous?.role === "think") {
      return lastIndex - 1;
    }
    return lastIndex;
  }
  return lastAssistantIndex(messages);
}

function MessageBubble({
  message,
  toolCalls,
  scope,
  threads,
  working = false,
}: {
  message: ChatMessage;
  toolCalls: Record<string, ToolCallRecord>;
  scope: ChatScope;
  threads: ChatThreadSummary[];
  working?: boolean;
}) {
  return (
    <div className={`chat-message ${message.role}${working ? " working" : ""}`}>
      <div className="role">
        {message.role}
        {message.role !== "think" && message.provider ? (
          <span className="provider-tag">{message.provider}</span>
        ) : null}
        {working ? (
          <span className="working-indicator" aria-live="polite">
            <span className="working-spinner" aria-hidden="true" />
            Working…
          </span>
        ) : null}
      </div>
      {message.interrupted && <strong>Interrupted</strong>}
      {message.content ? (
        <Markdown content={message.content} className="content" />
      ) : working ? (
        <div className="content working-placeholder" aria-hidden="true">
          <span className="working-dots">
            <span />
            <span />
            <span />
          </span>
        </div>
      ) : null}
      {message.role !== "think" && message.attachments && message.attachments.length > 0 ? (
        <div className="message-attachments" aria-label="Attachments">
          {message.attachments.map((attachment) => (
            <div key={attachment.id} className="message-attachment">
              {attachment.previewDataUrl ? (
                <img
                  className="message-attachment-thumb"
                  src={attachment.previewDataUrl}
                  alt=""
                />
              ) : null}
              <span className="message-attachment-name">{attachment.name}</span>
              <span className="message-attachment-size">
                {formatAttachmentSize(attachment.size)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {message.role !== "think" && (message.toolCalls ?? []).map((tc) => {
        const live = toolCalls[tc.id] ?? tc;
        return (
          <ToolCallCard
            key={live.id}
            toolCall={live}
            scope={scope}
            threads={threads}
          />
        );
      })}
    </div>
  );
}

const DELETE_CHAT_WARNING =
  "All messages will be lost and any running turn will be stopped.";

const CONFIRM_TOOL_WARNING =
  "This action requires confirmation and may permanently change chats or settings.";

function confirmTargetLabel(
  toolCall: ToolCallRecord,
  threads: ChatThreadSummary[],
): string | undefined {
  const chatId =
    typeof toolCall.args.chatId === "string" && toolCall.args.chatId.trim()
      ? toolCall.args.chatId.trim()
      : undefined;
  if (chatId) {
    const title = threads.find((t) => t.id === chatId)?.title;
    return title ? `“${title}”` : chatId;
  }
  if (toolCall.toolName === "canopy_close_other_chats") {
    const keep =
      typeof toolCall.args.keepChatId === "string" &&
      toolCall.args.keepChatId.trim()
        ? toolCall.args.keepChatId.trim()
        : undefined;
    if (keep) {
      const title = threads.find((t) => t.id === keep)?.title;
      return title
        ? `Close other chats (keep “${title}”)`
        : `Close other chats (keep ${keep})`;
    }
    return "Close other chat tabs";
  }
  const keys = Object.keys(toolCall.args);
  if (keys.length === 0) {
    return undefined;
  }
  try {
    return JSON.stringify(toolCall.args);
  } catch {
    return keys.join(", ");
  }
}

function ToolCallCard({
  toolCall,
  scope,
  threads,
}: {
  toolCall: ToolCallRecord;
  scope: ChatScope;
  threads: ChatThreadSummary[];
}) {
  const nameId = `tool-name-${toolCall.id}`;
  const warnId = `tool-warn-${toolCall.id}`;
  const awaiting = toolCall.status === "awaiting_approval";
  const targetLabel = awaiting
    ? confirmTargetLabel(toolCall, threads)
    : undefined;
  const warning =
    toolCall.toolName === "canopy_delete_chat"
      ? DELETE_CHAT_WARNING
      : CONFIRM_TOOL_WARNING;

  return (
    <div
      className="tool-card"
      role="group"
      aria-labelledby={nameId}
      {...(awaiting ? { "aria-live": "polite" as const } : {})}
    >
      <div className="tool-name" id={nameId}>
        {toolCall.toolName}
      </div>
      <div className="tool-status">Status: {toolCall.status}</div>
      {awaiting && targetLabel ? (
        <div className="tool-target">{targetLabel}</div>
      ) : null}
      {awaiting ? (
        <div className="tool-warning" id={warnId}>
          {warning}
        </div>
      ) : null}
      {toolCall.result ? (
        <Markdown content={toolCall.result} className="content" />
      ) : null}
      {toolCall.error ? (
        <Markdown content={toolCall.error} className="content" />
      ) : null}
      {awaiting ? (
        <div className="tool-actions">
          <button
            className="btn"
            type="button"
            aria-describedby={warnId}
            onClick={() =>
              postMessage({
                type: "approveToolCall",
                scope,
                toolCallId: toolCall.id,
              })
            }
          >
            Approve
          </button>
          <button
            className="btn secondary"
            type="button"
            onClick={() =>
              postMessage({
                type: "denyToolCall",
                scope,
                toolCallId: toolCall.id,
              })
            }
          >
            Deny
          </button>
        </div>
      ) : null}
    </div>
  );
}
