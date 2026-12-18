import { describe, expect, it } from "vitest";
import {
  classifyAiStatusNotice,
  observeAiStatusNotice,
} from "../../src/services/ai/aiStatusNoticeNotify";

describe("classifyAiStatusNotice", () => {
  it("classifies runtime unavailable/fail/disabled as error", () => {
    expect(classifyAiStatusNotice("cursor failed: Command timed out after 360000ms")).toBe(
      "error",
    );
    expect(classifyAiStatusNotice('Provider "cursor" is missing.')).toBe("error");
    expect(classifyAiStatusNotice("cursor is unavailable.")).toBe("error");
    expect(classifyAiStatusNotice("cursor is disabled.")).toBe("error");
    expect(
      classifyAiStatusNotice(
        "Auto found no available provider. Check the Auto order or choose a provider.",
      ),
    ).toBe("error");
    expect(classifyAiStatusNotice("AI is disabled in Canopy settings.")).toBe("error");
  });

  it("classifies config-only CLI notices as warn", () => {
    expect(
      classifyAiStatusNotice('Cannot read "/home/u/.canopy/config.toml": ENOENT'),
    ).toBe("warn");
    expect(
      classifyAiStatusNotice('cursor: invalid headless_mode "bad | pipe"'),
    ).toBe("warn");
    expect(
      classifyAiStatusNotice('grok: ignoring invalid yolo_flag "--bad && run"'),
    ).toBe("warn");
  });

  it("treats joined notices with any runtime cue as error", () => {
    expect(
      classifyAiStatusNotice(
        'Cannot read config.toml: ENOENT cursor failed: Command timed out',
      ),
    ).toBe("error");
  });
});

describe("observeAiStatusNotice", () => {
  it("toasts once on rising edge, not on identical republish", () => {
    const first = observeAiStatusNotice(
      undefined,
      "cursor failed: Command timed out after 360000ms",
    );
    expect(first).toEqual({
      nextPrev: "cursor failed: Command timed out after 360000ms",
      level: "error",
      message: "cursor failed: Command timed out after 360000ms",
    });

    const again = observeAiStatusNotice(
      first.nextPrev,
      "cursor failed: Command timed out after 360000ms",
    );
    expect(again).toEqual({
      nextPrev: "cursor failed: Command timed out after 360000ms",
    });
    expect(again.message).toBeUndefined();
  });

  it("forgets on clear so the same text may toast again", () => {
    let prev: string | undefined;
    const fail = "cursor failed: boom";
    const a = observeAiStatusNotice(prev, fail);
    prev = a.nextPrev;
    expect(a.message).toBe(fail);

    const cleared = observeAiStatusNotice(prev, undefined);
    prev = cleared.nextPrev;
    expect(cleared).toEqual({ nextPrev: undefined });

    const again = observeAiStatusNotice(prev, fail);
    expect(again.message).toBe(fail);
    expect(again.level).toBe("error");
  });

  it("toasts when notice text changes to a different non-empty value", () => {
    const first = observeAiStatusNotice(undefined, "cursor is unavailable.");
    const second = observeAiStatusNotice(
      first.nextPrev,
      "codex failed: exit 1",
    );
    expect(second).toEqual({
      nextPrev: "codex failed: exit 1",
      level: "error",
      message: "codex failed: exit 1",
    });
  });

  it("emits warn for config-only rising notice", () => {
    const result = observeAiStatusNotice(
      undefined,
      'Cannot read "/x/.canopy/config.toml": ENOENT',
    );
    expect(result.level).toBe("warn");
    expect(result.message).toContain("Cannot read");
  });

  it("treats whitespace-only as cleared", () => {
    const seeded = observeAiStatusNotice(undefined, "cursor failed: x");
    const blank = observeAiStatusNotice(seeded.nextPrev, "   ");
    expect(blank).toEqual({ nextPrev: undefined });
  });
});
