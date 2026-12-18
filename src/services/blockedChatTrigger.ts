/** Pure rising-edge helpers for FEAT-59 auto-investigate blocked graphs. No vscode/MCP. */

export const BLOCKED_TAB_TITLE_MAX = 48;

export interface BlockedGraphInput {
  id: string;
  name: string;
  blocked: boolean;
  blocker?: string | null;
  currentNode?: string | null;
  currentSpec?: string | null;
  queueId?: string | null;
  queueName?: string | null;
}

export interface InvestigatePromptFields {
  graphName: string;
  graphId: string;
  workdir: string;
  queueName?: string | null;
  queueId?: string | null;
  currentSpec?: string | null;
  currentNode?: string | null;
  blocker?: string | null;
}

export interface BlockedRisingEdge {
  projectHash: string;
  graph: BlockedGraphInput;
  dedupKey: string;
}

/** Dedup key: `(projectHash, graphId, blockerText)` with empty blocker as `""`. */
export function blockedDedupKey(
  projectHash: string,
  graphId: string,
  blockerText: string,
): string {
  return `${projectHash}\0${graphId}\0${blockerText}`;
}

/** Tab title `Blocked: {graphName}`, truncated to ~48 chars with ellipsis. */
export function blockedTabTitle(graphName: string): string {
  const full = `Blocked: ${graphName}`;
  if (full.length <= BLOCKED_TAB_TITLE_MAX) {
    return full;
  }
  return `${full.slice(0, BLOCKED_TAB_TITLE_MAX - 1)}…`;
}

function line(label: string, value: string | null | undefined): string | undefined {
  if (value == null) return undefined;
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  return `${label}: ${trimmed}`;
}

/** Exact FR4 investigate prompt; omit a field line only when value is null/empty. */
export function buildInvestigatePrompt(fields: InvestigatePromptFields): string {
  const lines: string[] = [
    `Graph \`${fields.graphName}\` (\`${fields.graphId}\`) is blocked.`,
    `Workdir: ${fields.workdir}`,
  ];

  const queueName = fields.queueName?.trim();
  const queueId = fields.queueId?.trim();
  if (queueName && queueId) {
    lines.push(`Queue: ${queueName} (${queueId})`);
  } else if (queueName) {
    lines.push(`Queue: ${queueName}`);
  } else if (queueId) {
    lines.push(`Queue: (${queueId})`);
  }

  const currentSpec = line("Current spec", fields.currentSpec);
  if (currentSpec) lines.push(currentSpec);
  const currentNode = line("Current node", fields.currentNode);
  if (currentNode) lines.push(currentNode);
  const blocker = line("Blocker", fields.blocker);
  if (blocker) lines.push(blocker);

  lines.push(
    "",
    "Investigate this blocker using live Canopy graph/queue/spec state. Propose a concrete solution.",
    "",
    "If the solution is an obvious easy fix — local code or config change, no destructive git/publish, no ambiguous product decision, and verifiable with the project's usual typecheck/tests — apply the fix, verify, then continue the blocked graph run (`graph_control continue` for that graph when it is paused/blocked and safe to resume; never duplicate queue entries; never reset active work without cause). Report what you changed and the continue result.",
    "",
    "If the fix is not obviously easy, stop after the proposal. Leave the graph blocked. Do not invent run IDs.",
  );

  return lines.join("\n");
}

/**
 * Detect not-blocked→blocked (and first-seen already blocked) transitions.
 * Updates `prevBlocked` always. Adds fired keys only for returned edges.
 * When a graph is unblocked, drops all fired keys for `(projectHash, graphId, *)`.
 */
export function detectBlockedTransitions(
  projectHash: string,
  graphs: readonly BlockedGraphInput[],
  prevBlocked: Map<string, boolean>,
  firedKeys: Set<string>,
): BlockedRisingEdge[] {
  const fires: BlockedRisingEdge[] = [];

  for (const graph of graphs) {
    if (!graph.id) continue;
    const isBlocked = Boolean(graph.blocked);
    const wasBlocked = prevBlocked.get(graph.id);

    if (!isBlocked) {
      clearFiredForGraph(firedKeys, projectHash, graph.id);
      prevBlocked.set(graph.id, false);
      continue;
    }

    const blockerText = graph.blocker ?? "";
    const dedupKey = blockedDedupKey(projectHash, graph.id, blockerText);
    const rising = wasBlocked !== true;

    prevBlocked.set(graph.id, true);

    if (!rising || firedKeys.has(dedupKey)) {
      continue;
    }

    firedKeys.add(dedupKey);
    fires.push({ projectHash, graph, dedupKey });
  }

  return fires;
}

function clearFiredForGraph(
  firedKeys: Set<string>,
  projectHash: string,
  graphId: string,
): void {
  const prefix = `${projectHash}\0${graphId}\0`;
  for (const key of [...firedKeys]) {
    if (key.startsWith(prefix)) {
      firedKeys.delete(key);
    }
  }
}
