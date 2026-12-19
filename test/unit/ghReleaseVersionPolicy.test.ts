import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const helper = readFileSync("scripts/gh-release.mjs", "utf8");

describe("ghReleaseVersionPolicy", () => {
  it("selects the unpublished package.json version and does not conventional-bump", () => {
    expect(helper).toContain("selectReleaseVersion");
    expect(helper).toContain("from './release-version.mjs'");
    expect(helper).toContain("Publishing ${tag} from package.json");
    expect(helper).not.toContain("conventionalBumpLevel(");
    expect(helper).not.toContain("Proposed ${tag}");
    expect(helper).not.toContain("npm version");
  });
});
