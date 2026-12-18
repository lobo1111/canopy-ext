import { beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../src/constants";
import { buildCliPrompt } from "../src/services/ai/promptBuilder";
import type { ProjectService } from "../src/services/projectService";
import type { ProjectOverviewService } from "../src/services/projectOverviewService";

const settingsStore: Record<string, unknown> = {
  [SETTINGS.chatProjectSkillEnabled]: true,
  [SETTINGS.chatProjectSkillPrompt]: "",
  [SETTINGS.chatGeneralSkillEnabled]: true,
  [SETTINGS.chatGeneralSkillPrompt]: "GENERAL_ONLY_SKILL",
  [SETTINGS.chatGeneralSkillIncludeSnapshot]: false,
  [SETTINGS.chatGeneralSkillIncludeSettingsSnapshot]: false,
};

const get = vi.fn((key: string, defaultValue?: unknown) => {
  if (Object.prototype.hasOwnProperty.call(settingsStore, key)) {
    return settingsStore[key];
  }
  return defaultValue;
});

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get }),
  },
}));

vi.mock("../src/skills/projectSnapshot", () => ({
  buildProjectSnapshotText: vi.fn(async () => "PROJECT_SNAPSHOT"),
}));

vi.mock("../src/services/extensionSettings", () => ({
  formatSettingsSnapshot: vi.fn(() => "SETTINGS_SNAPSHOT"),
}));

const projects = {} as ProjectService;
const overview = {} as ProjectOverviewService;

const contextScope = {
  kind: "context" as const,
  contextId: "hash-1",
  label: "Demo Project",
};

