import { readFileSync } from "node:fs";
import { parse } from "postcss";
import { expect, it } from "vitest";

const css = parse(readFileSync("webview-ui/src/styles/vscode.css", "utf8"));

function declarations(selector: string) {
  const values: Record<string, string> = {};
  css.walkRules(rule => {
    if (rule.selectors.includes(selector)) {
      rule.walkDecls(decl => { values[decl.prop] = decl.value; });
    }
  });
  return values;
}

it("clears native queue button colors while keeping the pointer", () => {
  expect(declarations(".queue-card.clickable")).toMatchObject({
    background: "transparent", color: "inherit", cursor: "pointer",
  });
});

it.each([".chat-controls select", ".ops-board select"])(
  "%s falls back to panel tokens when dropdown colors are missing", selector => {
    const styles = declarations(selector);
    const ops = selector !== ".chat-controls select";
    expect(styles.background).toBe("var(--vscode-dropdown-background, var(--canopy-input-bg))");
    expect(styles.color).toBe(`var(--vscode-dropdown-foreground, var(--canopy-${ops ? "fg" : "input-fg"}))`);
    expect(styles["border-color"] ?? styles.border).toContain(
      `var(--vscode-dropdown-border, var(--canopy-${ops ? "border" : "input-border"}))`,
    );
  },
);

it("widens the Model select and drops leftover model-input chrome", () => {
  expect(declarations(".chat-controls .model-control select")).toMatchObject({
    flex: "1",
    "min-width": "72px",
    "max-width": "160px",
    width: "100%",
  });
  expect(css.toString()).not.toContain(".model-input");
});

it("keeps graph tabs themed in one scrolling row", () => {
  expect(declarations(".graph-tabs")).toMatchObject({
    display: "flex", "flex-wrap": "nowrap", "overflow-x": "auto",
  });
  expect(declarations(".graph-tabs > [role=tab]")).toMatchObject({
    flex: "none", "white-space": "nowrap",
    background: "var(--vscode-tab-inactiveBackground, var(--canopy-bg))",
    color: "var(--vscode-tab-inactiveForeground, var(--vscode-descriptionForeground, var(--canopy-fg)))",
  });
  expect(declarations(".graph-tabs > [role=tab][aria-selected=true]")).toMatchObject({
    background: "var(--vscode-tab-activeBackground, var(--canopy-bg))",
    color: "var(--vscode-tab-activeForeground, var(--canopy-fg))",
  });
  expect(declarations(".graph-tabs > button:focus-visible").outline).toContain("--vscode-focusBorder");
});

it("themes attempt controls, scroll regions and keyboard focus", () => {
  expect(declarations(".btn.secondary")).toMatchObject({
    background: "var(--canopy-secondary-bg)", color: "var(--canopy-secondary-fg)",
  });
  expect(declarations(".step-output")).toMatchObject({
    background: "var(--vscode-textCodeBlock-background)", "max-height": "45vh", overflow: "auto",
  });
  expect(declarations(".step-output:focus-visible").outline).toBe("1px solid var(--vscode-focusBorder)");
  expect(declarations(".conversation-actions")["flex-wrap"]).toBe("wrap");
});

it("uses input colors for labeled selects and passes control colors to menu entries", () => {
  expect(declarations(".select-label select")).toMatchObject({
    background: "var(--canopy-input-bg)", color: "var(--canopy-input-fg)",
  });
  for (const selector of ["select option", "select optgroup"]) {
    expect(declarations(selector)).toMatchObject({ "background-color": "inherit", color: "inherit" });
  }
});
