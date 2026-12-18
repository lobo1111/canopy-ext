import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import { createPortal } from "react-dom";

const useIsoLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

export interface TooltipProps {
  /** Bubble copy. Empty / undefined → children only (no describedby, no bubble). */
  content?: string;
  /** Stable id for aria-describedby / sr-only twin. */
  id?: string;
  children: ReactElement;
}

function composeRefs<T>(...refs: Array<Ref<T> | undefined>) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === "function") ref(node);
      else (ref as { current: T | null }).current = node;
    }
  };
}

function positionNear(trigger: DOMRect, bubble: DOMRect): { top: number; left: number } {
  const gap = 4;
  const margin = 8;
  let top = trigger.bottom + gap;
  let left = trigger.left;
  if (top + bubble.height > window.innerHeight - margin) {
    top = trigger.top - bubble.height - gap;
  }
  left = Math.max(margin, Math.min(left, window.innerWidth - bubble.width - margin));
  top = Math.max(margin, Math.min(top, window.innerHeight - bubble.height - margin));
  return { top, left };
}

/**
 * Floating bubble on hover / keyboard focus. Uses editorWidget tokens via `.canopy-tooltip`.
 * Disabled / aria-disabled triggers still open (disable reasons are the copy).
 */
export function Tooltip({ content, id: idProp, children }: TooltipProps) {
  const reactId = useId();
  const tooltipId = idProp ?? `canopy-tt-${reactId.replace(/:/g, "")}`;
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>();
  const triggerRef = useRef<HTMLElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const canPortal = typeof document !== "undefined";

  useIsoLayoutEffect(() => {
    if (!content) return;
    const el = triggerRef.current;
    if (!el) return;
    const show = () => setOpen(true);
    const hide = () => setOpen(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.activeElement !== el) return;
      event.preventDefault();
      setOpen(false);
    };
    el.addEventListener("pointerenter", show);
    el.addEventListener("pointerleave", hide);
    el.addEventListener("focus", show);
    el.addEventListener("blur", hide);
    el.addEventListener("keydown", onKeyDown);
    return () => {
      el.removeEventListener("pointerenter", show);
      el.removeEventListener("pointerleave", hide);
      el.removeEventListener("focus", show);
      el.removeEventListener("blur", hide);
      el.removeEventListener("keydown", onKeyDown);
    };
  }, [content]);

  useIsoLayoutEffect(() => {
    if (!open) {
      setCoords(undefined);
      return;
    }
    const update = () => {
      const trigger = triggerRef.current;
      const bubble = bubbleRef.current;
      if (!trigger || !bubble) return;
      setCoords(positionNear(trigger.getBoundingClientRect(), bubble.getBoundingClientRect()));
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open, content]);

  if (!content || !isValidElement(children)) {
    return children;
  }

  const child = children as ReactElement & { ref?: Ref<HTMLElement> };
  const describedBy = [child.props["aria-describedby"], tooltipId].filter(Boolean).join(" ");

  // FEAT-63: never stack native title chrome on a Tooltip trigger.
  const merged = cloneElement(child, {
    ref: composeRefs(triggerRef, child.ref),
    "aria-describedby": describedBy,
    title: undefined,
  });

  const described = (
    <span id={tooltipId} className="sr-only">
      {content}
    </span>
  );

  const bubble = open ? (
    <div
      ref={bubbleRef}
      className="canopy-tooltip"
      role="tooltip"
      aria-hidden="true"
      style={coords ? { top: coords.top, left: coords.left } : { visibility: "hidden", top: 0, left: 0 }}
    >
      {content}
    </div>
  ) : null;

  return (
    <>
      {merged}
      {canPortal ? createPortal(described, document.body) : described}
      {canPortal && bubble ? createPortal(bubble, document.body) : null}
    </>
  );
}
