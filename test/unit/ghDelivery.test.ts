import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import graph from "../../graphs/feature-to-vsix.json";

const title = "FEAT-42: don't expand $(false)";

/** CommonJS preload written to mock.cjs — keep `require` here, not in the TS module. */
const mockCommandsSource = String.raw`
const fs = require('node:fs');
const repo = 'https://github.com/lobo1111/canopy-ext';
const issue = {number: 7, url: repo + '/issues/7'};
const branch = 'canopy/' + (process.env.CANOPY_SPEC_CODE ?? 'FEAT-42');
const scenario = process.env.SCENARIO ?? '';
const has = fs.existsSync;
const mark = (name) => fs.writeFileSync(name, '');
require('node:child_process').spawnSync = (cmd, args) => {
  const op = cmd + ' ' + args[0];
  fs.appendFileSync('calls', JSON.stringify([cmd,...args]) + '\n');
  let stdout = '';
  if (op === 'git remote') stdout = repo;
  if (op === 'git rev-parse') {
    if (args[1] === '--git-common-dir') stdout = '.';
    if (args[1] === '--verify') stdout = has('merged') && !args[2].endsWith(branch) ? 'merged' : 'head';
  }
  if (op === 'git status' && scenario === 'dirty') stdout = '?? junk';
  if (op === 'git branch' && args[1] === '--show-current')
    stdout = scenario === 'wrong' ? 'other' : has('local') && !has('main') ? branch : 'main';
  if (op === 'git for-each-ref' && (args[2].includes('remotes') ? scenario === 'remote' : has('local'))) stdout = args[2];
  if (op === 'git switch') mark(args[1] === 'main' ? 'main' : 'local');
  if (op === 'git branch' && args[1] === '-D') fs.unlinkSync('local');
  if (op === 'git show') stdout = '{"version":"1.0.0"}';
  if (op === 'git diff' && scenario.includes('/')) stdout = scenario;
  if (op === 'git diff' && args.length === 3 && !has('committed')) stdout = 'package.json';
  if (op === 'npm version') {
    const version = '1.0.1';
    fs.writeFileSync('package.json', JSON.stringify({version}));
    fs.writeFileSync('package-lock.json', JSON.stringify({version,packages:{'':{version}}}));
  }
  if (op === 'git commit') mark('committed');
  if (op === 'gh auth') stdout = 'fake-lobo-token';
  if (op === 'gh issue') { mark('issue'); stdout = issue.url; }
  if (op === 'gh api') {
    if (args[2].includes('/issues') && has('issue')) stdout = JSON.stringify(issue);
    if (args[2].includes('/pulls') && has('pr')) stdout = JSON.stringify({
      number: 9, head: 'head', state:'open', title: process.env.CANOPY_SPEC_COMMIT_MESSAGE,
      body:'Closes #7', merged_at:has('merged'), merge_commit_sha:'merged'
    });
    if (args[2].includes('/releases') && has('released')) stdout = '{"draft":false}';
  }
  if (op === 'gh pr' && args[1] === 'create') mark('pr');
  if (op === 'gh pr' && args[1] === 'merge') {
    if (scenario === 'reject') return {status:1, stderr:'merge rejected'};
    mark('merged');
  }
  if (op === 'git ls-remote') stdout = scenario === 'collision' ? 'other' : has('released') ? 'merged' : '';
  if (op === 'gh release') mark('released');
  return {status:0, stdout};
};
require('node:module').syncBuiltinESMExports();
`;

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "delivery-"));
  writeFileSync(join(cwd, "package.json"), '{"version":"1.0.0"}');
  writeFileSync(join(cwd, "mock.cjs"), mockCommandsSource);
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function run(phase: string, scenario = "", failure = "", code = "FEAT-42") {
  const result = spawnSync(process.execPath, ["-r", "./mock.cjs", resolve("scripts/gh-delivery.mjs"), phase], {
    cwd, encoding: "utf8", env: {
      SCENARIO: scenario, CANOPY_SPEC_NAME: title, CANOPY_SPEC_CODE: code,
      CANOPY_SPEC_COMMIT_MESSAGE: title, CANOPY_SPEC_FILE: "full spec.md",
    },
  });
  expect(result.status, result.stderr).toBe(failure ? 1 : 0);
  if (failure) expect(result.stderr).toContain(failure);
  return result;
}
function calls() {
  return readFileSync(join(cwd, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
}

it("resumes each mutation and preserves free text as one argument", () => {
  run("start");
  run("start");
  run("land", "reject", "merge rejected");
  run("land");
  run("land");
  run("release", "collision", "Conflicting");
  run("release");
  run("release");
  const history = calls();
  for (const prefix of ["gh issue create", "git switch --no-track", "npm version patch", "git commit", "gh pr create", "gh release create"])
    expect(history.filter(args => args.join(" ").startsWith(prefix))).toHaveLength(1);
  expect(history).toContainEqual(["git", "commit", "-m", title]);
  expect(history).toContainEqual(expect.arrayContaining(["--body-file", "full spec.md", "[FEAT-42] " + title]));
  expect(history).toContainEqual(expect.arrayContaining(["--squash", "--match-head-commit", "head"]));
  expect(history).toContainEqual(expect.arrayContaining(["v1.0.1", "--target", "merged"]));
});

it("tracks the remote branch and refuses forbidden changes before pushing", () => {
  run("start", "remote");
  expect(calls()).toContainEqual(expect.arrayContaining(["--track", "origin/canopy/FEAT-42"]));
  for (const file of ["src/.env", "test/daemon.token", ".vscode/settings.json", "media/a.vsix", "src/node_modules/a"])
    run("land", file, "Unexpected delivery path");
  expect(calls().some(args => args[1] === "push")).toBe(false);
});

it("stops dirty and unrelated checkouts before issue creation", () => {
  run("start", "wrong", "Wrong starting branch");
  run("start", "dirty", "Dirty checkout");
  expect(calls().some(args => args[1] === "issue")).toBe(false);
});

it("accepts DOCS and CHORE codes and rejects invalid prefixes or zero ids", () => {
  for (const code of ["DOCS-999", "CHORE-999"]) {
    for (const marker of ["local", "main", "issue"]) {
      rmSync(join(cwd, marker), { force: true });
    }
    run("start", "", "", code);
    expect(calls()).toContainEqual(expect.arrayContaining(["--body-file", "full spec.md", `[${code}] ` + title]));
    expect(calls()).toContainEqual(expect.arrayContaining(["--no-track", `canopy/${code}`]));
  }

  for (const code of ["STYLE-1", "FEAT-0"]) {
    run("start", "", "Missing or invalid Canopy spec environment", code);
  }
});

it("only lands passing tests and publishes the release asset through both CLIs", () => {
  expect(graph.edges.filter(edge => edge.from_node === "Test")).toEqual([
    { from_node: "Test", to_node: "Land", condition: "pass" },
  ]);
  expect(graph.ensembles.find(e => e.name === "Implement")?.extra_entry_sources)
    .toContainEqual({ from_node: "Test", condition: "fail" });
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  for (const step of ["types: [published]", "gh release upload", "secrets.VSCE_PAT", "secrets.OVSX_PAT",
    'vsce publish --packagePath "$file"', 'ovsx publish "$file"']) expect(workflow).toContain(step);
  expect(workflow).not.toMatch(/Missing Actions secret|:\s*"\$\{VSCE_PAT:\?|:\s*"\$\{OVSX_PAT:\?/);
  expect(workflow).toContain("VSCE_PAT missing — skipping");
  expect(workflow).toContain("OVSX_PAT missing — skipping");
  expect(workflow).toContain("continuing without Marketplace upload");
  expect(workflow).toContain("continuing without Open VSX upload");
});
