import type { QueueChange, QueueMember } from "./protocol";

export type Source = Pick<QueueChange, "action" | "specId">;

// Gaps refer to the original list. Lifting the source shifts later gaps left.
export function canMoveToGap(active: readonly QueueMember[], from: number, gap: number) {
  if (!Number.isInteger(from) || !active[from] ||
      !Number.isInteger(gap) || gap < 0 || gap > active.length) return false;
  const to = gap > from ? gap - 1 : gap;
  if (to === from) return false;
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
    if (active[i].status !== "pending") return false;
  }
  return true;
}

export function dropIntent(active: readonly QueueMember[], source: Source, gap: number,
  expected = active.map(member => member.id)) {
  const from = active.findIndex(member => member.id === source.specId);
  if (source.action === "add") {
    if (from >= 0 || expected.includes(source.specId) || !Number.isInteger(gap) || gap < 0 || gap > active.length) return;
  } else if (!canMoveToGap(active, from, gap)) return;
  return { ...source, expected, beforeSpecId: active[gap]?.id ?? null };
}
