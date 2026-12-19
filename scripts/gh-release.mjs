#!/usr/bin/env node
/**
 * Canopy Release graph helper. Vendored at scripts/gh-release.mjs. Runtime
 * state, notes, approval markers, tested, published, and skip-open-vsx stay
 * under .git/canopy-release/ (CANOPY_RELEASE_DIR).
 *
 * Phases: preflight | start | land | publish | verify | report
 * (approval is auto-recorded at start; optional `approval` argv remains a no-op pass)
 *
 * Version policy: publish the unpublished stable version already in
 * package.json when it is strictly greater than the last published vX.Y.Z
 * GitHub release tag (fallback: last remote v* tag). Feature to VSIX Land
 * owns package.json bumps. Intermediate Feature to VSIX versions need not
 * have GitHub releases. Release never rewrites package.json or
 * package-lock.json. Notes come from last_tag..HEAD. Lands via issue +
 * branch + squash PR. Marketplace upload stays async via release.yml.
 */
import { spawnSync } from 'node:child_process';
import {
  readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, unlinkSync,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { selectReleaseVersion } from './release-version.mjs';

const repo = 'lobo1111/canopy-ext';
const phase = process.argv[2];
const dir = process.env.CANOPY_RELEASE_DIR;
const phases = ['preflight', 'start', 'approval', 'land', 'publish', 'verify', 'report'];

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function loboToken() {
  const result = spawnSync('gh', ['auth', 'token', '-u', 'lobo1111'], {
    encoding: 'utf8',
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error) throw result.error;
  check(result.status === 0 && result.stdout?.trim(), 'gh auth token -u lobo1111 failed; keep lobo1111 logged in');
  return result.stdout.trim();
}

function run(cmd, args, opts = {}) {
  const env = {
    ...process.env,
    GH_PROMPT_DISABLED: '1',
    GIT_TERMINAL_PROMPT: '0',
    ...(opts.env || {}),
  };
  // Prefer lobo1111 for GitHub API without flipping the global gh active user.
  if (cmd === 'gh' && !env.GH_TOKEN && !env.GITHUB_TOKEN) {
    const token = loboToken();
    env.GH_TOKEN = token;
    env.GITHUB_TOKEN = token;
  }
  const { env: _ignored, ...rest } = opts;
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env,
    ...rest,
  });
  if (result.error) throw result.error;
  check(
    result.status === 0,
    `${cmd} ${args[0] ?? ''}: ${(result.stderr || result.stdout || result.signal || `exit ${result.status}`).slice(-2000)}`,
  );
  return (result.stdout || '').trimEnd();
}

const git = (...args) => run('git', args);
// `gh repo …` takes OWNER/REPO as a positional; the global `--repo` flag is invalid there.
const gh = (...args) => (
  args[0] === 'repo'
    ? run('gh', args)
    : run('gh', [...args, '--repo', repo])
);
const sha = (ref) => git('rev-parse', '--verify', ref);
const current = () => git('branch', '--show-current');
const porcelain = () => git('status', '--porcelain', '-uall');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
};

function originOk() {
  const url = git('remote', 'get-url', '--push', 'origin');
  return /^(https:\/\/github\.com\/|git@github\.com(-[A-Za-z0-9_]+)?:)lobo1111\/canopy-ext(\.git)?$/.test(url);
}

function remoteSha(ref) {
  const out = git('ls-remote', 'origin', ref);
  if (!out) return '';
  return out.split('\n')[0].split('\t')[0];
}

function cleanMain() {
  check(current() === 'main', 'Expected branch main');
  check(!porcelain(), 'Dirty checkout, inspect git status');
  check(originOk(), 'Unexpected origin remote');
  check(remoteSha('refs/heads/main') === sha('HEAD'), 'main is not synced with origin/main');
}

function remoteTags() {
  const out = git('ls-remote', '--tags', '--refs', 'origin', 'refs/tags/v*');
  if (!out) return [];
  return out.split('\n')
    .map((line) => line.split('\t')[1]?.replace(/^refs\/tags\//, ''))
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t || ''));
}

