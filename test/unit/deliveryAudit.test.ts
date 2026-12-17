import { describe, expect, it } from "vitest";
import { audit } from "../../scripts/delivery-audit.mjs";

describe("delivery path audit", () => {
  it.each([
    "AGENTS.md", "package.json", "package-lock.json", "README.md", "LICENSE",
    ".gitignore", ".vscodeignore", ".vscode-test.mjs", "esbuild.mjs",
    "eslint.config.mjs", "tsconfig.json", "vitest.config.ts",
    ".vscode/extensions.json", ".vscode/launch.json", ".vscode/tasks.json",
    ".github/workflows/test.yml", "src/AGENTS.md", "shared/types.ts",
    "webview-ui/index.html", "test/example.test.ts", "scripts/build.mjs",
    "media/icon.svg", "doc/setup.md", "graphs/example.json",
  ])("accepts %s", path => {
    expect(() => audit(path)).not.toThrow();
  });

  it.each(["", "\0", "LICENSE\0\0src/extension.ts\0"])("ignores empty records in %j", paths => {
    expect(() => audit(paths)).not.toThrow();
  });

  it.each([
    "AGENTS.md.bak", "agents.md", "AGENTSxmd", "unknown/AGENTS.md",
    ".env", "src/.env.local", "src/daemon.token", ".vscode/settings.json",
    "src/.vscode/settings.json", "src/node_modules/x", "src/DAEMON.TOKEN",
    "build.vsix", "build.VSIX", "src/build.vsix", "src/build.VSIX",
  ])("reports %s as the first invalid path", path => {
    expect(() => audit(`LICENSE\0${path}\0unknown/later\0`))
      .toThrow(new Error(`Unexpected delivery path: ${path}`));
  });
});
