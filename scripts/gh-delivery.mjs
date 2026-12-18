import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { audit } from './delivery-audit.mjs';

const repo = 'lobo1111/canopy-ext';
const { CANOPY_SPEC_CODE: code, CANOPY_SPEC_NAME: name, CANOPY_SPEC_FILE: file,
  CANOPY_SPEC_COMMIT_MESSAGE: message } = process.env;
const branch = 'canopy/' + code;
const phase = process.argv[2];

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

function run(cmd, ...args) {
  const env = { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' };
  // Prefer lobo1111 for GitHub API without flipping the global gh active user.
  if (cmd === 'gh' && !env.GH_TOKEN && !env.GITHUB_TOKEN) {
    const token = loboToken();
    env.GH_TOKEN = token;
    env.GITHUB_TOKEN = token;
  }
  const result = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env });
  if (result.error) throw result.error;
  check(result.status === 0, cmd + ' ' + args[0] + ': ' + (result.stderr || result.stdout || result.signal || 'failed (exit ' + result.status + ')').slice(-2000));
  return result.stdout.trimEnd();
}
const git = (...args) => run('git', ...args);
const gh = (...args) => run('gh', ...args, '--repo', repo);
const sha = ref => git('rev-parse', '--verify', ref);
const has = ref => git('for-each-ref', '--format=%(refname)', ref).split('\n').includes(ref);
const local = 'refs/heads/' + branch;
const remote = 'refs/remotes/origin/' + branch;
const current = () => git('branch', '--show-current');
const clean = () => check(!git('status', '--porcelain', '-uall'), 'Dirty checkout, inspect git status');
const read = path => JSON.parse(readFileSync(path, 'utf8'));

function unique(rows, label) {
  check(rows.length <= 1, 'Multiple matching ' + label);
  return rows[0];
}

// Paginate without relying on search indexing immediately after creation.
function list(path, filter) {
  const lines = run('gh', 'api', '--paginate', 'repos/' + repo + '/' + path,
    '--jq', '.[] | ' + filter + ' | @json');
  return lines ? lines.split('\n').map(line => JSON.parse(line)) : [];
}
function pull() {
  const rows = list('pulls?state=all&base=main&head=lobo1111:' + branch + '&per_page=100',
    'select(.head.repo.full_name == "' + repo + '") | {number,state,merged_at,merge_commit_sha,head:.head.sha,title,body}');
  return unique(rows, 'pull requests');
}

function start(pr, state, save) {
  clean();
  check(['main', branch].includes(current()), 'Wrong starting branch');
  check(!state.merged && (!pr || pr.state === 'open'), 'PR already merged or closed');
  check(!pr || has(remote), 'Open PR missing remote branch');
  if (has(local) && has(remote)) git('merge-base', '--is-ancestor', remote, local);
  if (has(local) || has(remote)) git('merge-base', '--is-ancestor', 'origin/main', has(local) ? local : remote);
  const issue = unique(list('issues?state=open&per_page=100',
    'select(.pull_request == null and (.title | startswith("[' + code + ']"))) | {number,url:.html_url}'), 'issues');
  if (state.number) check(issue?.number === state.number, 'Saved issue missing or closed');
  const url = issue?.url ?? gh('issue', 'create', '--title', '[' + code + '] ' + name, '--body-file', file);
  check(url.startsWith('https://github.com/' + repo + '/issues/') && /\/\d+$/.test(url), 'Invalid issue URL');
  save({ number: Number(url.split('/').pop()), url });
  if (!has(local)) {
    if (has(remote)) git('switch', '--track', '-c', branch, 'origin/' + branch);
    else git('switch', '--no-track', '-c', branch, 'origin/main');
  } else git('switch', branch);
  check(current() === branch, 'Branch switch failed');
  clean();
  console.log(branch, url);
}

function version(value) {
  check(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value), 'Expected stable semver');
  return value.split('.').map(Number);
}
function tagTarget(tag) {
  const rows = git('ls-remote', '--tags', 'origin', 'refs/tags/' + tag, 'refs/tags/' + tag + '^{}');
  return rows.split('\n').at(-1).split('\t')[0];
}
function prepare() {
  check(current() === branch, 'Wrong delivery branch');
  git('merge-base', '--is-ancestor', 'origin/main', 'HEAD');
  audit(git('diff', '--no-renames', '--name-only', '-z', 'origin/main', 'HEAD'));
  audit(git('diff', '--no-renames', '--name-only', '-z', 'origin/main'));
  audit(git('diff', '--cached', '--no-renames', '--name-only', '-z', 'origin/main'));
  audit(git('ls-files', '--others', '--exclude-standard', '-z'));
  const base = JSON.parse(git('show', 'origin/main:package.json')).version;
  const before = version(base);
  if (read('package.json').version === base) run('npm', 'version', 'patch', '--no-git-tag-version', '--ignore-scripts');
  const next = read('package.json').version;
  const after = version(next);
  const changed = after.findIndex((n, i) => n !== before[i]);
  check(changed >= 0 && after[changed] > before[changed], 'Version must increase');
  const lock = read('package-lock.json');
  check(lock.version === next && lock.packages[''].version === next, 'Lockfile version mismatch');
  check(!tagTarget('v' + next), 'Version tag already exists');
  const paths = git('ls-files', '-z', '--modified', '--others', '--exclude-standard');
  audit(paths);
  if (paths) git('--literal-pathspecs', 'add', '-A', '--', ...new Set(paths.split('\0').filter(Boolean)));
  audit(git('diff', '--cached', '--no-renames', '--name-only', '-z', 'origin/main'));
  if (git('diff', '--cached', '--name-only')) git('commit', '-m', message);
  clean();
  audit(git('diff', '--no-renames', '--name-only', '-z', 'origin/main', 'HEAD'));
  git('push', '-u', 'origin', branch);
}