function sortSemver(tags) {
  return [...tags].sort((a, b) => {
    const pa = a.slice(1).split('.').map(Number);
    const pb = b.slice(1).split('.').map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  });
}

function lastPublishedTag() {
  try {
    const listed = gh(
      'release', 'list', '--limit', '100',
      '--json', 'tagName,isDraft,isPrerelease',
      '--jq', '.[] | select(.isDraft==false and .isPrerelease==false) | .tagName',
    );
    const tags = listed.split('\n').filter((t) => /^v\d+\.\d+\.\d+$/.test(t));
    if (tags.length) return sortSemver(tags).at(-1);
  } catch {
    // fall through to tags
  }
  const tags = remoteTags();
  return tags.length ? sortSemver(tags).at(-1) : '';
}

function commitMessages(range) {
  const out = git('log', '--format=%B%x1e', range);
  return out
    .split('\x1e')
    .map((block) => block.replace(/^\n+|\n+$/g, ''))
    .filter(Boolean);
}

function statePath() {
  return `${dir}/state.json`;
}

function loadState() {
  check(existsSync(statePath()), 'Missing release state; run Preflight/Start first');
  return readJson(statePath());
}

function saveState(fields) {
  const prev = existsSync(statePath()) ? readJson(statePath()) : {};
  writeJson(statePath(), { ...prev, ...fields });
}

function approvalKey(state) {
  return createHash('sha256')
    .update([repo, state.version, state.tag, state.notes, state.nonce, state.prepared_sha].join('\n'))
    .digest('hex');
}

function ensureIssue(state) {
  const title = `[release] ${state.tag}`;
  const body = [
    `Publish ${state.tag} via the Canopy Release graph.`,
    '',
    `Version: ${state.version} from package.json (last published ${state.last_tag})`,
    '',
    '## Notes',
    state.notes,
  ].join('\n');
  if (state.issue_number) {
    const open = gh('issue', 'view', String(state.issue_number), '--json', 'state,title,url');
    const issue = JSON.parse(open);
    check(issue.state === 'OPEN' && issue.title === title, 'Saved release issue missing or changed');
    return { number: state.issue_number, url: issue.url };
  }
  const url = gh('issue', 'create', '--title', title, '--body', body);
  check(url.startsWith(`https://github.com/${repo}/issues/`) && /\/\d+$/.test(url), 'Invalid issue URL');
  return { number: Number(url.split('/').pop()), url };
}

function listPull(branch) {
  const lines = run('gh', [
    'api', '--paginate',
    `repos/${repo}/pulls?state=all&base=main&head=lobo1111:${branch}&per_page=100`,
    '--jq',
    `.[] | select(.head.repo.full_name == "${repo}") | {number,state,merged_at,merge_commit_sha,head:.head.sha,title,body} | @json`,
  ]);
  const rows = lines ? lines.split('\n').map((line) => JSON.parse(line)) : [];
  check(rows.length <= 1, 'Multiple matching pull requests');
  return rows[0];
}

function preflight() {
  cleanMain();
  run('which', ['jq']);
  run('which', ['curl']);
  run('which', ['flock']);
  gh('repo', 'view', repo, '--json', 'viewerPermission');
  mkdirSync(dir, { recursive: true });
  const tested = sha('HEAD');
  writeFileSync(`${dir}/testing`, `${tested}\n`);
  run('npm', ['run', 'typecheck'], { stdio: 'inherit' });
  run('npm', ['run', 'lint'], { stdio: 'inherit' });
  run('npm', ['test'], { stdio: 'inherit' });
  run('npm', ['run', 'build'], { stdio: 'inherit' });
  cleanMain();
  check(sha('HEAD') === tested, 'HEAD moved during preflight');
  renameSync(`${dir}/testing`, `${dir}/tested`);
  saveState({ tested, phase: 'preflight' });
  console.log('Preflight OK', tested);
}

