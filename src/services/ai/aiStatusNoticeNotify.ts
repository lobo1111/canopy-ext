/**
 * Pure rising-edge helper for FIX-32 AI status notice → FEAT-53 host notify.
 * No vscode imports — host wires notify after observe.
 */

export type AiStatusNoticeLevel = "error" | "warn";

export interface ObserveAiStatusNoticeResult {
  /** Value to keep as the next `prev` for dedupe. */
  nextPrev: string | undefined;
  /** Present only when a toast should fire for this transition. */
  level?: AiStatusNoticeLevel;
  message?: string;
}

/** Runtime / unavailable cues → error toast; otherwise config-only → warn. */
const RUNTIME_ERROR_CUES = [
  "failed:",
  "unavailable",
  "missing",
  "disabled",
  "auto found no available",
  "ai is disabled",
] as const;

export function classifyAiStatusNotice(notice: string): AiStatusNoticeLevel {
  const lower = notice.toLowerCase();
  if (RUNTIME_ERROR_CUES.some((cue) => lower.includes(cue))) {
    return "error";
  }
  return "warn";
}

/**
 * Rising-edge / changed non-empty notice → toast once per distinct text.
 * Same text republished → no toast. Cleared notice forgets prior text so the
 * next distinct (or same-after-clear) may toast again.
 */
export function observeAiStatusNotice(
  prev: string | undefined,
  next: string | undefined,
): ObserveAiStatusNoticeResult {
  const trimmed = next?.trim() || undefined;
  if (!trimmed) {
    return { nextPrev: undefined };
  }
  if (trimmed === prev) {
    return { nextPrev: prev };
  }
  return {
    nextPrev: trimmed,
    level: classifyAiStatusNotice(trimmed),
    message: trimmed,
  };
}
