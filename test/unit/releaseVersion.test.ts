import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

type ReleaseVersionModule = {
  compareSemver: (a: string, b: string) => number;
  selectReleaseVersion: (packageVersion: string, lastPublishedTag: string) => string;
};

let compareSemver: ReleaseVersionModule["compareSemver"];
let selectReleaseVersion: ReleaseVersionModule["selectReleaseVersion"];

beforeAll(async () => {
  const href = pathToFileURL(resolve("scripts/release-version.mjs")).href;
  const mod = (await import(href)) as ReleaseVersionModule;
  compareSemver = mod.compareSemver;
  selectReleaseVersion = mod.selectReleaseVersion;
});

describe("releaseVersion", () => {
  it("selects unpublished package.json 0.4.4 after last published v0.4.0", () => {
    expect(selectReleaseVersion("0.4.4", "v0.4.0")).toBe("0.4.4");
  });

  it("selects unpublished package.json 0.4.1 after last published v0.4.0", () => {
    expect(selectReleaseVersion("0.4.1", "v0.4.0")).toBe("0.4.1");
  });

  it("throws when package.json matches the last published tag", () => {
    expect(() => selectReleaseVersion("0.4.1", "v0.4.1")).toThrow(
      /No unpublished Feature to VSIX version/,
    );
  });

  it("throws when package.json is behind the last published tag", () => {
    expect(() => selectReleaseVersion("0.4.0", "v0.4.1")).toThrow(
      /behind last published/,
    );
  });

  it("throws when there is no prior release tag", () => {
    expect(() => selectReleaseVersion("0.4.4", "")).toThrow(
      /No prior release tag/,
    );
  });

  it("throws when package.json is not stable semver", () => {
    expect(() => selectReleaseVersion("0.4.4-beta", "v0.4.0")).toThrow(
      /stable semver/,
    );
  });

  it("throws on an unexpected last tag", () => {
    expect(() => selectReleaseVersion("0.4.4", "0.4.0")).toThrow(
      /Unexpected last tag/,
    );
  });

  it("compares stable versions numerically, not lexicographically", () => {
    expect(compareSemver("0.10.0", "0.9.0")).toBe(1);
    expect(compareSemver("0.9.0", "0.10.0")).toBe(-1);
    expect(compareSemver("0.4.4", "0.4.4")).toBe(0);
  });
});