function start() {
  cleanMain();
  const tested = readFileSync(`${dir}/tested`, 'utf8').trim();
  check(sha('HEAD') === tested, 'HEAD does not match Preflight tested sha');
  git('fetch', '--prune', 'origin');
  cleanMain();
  check(sha('HEAD') === tested && remoteSha('refs/heads/main') === tested, 'main moved since Preflight');

  const packageVersion = readJson('package.json').version;
  const last = lastPublishedTag();
  const version = selectReleaseVersion(packageVersion, last);
  const tag = `v${version}`;
  if (!existsSync(`.git/refs/tags/${last}`)) {
    try { git('fetch', 'origin', `refs/tags/${last}:refs/tags/${last}`); } catch { /* optional */ }
  }

  const range = `${last}..${tested}`;
  const messages = commitMessages(range);
  check(messages.length, `No commits since ${last}`);
  const notes = git('log', '--format=- %s (%h)', range);
  check(notes, `No commits since ${last}`);

  check(!remoteSha(`refs/tags/${tag}`), `Remote tag ${tag} already exists`);
  check(!git('for-each-ref', '--format=%(refname)', `refs/tags/${tag}`), `Local tag ${tag} already exists`);

  const branch = `canopy/release-${tag}`;
  const nonce = randomBytes(8).toString('hex');
  let state = {
    tested,
    package_version: packageVersion,
    version,
    tag,
    bump: false,
    bump_level: 'package',
    last_tag: last,
    notes,
    nonce,
    branch,
  };

  const issue = ensureIssue(state);
  state.issue_number = issue.number;
  state.issue_url = issue.url;
  saveState(state);

  if (git('for-each-ref', '--format=%(refname)', `refs/heads/${branch}`)) {
    git('switch', branch);
  } else if (git('for-each-ref', '--format=%(refname)', `refs/remotes/origin/${branch}`)) {
    git('switch', '--track', '-c', branch, `origin/${branch}`);
  } else {
    git('switch', '--no-track', '-c', branch, 'origin/main');
  }
  check(current() === branch, 'Branch switch failed');
  git('merge-base', '--is-ancestor', 'origin/main', 'HEAD');

  check(readJson('package.json').version === version, 'Expected package.json to already match release version');
  const lock = readJson('package-lock.json');
  check(lock.version === version && lock.packages[''].version === version, 'Lockfile version mismatch');

  const existingChangelog = existsSync('CHANGELOG.md') ? readFileSync('CHANGELOG.md', 'utf8') : '';
  const section = `## ${tag}\n\n${notes}\n\n`;
  if (!existingChangelog.startsWith(`## ${tag}\n`)) {
    writeFileSync('CHANGELOG.md', section + existingChangelog);
  }

  const paths = ['CHANGELOG.md'];
  git('add', '--', ...paths);
  if (git('diff', '--cached', '--name-only')) {
    git('commit', '-m', `chore(release): ${tag}`, '--', ...paths);
  }
  check(!porcelain(), 'Dirty tree after release prepare commit');
  git('push', '-u', 'origin', branch);
  state.prepared_sha = sha('HEAD');
  state.key = approvalKey(state);
  writeFileSync(`${dir}/pending`, `${state.key}\n`);
  writeFileSync(`${dir}/notes`, `${notes}\n`);
  writeFileSync(`${dir}/approved-${state.key}`, '');
  saveState({ ...state, phase: 'approved' });

  console.log(`Publishing ${tag} from package.json (last published ${last})`);
  console.log(notes);
  console.log(`Issue ${issue.url}`);
  console.log(`Branch ${branch} @ ${state.prepared_sha}`);
  console.log(`Auto-approved ${tag} (version proposals proceed without a touch-file gate)`);
}

