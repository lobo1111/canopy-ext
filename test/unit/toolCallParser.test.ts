import { describe, expect, it } from "vitest";
import { extractToolCallsFromText } from "../../src/skills/toolCallParser";
import {
  resolveGeneralSkillPrompt,
  DEFAULT_GENERAL_PROJECTS_SKILL,
} from "../../src/skills/generalProjectsSkill";
import {
  resolveProjectSkillPrompt,
  DEFAULT_PROJECT_SKILL,
} from "../../src/skills/projectSkill";

describe("extractToolCallsFromText", () => {
  it("extracts tool blocks and strips them from content", () => {
    const raw = [
      "Opening the project now.",
      "<<<TOOL",
      '{"name":"canopy_open_item","args":{"itemId":"abc123"}}',
      "TOOL>>>",
    ].join("\n");

    const parsed = extractToolCallsFromText(raw);
    expect(parsed.content).toBe("Opening the project now.");
    expect(parsed.toolCalls).toHaveLength(1);
    expect(parsed.toolCalls[0]).toMatchObject({
      name: "canopy_open_item",
      args: { itemId: "abc123" },
    });
  });

  it("supports multiple tool blocks", () => {
    const raw = `
<<<TOOL
{"name":"canopy_refresh","args":{}}
TOOL>>>
<<<TOOL
{"name":"canopy_list_projects","arguments":{}}
TOOL>>>
`;
    const parsed = extractToolCallsFromText(raw);
    expect(parsed.toolCalls.map((t) => t.name)).toEqual([
      "canopy_refresh",
      "canopy_list_projects",
    ]);
  });
});

describe("resolveGeneralSkillPrompt", () => {
  it("returns undefined when disabled", () => {
    expect(
      resolveGeneralSkillPrompt({
        enabled: false,
        prompt: "custom",
        includeProjectSnapshot: true,
        includeSettingsSnapshot: true,
      }),
    ).toBeUndefined();
  });

  it("uses the built-in skill when prompt is empty", () => {
    expect(
      resolveGeneralSkillPrompt({
        enabled: true,
        prompt: "  ",
        includeProjectSnapshot: true,
        includeSettingsSnapshot: true,
      }),
    ).toBe(DEFAULT_GENERAL_PROJECTS_SKILL);
  });

  it("uses a custom prompt when provided", () => {
    expect(
      resolveGeneralSkillPrompt({
        enabled: true,
        prompt: "Custom skill",
        includeProjectSnapshot: false,
        includeSettingsSnapshot: false,
      }),
    ).toBe("Custom skill");
  });
});

describe("resolveProjectSkillPrompt", () => {
  it("returns undefined when disabled", () => {
    expect(
      resolveProjectSkillPrompt({
        enabled: false,
        prompt: "custom",
      }),
    ).toBeUndefined();
  });

  it("uses the built-in skill when prompt is empty", () => {
    expect(
      resolveProjectSkillPrompt({
        enabled: true,
        prompt: "  ",
      }),
    ).toBe(DEFAULT_PROJECT_SKILL);
  });

  it("uses a custom prompt when provided", () => {
    expect(
      resolveProjectSkillPrompt({
        enabled: true,
        prompt: "Custom project skill",
      }),
    ).toBe("Custom project skill");
  });
});
