import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "../../package.json";

function hasListingHeader(bytes: Buffer) {
  return bytes.length >= 24 &&
    bytes.subarray(0, 16).toString("hex") === "89504e470d0a1a0a0000000d49484452" &&
    bytes.readUInt32BE(16) === 512 && bytes.readUInt32BE(20) === 512;
}

describe("Marketplace release", () => {
  it("uses the exact Marketplace title in the manifest and README", () => {
    expect(manifest.displayName).toBe("Canopy harness for VS Code");
    expect(readFileSync("README.md", "utf8")).toContain(`<h1 align="center">${manifest.displayName}</h1>`);
  });

  it("keeps the Activity Bar title and rejects its case-insensitive Marketplace collision", () => {
    const activity = manifest.contributes.viewsContainers.activitybar[0];
    expect(activity.title).toBe("Canopy");
    expect(manifest.displayName.toLowerCase()).not.toBe(activity.title.toLowerCase());
  });

  it("uses the same identity and repository across both listings", () => {
    const id = manifest.publisher + "." + manifest.name;
    expect(id).toBe("lobo1111.canopy-ext");
    expect(manifest.repository.url).toBe("https://github.com/lobo1111/canopy-ext");
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toContain("https://marketplace.visualstudio.com/items?itemName=" + id);
    expect(readme).toContain("https://open-vsx.org/extension/" + id.replace(".", "/"));
  });

  it("shares the listing icon with the README and uses a themeable Activity Bar glyph", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toContain(`src="${manifest.icon}"`);
    expect(readme).toContain('alt="Canopy tree logo"');
    const activity = manifest.contributes.viewsContainers.activitybar[0];
    const svg = readFileSync(activity.icon, "utf8");
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('fill="currentColor"');
  });

  it("ships a 512px PNG and rejects the activity SVG and malformed headers", () => {
    const png = readFileSync(manifest.icon);
    expect(hasListingHeader(png)).toBe(true);
    const activity = manifest.contributes.viewsContainers.activitybar[0];
    expect(hasListingHeader(readFileSync(activity.icon))).toBe(false);
    expect(hasListingHeader(png.subarray(0, 20))).toBe(false);
    const resized = Buffer.from(png);
    resized.writeUInt32BE(32, 20);
    expect(hasListingHeader(resized)).toBe(false);
    resized.writeUInt32BE(32, 16);
    expect(hasListingHeader(resized)).toBe(false);
  });

  it("keeps repository checks and link rewriting enabled and excludes private specs", () => {
    expect(manifest.scripts.package).toContain("vsce package --no-dependencies");
    expect(manifest.scripts.package).not.toMatch(/--allow-missing-repository|--no-rewrite-relative-links/);
    expect(readFileSync(".vscodeignore", "utf8").split(/\r?\n/)).toContain("specs/**");
  });
});