function approval() {
  const state = loadState();
  check(state.prepared_sha && state.key, 'Start did not finish');
  check(current() === state.branch, `Expected branch ${state.branch}`);
  check(sha('HEAD') === state.prepared_sha, 'Release branch HEAD changed');
  check(!porcelain(), 'Dirty checkout on release branch');
  check(readFileSync(`${dir}/pending`, 'utf8').trim() === state.key, 'Pending approval key mismatch');
  if (!existsSync(`${dir}/approved-${state.key}`) && !existsSync(`${dir}/used-${state.key}`)) {
    writeFileSync(`${dir}/approved-${state.key}`, '');
  }
  saveState({ phase: 'approved' });
  console.log(`Auto-approved publish ${state.tag} on ${state.prepared_sha}`);
  console.log(state.notes);
}

function land() {
  const state = loadState();
  check(existsSync(`${dir}/approved-${state.key}`), 'Missing approval');
  check(current() === state.branch && sha('HEAD') === state.prepared_sha, 'Release branch changed');
  check(!porcelain(), 'Dirty checkout');
  renameSync(`${dir}/approved-${state.key}`, `${dir}/used-${state.key}`);

  const title = `chore(release): ${state.tag}`;
  const closes = `Closes #${state.issue_number}`;
  let pr = listPull(state.branch);
  if (!pr?.merged_at) {
    check(!pr || pr.state === 'open', 'Closed PR');
    if (!pr) {
      gh(
        'pr', 'create', '--base', 'main', '--head', state.branch,
        '--title', title,
        '--body', `Canopy Release graph publish for ${state.tag}.\n\n${closes}\n`,
      );
      pr = listPull(state.branch);
    }
    check(pr?.title === title && pr.body.split(/\r?\n/).includes(closes), 'Unexpected PR title or issue link');
    check(pr.head === state.prepared_sha, 'PR head changed');
    git('fetch', 'origin', 'main');
    git('merge-base', '--is-ancestor', 'origin/main', 'HEAD');
    gh('pr', 'merge', String(pr.number), '--squash', '--match-head-commit', state.prepared_sha);
    pr = listPull(state.branch);
  }
  check(pr?.merged_at && pr.merge_commit_sha, 'Expected squash merge is not confirmed');
  git('fetch', '--prune', 'origin');
  check(sha('origin/main') === pr.merge_commit_sha, 'main moved beyond merge');
  try {
    git('push', '--force-with-lease', 'origin', `:${state.branch}`);
  } catch {
    // branch may already be deleted by GitHub
  }
  git('switch', 'main');
  git('pull', '--ff-only', 'origin', 'main');
  check(sha('HEAD') === pr.merge_commit_sha, 'Unexpected main HEAD after merge');
  if (git('for-each-ref', '--format=%(refname)', `refs/heads/${state.branch}`)) {
    git('branch', '-D', state.branch);
  }
  check(readJson('package.json').version === state.version, 'Merged package version mismatch');
  saveState({
    phase: 'landed',
    pr_number: pr.number,
    merged: pr.merge_commit_sha,
  });
  console.log(`Merged PR #${pr.number}`, pr.merge_commit_sha);
}

function publish() {
  const state = loadState();
  check(state.merged, 'Land did not finish');
  cleanMain();
  check(sha('HEAD') === state.merged && remoteSha('refs/heads/main') === state.merged, 'Expected merged main');
  check(readJson('package.json').version === state.version, 'package.json version mismatch');

  const existingRelease = (() => {
    try {
      const out = gh(
        'release', 'view', state.tag, '--json', 'isDraft,tagName',
      );
      return JSON.parse(out);
    } catch {
      return null;
    }
  })();
  const remoteTag = remoteSha(`refs/tags/${state.tag}`);
  if (remoteTag || existingRelease) {
    check(remoteTag === state.merged, `Tag ${state.tag} points elsewhere`);
    check(existingRelease && existingRelease.isDraft === false, `Incomplete release ${state.tag}`);
    console.log('Already released', state.tag);
  } else {
    writeFileSync(`${dir}/notes-file`, `${state.notes}\n`);
    gh(
      'release', 'create', state.tag,
      '--target', state.merged,
      '--title', state.tag,
      '--notes-file', `${dir}/notes-file`,
    );
  }
  writeFileSync(`${dir}/published`, `${state.tag} ${state.merged}\n`);
  saveState({ phase: 'published' });
  console.log('Published', state.tag, state.merged);
}

