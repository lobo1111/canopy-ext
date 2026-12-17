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
