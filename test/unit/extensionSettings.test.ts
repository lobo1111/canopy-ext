import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it, vi, beforeEach, onTestFinished } from "vitest";

import manifest from "../../package.json";

const update = vi.fn(async () => undefined);
const get = vi.fn((key: string) => {
  if (key === "canopy.ai.provider") {
    return "auto";
  }
  if (key === "canopy.ai.enabled") {
    return true;
  }
  return undefined;
});
const inspect = vi.fn((relative: string) => ({
  defaultValue: relative === "ai.provider" ? "auto" : undefined,
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: (section?: string) => {
      if (section === "canopy") {
        return { update, inspect };
      }
      return { get, update, inspect };
    },
  },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  extensions: {
    getExtension: vi.fn((id: string) =>
      id === `${manifest.publisher}.${manifest.name}` ? { packageJSON: manifest } : undefined,
    ),
  },
}));

describe("extensionSettings", () => {
  beforeEach(() => {
    update.mockClear();
    get.mockClear();
  });

  it("reads the empty project prompt and description from the published extension", async () => {
    const { getCanopySetting } = await import("../../src/services/extensionSettings");
    expect(`${manifest.publisher}.${manifest.name}`).toBe("lobo1111.canopy-ext");
    expect(getCanopySetting("canopy.chat.projectSkill.prompt")).toMatchObject({
      defaultValue: "",
      description: expect.stringMatching(/built-in default/i),
    });
  });

  it("keeps known settings available when extension metadata is missing", async () => {
    const { extensions } = await import("vscode");
    const { listCanopySettings } = await import("../../src/services/extensionSettings");
    vi.mocked(extensions.getExtension).mockReturnValueOnce(undefined);
    expect(listCanopySettings().find(entry => entry.key === "canopy.ai.provider"))
      .toMatchObject({ value: "auto", description: undefined });
  });

  it("sets a canopy setting globally", async () => {
    const { setCanopySetting } = await import(
      "../../src/services/extensionSettings"
    );
    await setCanopySetting("ai.provider", "cursor", "global");
    expect(update).toHaveBeenCalledWith("ai.provider", "cursor", 1);
  });

  it("rejects unknown keys", async () => {
    const { setCanopySetting } = await import(
      "../../src/services/extensionSettings"
    );
    await expect(setCanopySetting("canopy.not.real", "x")).rejects.toThrow(
      /Unknown Canopy setting/,
    );
  });
});

describe("native chat settings during Live evaluation", () => {
  it.each(["auto", "cursor", "codex"])("preserves %s and saved models", async provider => {
    const home = mkdtempSync(join(tmpdir(), "canopy-settings-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, ".canopy"));
    writeFileSync(join(home, ".canopy/config.toml"), ["cursor", "codex"].map(id =>
      `[[clis]]\nname="${id}"\nbinary="fixture"\nheadless=true\n`).join(""));
    const { readAiConfig } = await import("../../src/services/ai/config");
    const settings = new Map<string, unknown>([
      ["ai.provider", provider],
      ["ai.cursor.model", "saved-cursor"],
      ["ai.codex.model", "saved-codex"],
    ]);
    const config = readAiConfig({
      get: (key: string, fallback: unknown) => settings.get(key) ?? fallback,
    } as import("vscode").WorkspaceConfiguration, home);
    expect(config).toMatchObject({
      provider, fallbackOrder: ["cursor", "codex"],

    });
    expect(config.providers.get("cursor")?.model).toBe("saved-cursor");
    expect(config.providers.get("codex")?.model).toBe("saved-codex");
    const properties = manifest.contributes.configuration.properties;
    expect(properties["canopy.ai.provider"].default).toBe("auto");
    expect(properties["canopy.ai.provider"]).not.toHaveProperty("enum");
    expect(properties).not.toHaveProperty(["canopy.ai.autoFallback"]);
    expect(properties["canopy.ai.fallbackOrder"].items).not.toHaveProperty("enum");
    expect(properties["canopy.ai.fallbackOrder"].default).toEqual(["cursor", "codex"]);
  });
});