function links(tag) {
  console.log(`https://github.com/${repo}/releases/tag/${tag}`);
  console.log('https://marketplace.visualstudio.com/items?itemName=lobo1111.canopy-ext');
  console.log('https://open-vsx.org/extension/lobo1111/canopy-ext');
}

function skipOpenVsx() {
  return existsSync(`${dir}/skip-open-vsx`);
}

function verify() {
  const state = loadState();
  check(readFileSync(`${dir}/published`, 'utf8').trim() === `${state.tag} ${state.merged}`, 'Published marker mismatch');
  links(state.tag);
  const version = state.version;
  const ignoreOvsx = skipOpenVsx();
  if (ignoreOvsx) {
    console.log('Open VSX: skipped (skip-open-vsx marker; no OVSX_PAT)');
  }
  for (let i = 0; i < 40; i++) {
    try {
      const assets = gh(
        'release', 'view', state.tag, '--json', 'assets,isDraft',
        '--jq', 'select(.isDraft==false).assets[].name',
      );
      check(assets.split('\n').includes('canopy-ext.vsix'), 'VSIX asset missing');
      if (!ignoreOvsx) {
        const ovsx = JSON.parse(run('curl', [
          '-fsS', '--max-time', '10',
          `https://open-vsx.org/api/lobo1111/canopy-ext/${version}`,
        ]));
        check(ovsx.version === version, 'Open VSX version mismatch');
      }
      const marketplace = run('curl', [
        '-fsS', '--max-time', '10',
        '-H', 'Content-Type: application/json',
        '-H', 'Accept: application/json;api-version=7.1-preview.1',
        '-d', '{"filters":[{"criteria":[{"filterType":7,"value":"lobo1111.canopy-ext"}]}],"flags":914}',
        'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery',
      ]);
      const found = JSON.parse(marketplace).results
        ?.flatMap((r) => r.extensions || [])
        .flatMap((e) => e.versions || [])
        .some((v) => v.version === version);
      check(found, 'Marketplace version missing');
      const destinations = ignoreOvsx
        ? 'GitHub and Marketplace (Open VSX skipped)'
        : 'GitHub, Marketplace, and Open VSX';
      console.log(`Verified ${state.tag} on ${destinations}`);
      saveState({ phase: 'verified', open_vsx: ignoreOvsx ? 'skipped' : 'verified' });
      return;
    } catch (error) {
      console.error(`verify attempt ${i + 1}: ${error.message}`);
      spawnSync('sleep', ['20']);
    }
  }
  throw new Error('Incomplete distribution. Inspect Publish extension logs and registry versions before retrying verification.');
}

function report() {
  const state = loadState();
  check(state.phase === 'verified', 'Verify did not finish');
  check(readFileSync(`${dir}/published`, 'utf8').trim() === `${state.tag} ${state.merged}`, 'Published marker mismatch');
  links(state.tag);
  if (state.open_vsx === 'skipped' || skipOpenVsx()) {
    console.log(`Verified ${state.tag} on GitHub (VSIX) and Visual Studio Marketplace. Open VSX skipped (no OVSX_PAT).`);
  } else {
    console.log(`Verified ${state.tag} on GitHub (VSIX), Visual Studio Marketplace and Open VSX.`);
  }
}

function main() {
  check(phases.includes(phase), `Unknown phase ${phase}`);
  check(dir && dir.includes('canopy-release'), 'CANOPY_RELEASE_DIR unset');
  check(!git('rev-parse', '--show-prefix'), 'Run at repository root');
  mkdirSync(dir, { recursive: true });
  if (phase === 'preflight') preflight();
  else if (phase === 'start') start();
  else if (phase === 'approval') approval();
  else if (phase === 'land') land();
  else if (phase === 'publish') publish();
  else if (phase === 'verify') verify();
  else report();
}

try {
  main();
} catch (error) {
  console.error(String(error.message || error).slice(-2000));
  process.exitCode = 1;
}
