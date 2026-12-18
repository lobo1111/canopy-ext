import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

export type ChatTabMenuAction = "close" | "closeOthers" | "newChat";

export interface ChatTabContextMenuProps {
  x: number;
  y: number;
  closeOthersDisabled: boolean;
  onAction: (action: ChatTabMenuAction) => void;
  onDismiss: () => void;
}

export function ChatTabContextMenu({
  x,
  y,
  closeOthersDisabled,
  onAction,
  onDismiss,
}: ChatTabContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();

    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onDismiss();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismiss();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onDismiss]);

  const items: Array<{
    action: ChatTabMenuAction;
    label: string;
    disabled?: boolean;
  }> = [
    { action: "close", label: "Close" },
    { action: "closeOthers", label: "Close others", disabled: closeOthersDisabled },
    { action: "newChat", label: "New chat" },
  ];

  const focusItem = (index: number) => {
    const nodes = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    nodes?.[index]?.focus();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const nodes = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (!nodes?.length) return;
    const current = Array.from(nodes).indexOf(event.target as HTMLElement);
    const positions: Record<string, number> = {
      ArrowDown: (current + 1) % nodes.length,
      ArrowUp: (current + nodes.length - 1) % nodes.length,
      Home: 0,
      End: nodes.length - 1,
    };
    const next = positions[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focusItem(next);
  };

  return (
    <div
      ref={menuRef}
      className="chat-tab-menu"
      role="menu"
      aria-label="Chat tab actions"
      style={{ left: x, top: y }}
      onKeyDown={onMenuKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          className="chat-tab-menu-item"
          tabIndex={-1}
          aria-disabled={item.disabled || undefined}
          onClick={() => onAction(item.action)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