describe("projectSkill", () => {
  beforeEach(() => {
    get.mockClear();
    settingsStore[SETTINGS.chatProjectSkillEnabled] = true;
    settingsStore[SETTINGS.chatProjectSkillPrompt] = "";
    settingsStore[SETTINGS.chatGeneralSkillEnabled] = true;
    settingsStore[SETTINGS.chatGeneralSkillPrompt] = "GENERAL_ONLY_SKILL";
    settingsStore[SETTINGS.chatGeneralSkillIncludeSnapshot] = false;
    settingsStore[SETTINGS.chatGeneralSkillIncludeSettingsSnapshot] = false;
  });

  it("trims outer whitespace and preserves internal newlines", async () => {
    settingsStore[SETTINGS.chatProjectSkillPrompt] = "Line A\n\nLine B  ";
    const { buildSkillContext } = await import("../src/skills/skillContext");
    const result = await buildSkillContext({
      scope: contextScope,
      projects,
      overview,
    });
    expect(result).toBe("Line A\n\nLine B");
  });

  it("uses the built-in project skill when prompt is empty or whitespace", async () => {
    const { DEFAULT_PROJECT_SKILL } = await import("../src/skills/projectSkill");
    const { buildSkillContext } = await import("../src/skills/skillContext");

    settingsStore[SETTINGS.chatProjectSkillPrompt] = "";
    expect(
      await buildSkillContext({ scope: contextScope, projects, overview }),
    ).toBe(DEFAULT_PROJECT_SKILL);

    settingsStore[SETTINGS.chatProjectSkillPrompt] = "   \n  ";
    expect(
      await buildSkillContext({ scope: contextScope, projects, overview }),
    ).toBe(DEFAULT_PROJECT_SKILL);

    const withDefault = buildCliPrompt({
      scope: contextScope,
      messages: [
        {
          id: "u1",
          role: "user",
          content: "hello",
          timestamp: 1,
        },
      ],
      tools: [],
      skillContext: DEFAULT_PROJECT_SKILL,
    });
    expect(withDefault).toContain("Skill context:");
    expect(withDefault).toContain(DEFAULT_PROJECT_SKILL);

    const omitted = buildCliPrompt({
      scope: contextScope,
      messages: [
        {
          id: "u1",
          role: "user",
          content: "hello",
          timestamp: 1,
        },
      ],
      tools: [],
      skillContext: undefined,
    });
    expect(omitted).not.toContain("Skill context:");
  });

  it("returns undefined when projectSkill is disabled", async () => {
    settingsStore[SETTINGS.chatProjectSkillEnabled] = false;
    settingsStore[SETTINGS.chatProjectSkillPrompt] = "Should not appear";
    const { buildSkillContext } = await import("../src/skills/skillContext");
    expect(
      await buildSkillContext({ scope: contextScope, projects, overview }),
    ).toBeUndefined();
  });

  it("picks up prompt edits between sends without reload", async () => {
    const { buildSkillContext } = await import("../src/skills/skillContext");

    settingsStore[SETTINGS.chatProjectSkillPrompt] = "Version One";
    const first = await buildSkillContext({
      scope: contextScope,
      projects,
      overview,
    });

    settingsStore[SETTINGS.chatProjectSkillPrompt] = "Version Two";
    const second = await buildSkillContext({
      scope: contextScope,
      projects,
      overview,
    });

    expect(first).toBe("Version One");
    expect(second).toBe("Version Two");
    expect(first).not.toBe(second);
  });

  it("includes skill context exactly once in the assembled CLI prompt", async () => {
    settingsStore[SETTINGS.chatProjectSkillPrompt] = "Project instructions\nKeep concise";
    const { buildSkillContext } = await import("../src/skills/skillContext");
    const skillContext = await buildSkillContext({
      scope: contextScope,
      projects,
      overview,
    });

    const historyText = "earlier turn about the API";
    const userText = "what should I do next?";
    const prompt = buildCliPrompt({
      scope: contextScope,
      messages: [
        {
          id: "u0",
          role: "user",
          content: historyText,
          timestamp: 1,
        },
        {
          id: "a0",
          role: "assistant",
          content: "prior reply",
          timestamp: 2,
        },
        {
          id: "u1",
          role: "user",
          content: userText,
          timestamp: 3,
        },
      ],
      tools: [],
      cwd: "/tmp/demo-project",
      skillContext,
    });

    expect(prompt.match(/Skill context:/g)).toHaveLength(1);
    expect(prompt).toContain("Project instructions\nKeep concise");
    expect(prompt).toContain(historyText);
    expect(prompt).toContain(userText);
    expect(prompt).toContain("/tmp/demo-project");
    expect(prompt).toContain("Demo Project");
  });

  it("isolates project, general, and item skill resolution", async () => {
    settingsStore[SETTINGS.chatProjectSkillPrompt] = "PROJECT_PROMPT_ONLY";
    settingsStore[SETTINGS.chatGeneralSkillPrompt] = "GENERAL_ONLY_SKILL";
    settingsStore[SETTINGS.chatGeneralSkillIncludeSnapshot] = true;
    settingsStore[SETTINGS.chatGeneralSkillIncludeSettingsSnapshot] = true;

    const { buildSkillContext } = await import("../src/skills/skillContext");

    const contextSkill = await buildSkillContext({
      scope: contextScope,
      projects,
      overview,
    });
    expect(contextSkill).toBe("PROJECT_PROMPT_ONLY");
    expect(contextSkill).not.toContain("GENERAL_ONLY_SKILL");
    expect(contextSkill).not.toContain("PROJECT_SNAPSHOT");
    expect(contextSkill).not.toContain("SETTINGS_SNAPSHOT");

    const generalSkill = await buildSkillContext({
      scope: { kind: "general" },
      projects,
      overview,
    });
    expect(generalSkill).toContain("GENERAL_ONLY_SKILL");
    expect(generalSkill).toContain("PROJECT_SNAPSHOT");
    expect(generalSkill).toContain("SETTINGS_SNAPSHOT");
    expect(generalSkill).not.toContain("PROJECT_PROMPT_ONLY");

    const itemSkill = await buildSkillContext({
      scope: { kind: "item", itemId: "item-1", label: "Item" },
      projects,
      overview,
    });
    expect(itemSkill).toBeUndefined();
  });
});

describe("project release guidance", () => {
  it.each([["custom instructions", true], ["", true], ["disabled prompt", false]] as const)(
    "keeps routing independent of project prompt %s", async (custom, enabled) => {
      settingsStore[SETTINGS.chatProjectSkillEnabled] = enabled;
      settingsStore[SETTINGS.chatProjectSkillPrompt] = custom;
      const { buildSkillContext } = await import("../src/skills/skillContext");
      const skillContext = await buildSkillContext({ scope: contextScope, projects, overview });
      const prompt = buildCliPrompt({ scope: contextScope, messages: [], tools: [], skillContext });
      expect(prompt.match(/Only start a release/g)).toHaveLength(1);
      expect(prompt).toContain("explicit current request");
      expect(prompt).toContain("live executions, queue");
      expect(prompt).toContain("paused runs and all approval gates");
      expect(prompt).toContain("stop and ask for direction");
      expect(prompt).toContain("Never fall back to manual publishing");
      expect(prompt).not.toMatch(/\bRelease\b|patch|Marketplace|Open VSX|canopy-ext/);
      if (custom) expect(prompt.includes(custom)).toBe(enabled);
    },
  );

  it("omits project guidance outside project chats", () => {
    for (const scope of [{ kind: "general" }, { kind: "item", itemId: "x", label: "X" }] as const) {
      const prompt = buildCliPrompt({ scope, messages: [], tools: [], repositoryInstructions: "PRIVATE" });
      expect(prompt).not.toMatch(/PRIVATE|Only start a release/);
    }
  });
});
