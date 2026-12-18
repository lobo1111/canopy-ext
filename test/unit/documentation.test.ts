import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "../../package.json";

function targets(file: string, markdown: string) {
  return [...markdown.matchAll(/\]\(([^)]+)\)/g)]
    .map((match) => match[1])
    .filter((link) => !/^https?:/.test(link))
    .map((link) => posix.join(posix.dirname(file), link));
}

describe("public documentation", () => {
  const guides = readdirSync("doc").filter(name => name.endsWith(".md"))
    .map(name => "doc/" + name);
  const pages = ["README.md", ...guides];

  it("links every guide from both entry points and resolves cross-links", () => {
    for (const file of pages) {
      const links = targets(file, readFileSync(file, "utf8"));
      const allowed = file === "README.md" ? [...pages, "LICENSE"] : pages;
      for (const link of links) expect(allowed, file).toContain(link);
      if (file.endsWith("README.md")) {
        expect(links).toEqual(expect.arrayContaining(guides.filter(page => page !== file)));
      }
    }
  });

  it("links the repository license from the landing page", () => {
    expect(targets("README.md", readFileSync("README.md", "utf8"))).toContain("LICENSE");
    expect(readFileSync("LICENSE", "utf8")).toMatch(/^MIT License/);
  });

  it("states the Canopy daemon as a required external runtime dependency", () => {
    const readme = readFileSync("README.md", "utf8");
    const install = readme.split("## Quick start")[0] ?? "";
    expect(install).toMatch(/## Install/);
    expect(install).toMatch(/requires a separate daemon/i);
    expect(install).toMatch(/not optional/i);
    expect(install).toMatch(/not bundled in the VSIX/i);
    expect(install).toContain("7755");
    expect(install).toMatch(/Remote[–-]WSL|inside WSL/);
    expect(install).toMatch(/refresh Projects/i);
    expect(install).toContain("https://github.com/UniverLab/harness-canopy");
    expect(install).toContain("https://univerlab.org/canopy/");
    expect(install).toContain("https://univerlab.org/canopy/docs/");
    expect(install).toMatch(/canopy daemon start/);
  });

  it("rejects a README Install section that omits daemon dependency surfaces", () => {
    const broken = [
      "## Install",
      "",
      "Install the VSIX from the marketplace.",
      "",
      "## Quick start",
    ].join("\n");
    const install = broken.split("## Quick start")[0] ?? "";
    expect(install).not.toMatch(/not bundled in the VSIX/i);
    expect(install).not.toContain("https://github.com/UniverLab/harness-canopy");
    expect(install).not.toContain("7755");
  });

  it("detects broken sibling links even when another directory has that name", () => {
    const links = targets("doc/chat.md", "[settings](doc/configuration.md)");
    expect(links).toEqual(["doc/doc/configuration.md"]);
    expect(pages).not.toContain(links[0]);
  });

  it("documents every setting with its manifest default", () => {
    const reference = readFileSync("doc/configuration.md", "utf8");
    const rows = [...reference.matchAll(/^\| `(canopy\.[^`]+)` \| `([^`]+)`/gm)];
    const settings = Object.entries(manifest.contributes.configuration.properties);
    expect(rows.map(([, key, value]) => [key, value]).sort()).toEqual(
      settings.map(([key, setting]) => [key, JSON.stringify(setting.default)]).sort(),
    );
  });
});
