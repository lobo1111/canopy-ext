import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMessage } from "@shared/protocol";
import { ChatView } from "./components/ChatView";
import { upsertChatMessage } from "./App";

const think: ChatMessage = {
  id: "t1",
  role: "think",
  content: "Checking specs",
  timestamp: 2,
};
const assistant: ChatMessage = {
  id: "a1",
  role: "assistant",
  content: "hello",
  timestamp: 3,
};
const user: ChatMessage = {
  id: "u1",
  role: "user",
  content: "hi",
  timestamp: 1,
};

function bubbles(html: string): string[] {
  return [...html.matchAll(/class="chat-message ([^"]+)"/g)].map((match) => match[1] ?? "");
}

it("renders a think bubble separately from the assistant outcome", () => {
  const html = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[user, think, assistant]}
    />,
  );
  expect(html).toContain("chat-message think");
  expect(html).toContain("Checking specs");
  expect(html).toContain(">think<");
  const thinkBlock = html.split('class="chat-message think"')[1]?.split('class="chat-message')[0] ?? "";
  const assistantBlock = html.split('class="chat-message assistant"')[1] ?? "";
  expect(thinkBlock).toContain("Checking specs");
  expect(assistantBlock).toContain("hello");
  expect(assistantBlock).not.toContain("Checking specs");
});

it("places Working on a live think, empty assistant after think, and assistant with outcome or tools", () => {
  const liveThink = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      busy
      messages={[user, { ...think, content: "Checking specs" }]}
    />,
  );
  expect(liveThink).toMatch(/chat-message think working[\s\S]*Working/);
  expect(liveThink).not.toMatch(/chat-message assistant working/);

  const emptyAssistant = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      busy
      messages={[user, think, { ...assistant, content: "" }]}
    />,
  );
  expect(emptyAssistant).toMatch(/chat-message think working/);
  expect(emptyAssistant).not.toMatch(/chat-message assistant working/);

  const outcome = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      busy
      messages={[user, think, assistant]}
    />,
  );
  expect(outcome).toMatch(/chat-message assistant working/);
  expect(outcome).not.toMatch(/chat-message think working/);

  const tools = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "context", contextId: "a", label: "Alpha" }}
      busy
      messages={[
        user,
        think,
        {
          ...assistant,
          content: "",
          toolCalls: [{
            id: "tc1",
            toolName: "codex_approval",
            args: {},
            status: "awaiting_approval",
          }],
        },
      ]}
    />,
  );
  expect(tools).toMatch(/chat-message assistant working/);
  expect(tools).not.toMatch(/chat-message think working/);
});

it("uses think chrome tokens and keeps General and Project Chat markup aligned", () => {
  const css = readFileSync(new URL("./styles/vscode.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.chat-message\.think\s*\{/);
  expect(css).toContain("--canopy-description");
  expect(css).toContain("--canopy-list-hover");
  expect(css).toMatch(/\.chat-message\.think[\s\S]*--canopy-list-hover/);
  expect(css).not.toMatch(/\.chat-message\.think[\s\S]{0,200}#888/);
  expect(css).not.toMatch(/\.chat-message\.think[^{]*\{[^}]*\bgrey\b/);

  for (const scope of [
    { kind: "general" as const },
    { kind: "context" as const, contextId: "a", label: "Alpha" },
  ]) {
    const html = renderToStaticMarkup(
      <ChatView scope={scope} messages={[user, think, assistant]} />,
    );
    expect(html).toContain("chat-message think");
    expect(html).toContain("Checking specs");
  }
});

it("shows Interrupted on a persisted think bubble", () => {
  const html = renderToStaticMarkup(
    <ChatView
      scope={{ kind: "general" }}
      messages={[user, { ...think, interrupted: true }, assistant]}
    />,
  );
  expect(html).toContain("Interrupted");
  expect(html).toContain("Checking specs");
});

it("inserts a live think before the trailing assistant so DOM order stays user, think, assistant", () => {
  const liveAssistant: ChatMessage = { ...assistant, content: "" };
  const afterAssistant = upsertChatMessage([user, liveAssistant], think);
  expect(afterAssistant.map((message) => message.role)).toEqual(["user", "think", "assistant"]);
  const html = renderToStaticMarkup(
    <ChatView scope={{ kind: "general" }} messages={afterAssistant} busy />,
  );
  expect(bubbles(html)).toEqual(["user", "think working", "assistant"]);
  expect(html.indexOf("Checking specs")).toBeLessThan(html.indexOf("chat-message assistant"));
});