function land(pr, state, save) {
  check(state.number, 'Run Start first');
  if (!pr?.merged_at) {
    check(!state.numberPR || state.numberPR === pr?.number, 'Saved PR missing or changed');
    check(!pr || pr.state === 'open', 'Closed PR');
    prepare();
    const closes = 'Closes #' + state.number;
    if (!pr) gh('pr', 'create', '--base', 'main', '--head', branch, '--title', message,
      '--body', 'Implements Canopy spec ' + code + '.\n\n' + closes);
    pr = pull();
    check(pr?.title === message && pr.body.split(/\r?\n/).includes(closes), 'Unexpected PR title or issue');
    check(pr.head === sha('HEAD'), 'PR head changed');
    git('fetch', 'origin', 'main');
    git('merge-base', '--is-ancestor', 'origin/main', 'HEAD');
    save({ head: sha('HEAD'), numberPR: pr.number });
    gh('pr', 'merge', String(pr.number), '--squash', '--match-head-commit', state.head);
    pr = pull();
  }
  check(pr?.merged_at && pr.merge_commit_sha && pr.number === state.numberPR && pr.head === state.head,
    'Expected squash merge is not confirmed');
  clean();
  check([branch, 'main'].includes(current()), 'Wrong checkout for cleanup');
  git('fetch', '--prune', 'origin');
  check(sha('origin/main') === pr.merge_commit_sha, 'main moved beyond merge');
  if (has(local)) check(sha(local) === state.head, 'Local branch changed');
  if (has('refs/heads/main')) git('merge-base', '--is-ancestor', 'refs/heads/main', 'origin/main');
  if (has(remote)) git('push', '--force-with-lease=' + local + ':' + state.head, 'origin', ':' + local);
  git('switch', 'main');
  git('pull', '--ff-only', 'origin', 'main');
  check(sha('HEAD') === pr.merge_commit_sha, 'Unexpected main HEAD');
  if (has(local)) git('branch', '-D', branch);
  save({ merged: pr.merge_commit_sha });
  console.log('Merged PR #' + pr.number, state.merged);
}

function release(state) {
  clean();
  check(current() === 'main' && sha('HEAD') === state.merged && sha('origin/main') === state.merged,
    'Expected merged main');
  const value = read('package.json').version;
  version(value);
  const tag = 'v' + value;
  const target = tagTarget(tag);
  const existing = unique(list('releases?per_page=100',
    'select(.tag_name == "' + tag + '") | {draft}'), 'releases');
  if (target || existing) {
    check(target === state.merged && existing?.draft === false, 'Conflicting or incomplete release ' + tag);
    console.log('Already released', tag);
  } else console.log(gh('release', 'create', tag, '--target', state.merged, '--generate-notes'));
}

function main() {
  if (phase === '--help') return console.log('start: reuse open [CODE] issue and local/remote canopy/CODE or create from origin/main\nland: reuse PR, squash and delete branch\nrelease: skip matching published tag');
  check(['start', 'land', 'release'].includes(phase) && /^(FEAT|FIX|DOCS|CHORE)-[1-9]\d*$/.test(code)
    && name && message && file, 'Missing or invalid Canopy spec environment');
  check(!git('rev-parse', '--show-prefix'), 'Run at repository root');
  for (const flags of [[], ['--push']]) {
    check(/^(https:\/\/github\.com\/|git@github\.com:)lobo1111\/canopy-ext(\.git)?$/.test(
      git('remote', 'get-url', ...flags, '--all', 'origin')), 'Unexpected origin');
  }
  const path = git('rev-parse', '--git-common-dir') + '/delivery-' + code + '.json';
  const state = existsSync(path) ? read(path) : {};
  function save(fields) {
    writeFileSync(path + '.tmp', JSON.stringify(Object.assign(state, fields)));
    renameSync(path + '.tmp', path);
  }
  git('fetch', '--prune', 'origin');
  if (phase === 'release') release(state);
  else if (phase === 'start') start(pull(), state, save);
  else land(pull(), state, save);
}
try { main(); } catch (error) {
  console.error(error.message.slice(-2000));
  process.exitCode = 1;
}
