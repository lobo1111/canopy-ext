import type { ChatMessage, ChatScope } from "@shared/protocol";
import type { AiAttachmentFile, AiToolDefinition } from "./types";
import { CANOPY_CHAT_MCP_SERVER } from "./chatToolBridgeMcp";

const projectGuidance = [
  "Follow the selected workdir's root AGENTS.md if present. If not already loaded, read it once before acting.",
  "Only start a release on an explicit current request. Questions, history and examples never authorize a start.",
  "Discover non-archived Canopy release graphs for this exact workdir. Prefer the existing graph and inspect its definition.",
  "Check live executions, queue, blockers and competing checkout writers. Preserve queued, active, blocked and paused runs and all approval gates. Report existing run IDs.",
  "Recheck immediately before starting once. Reconcile uncertain starts (including provider retries or fallback) against live state before retrying. Never duplicate a run.",
  "If the graph, permissions or state are missing, ambiguous or unavailable, stop and ask for direction. Never fall back to manual publishing without explicit instruction.",
].join("\n");

export function buildCliPrompt(input: {
  scope: ChatScope;
  messages: ChatMessage[];
  tools: AiToolDefinition[];
  cwd?: string;
  skillContext?: string;
  repositoryInstructions?: string;
  attachmentFiles?: AiAttachmentFile[];
  /** When true, instruct the agent to call MCP tools directly this turn. */
  toolBridgeEnabled?: boolean;
}): string {
  const sections: string[] = [
    "You are the Canopy assistant inside a VS Code extension chat.",
    `Chat scope: ${describeScope(input.scope)}`,
    input.cwd ? `Working directory (Canopy project workdir): ${input.cwd}` : "",
    input.skillContext?.trim()
      ? `Skill context:\n${input.skillContext.trim()}`
      : "Respond helpfully. Prefer concise answers unless the user asks for detail.",
  ].filter(Boolean);

  if (input.scope.kind === "context") {
    sections.push(projectGuidance);
    if (input.repositoryInstructions?.trim()) {
      sections.push(`Root AGENTS.md (already loaded):\n${input.repositoryInstructions}`);
    }
  }

  if (input.tools.length > 0) {
    sections.push(
      input.toolBridgeEnabled
        ? [
            `Canopy exposes local extension tools via the MCP server \`${CANOPY_CHAT_MCP_SERVER}\`.`,
            "Call those MCP tools directly during this turn when needed.",
            "Do not emit <<<TOOL>>> transcript blocks for Canopy tools — they are not executed.",
            "Available tools:",
            ...input.tools.map(
              (tool) => `- ${tool.name}: ${tool.description}`,
            ),
          ].join("\n")
        : [
            "Canopy also exposes local extension tools, but this CLI turn cannot invoke them directly.",
            "If a Canopy tool would help, describe which one and what arguments to use.",
            "Available tools:",
            ...input.tools.map(
              (tool) => `- ${tool.name}: ${tool.description}`,
            ),
          ].join("\n"),
    );
  }

  const history = input.messages
    .filter((message) => message.role !== "system" && message.role !== "think")
    .map((message) => formatMessage(message))
    .join("\n\n");

  if (history) {
    sections.push(`Conversation so far:\n${history}`);
  }

  const lastUser = [...input.messages].reverse().find((m) => m.role === "user");
  if (lastUser) {
    const request = lastUser.content.trim()
      ? lastUser.content
      : "(User sent attachments with no text.)";
    sections.push(`Current user request:\n${request}`);
  }

  const attachmentSection = formatAttachmentSection(input.attachmentFiles);
  if (attachmentSection) {
    sections.push(attachmentSection);
  }

  return sections.join("\n\n");
}

export function formatAttachmentSection(
  files: AiAttachmentFile[] | undefined,
): string | undefined {
  if (!files || files.length === 0) {
    return undefined;
  }

  const images = files.filter((f) => f.kind === "image");
  const texts = files.filter((f) => f.kind === "text");
  const parts: string[] = [];

  if (images.length > 0) {
    parts.push(
      [
        "Attached images (read these files):",
        ...images.map((f) => `- ${f.name}: ${f.absolutePath}`),
      ].join("\n"),
    );
  }

  if (texts.length > 0) {
    parts.push(
      [
        "Attached text files:",
        ...texts.map((f) => {
          const body = f.textContent ?? "";
          return `### file: ${f.name}\n\`\`\`\n${body}\n\`\`\``;
        }),
      ].join("\n\n"),
    );
  }

  return parts.join("\n\n");
}

function describeScope(scope: ChatScope): string {
  switch (scope.kind) {
    case "general":
      return "general Canopy chat";
    case "context":
      return `context chat for "${scope.label}" (id: ${scope.contextId})`;
    case "item":
      return `item chat for "${scope.label}" (id: ${scope.itemId})`;
  }
}

function formatMessage(message: ChatMessage): string {
  const role = message.role.toUpperCase();
  const toolNote =
    message.toolCalls && message.toolCalls.length > 0
      ? `\n[toolCalls: ${message.toolCalls
          .map((tc) => `${tc.toolName}:${tc.status}`)
          .join(", ")}]`
      : "";
  const attachmentNote =
    message.attachments && message.attachments.length > 0
      ? `\n[attachments: ${message.attachments
          .map((a) => `${a.name} (${a.mime})`)
          .join(", ")}]`
      : "";
  return `${role}: ${message.content}${attachmentNote}${toolNote}`;
}
