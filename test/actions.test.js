// The slow actions with REAL git: a local repository stands in for the remote, so no network.
// Only the pull request itself (gh / glab) cannot run here; its checks before the push can.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { extractReviewUrl, redact, runSlowAction } from '../src/server/actions.js';
import * as orchestrator from '../src/core/orchestrator.js';

const workDir = mkdtempSync(join(tmpdir(), 'actions-test-'));
process.chdir(workDir);

const remote = join(workDir, 'remote');
const saved = {};

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
}

before(() => {
  mkdirSync(remote);
  git(remote, 'init', '-q');
  writeFileSync(join(remote, 'a.txt'), 'x');
  git(remote, 'add', '.');
  git(remote, 'commit', '-q', '-m', 'init');

  // The child process reads its configuration from the environment, like the dashboard does
  for (const key of ['REPO_URL', 'BRANCH_BASE', 'BRANCH_WORK_PREFIX', 'GIT_PROVIDER']) saved[key] = process.env[key];
  process.env.REPO_URL = remote;
  process.env.BRANCH_BASE = 'main';
  process.env.BRANCH_WORK_PREFIX = 'feature';
  process.env.GIT_PROVIDER = 'github';
});

after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// ---------- small pieces ----------

test('hides a password inside an address, wherever it shows up', () => {
  assert.equal(redact('fatal: unable to access https://you:ghp_secret@github.com/a/b.git/'), 'fatal: unable to access https://***@github.com/a/b.git/');
  assert.equal(redact('ssh://git:pw@host/x and https://user:tok@h/y'), 'ssh://***@host/x and https://***@h/y');
  assert.equal(redact('git@github.com:a/b.git and https://github.com/a/b'), 'git@github.com:a/b.git and https://github.com/a/b', 'nothing to hide, nothing changed');
});

test('finds the pull request link in what gh printed', () => {
  assert.equal(extractReviewUrl('Creating pull request...\nhttps://github.com/a/b/pull/12\n'), 'https://github.com/a/b/pull/12');
  assert.equal(extractReviewUrl('see https://example.com/docs.\nhttps://gitlab.com/g/p/-/merge_requests/3'), 'https://gitlab.com/g/p/-/merge_requests/3', 'the last one wins');
  assert.equal(extractReviewUrl('(https://github.com/a/b/pull/1).'), 'https://github.com/a/b/pull/1');
  assert.equal(extractReviewUrl('http://insecure.example/x javascript:alert(1)'), null, 'only https');
  assert.equal(extractReviewUrl('no link here'), null);
});

test('refuses unknown actions and bad names without starting anything', async () => {
  const unknown = await runSlowAction('format-disk', 'x');
  assert.deepEqual([unknown.status, unknown.code], ['failed', 'unknown']);
  for (const name of ['../escape', 'a b', '-rf', '', 'a;b']) {
    const result = await runSlowAction('create', name);
    assert.deepEqual([result.status, result.code], ['failed', 'invalid_name'], JSON.stringify(name));
  }
});

// ---------- create ----------

test('creates an agent: a real clone on its own branch', async () => {
  const result = await runSlowAction('create', 'first');
  assert.equal(result.status, 'ok', result.message + result.details);
  assert.match(result.message, /ready in/);

  assert.ok(existsSync(join(workDir, 'agents', 'first', 'a.txt')), 'the repository was cloned');
  assert.equal(git(join(workDir, 'agents', 'first'), 'branch', '--show-current'), 'feature/first');
  assert.deepEqual(orchestrator.listAgentNames(), ['first']);
  assert.ok(result.details.length > 0, 'what git printed is kept');
});

test('creating the same agent again says it already exists', async () => {
  const result = await runSlowAction('create', 'first');
  assert.deepEqual([result.status, result.code], ['failed', 'exists']);
  assert.match(result.message, /already exists/);
});

test('a failed clone leaves no half-made folder and explains why', async () => {
  const before = process.env.BRANCH_BASE;
  process.env.BRANCH_BASE = 'no-such-branch';
  try {
    const result = await runSlowAction('create', 'broken');
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'gitFailed');
    assert.doesNotMatch(result.message, /see the message above/, 'the pointer to a terminal is gone');
    assert.match(result.details, /no-such-branch/, 'git\'s own explanation is kept');
    assert.equal(existsSync(join(workDir, 'agents', 'broken')), false);
  } finally {
    process.env.BRANCH_BASE = before;
  }
});

test('refuses a branch name that is already taken on the remote', async () => {
  git(remote, 'branch', 'feature/taken');
  const result = await runSlowAction('create', 'taken');
  assert.equal(result.status, 'failed');
  assert.match(result.message, /already exists on the remote/);
  assert.equal(existsSync(join(workDir, 'agents', 'taken')), false, 'nothing was cloned');
});

test('stops an action that takes too long', async () => {
  const result = await runSlowAction('create', 'slow', { timeoutMs: 1 });
  assert.deepEqual([result.status, result.code], ['failed', 'timeout']);
  assert.match(result.message, /too long/);
});

// ---------- pr: the checks that come before the push ----------

test('does not open a pull request with nothing to propose', async () => {
  const result = await runSlowAction('pr', 'first');
  assert.equal(result.status, 'failed');
  assert.match(result.message, /no commits ahead of origin\/main/);
});

test('does not open a pull request over uncommitted changes', async () => {
  writeFileSync(join(workDir, 'agents', 'first', 'new.txt'), 'not committed');
  const result = await runSlowAction('pr', 'first');
  assert.equal(result.status, 'failed');
  assert.match(result.message, /uncommitted changes/);
});

test('does not open a pull request from the wrong branch', async () => {
  git(join(workDir, 'agents', 'first'), 'checkout', '-q', '-b', 'other');
  const result = await runSlowAction('pr', 'first');
  assert.match(result.message, /current branch is "other", expected "feature\/first"/);
  git(join(workDir, 'agents', 'first'), 'checkout', '-q', 'feature/first');
});

// ---------- clean (with a provider that answers, since gh is not available here) ----------

const provider = (state) => ({ reviewName: 'PR', reviewState: () => state });
const cleanConfig = (state) => ({ ...orchestrator.loadConfig(), provider: provider(state) });

test('clean refuses to delete a PR that was not merged, with a code the page can act on', async () => {
  await assert.rejects(
    orchestrator.cleanAgent(cleanConfig('OPEN'), 'first'),
    (error) => error instanceof orchestrator.OrchestratorError && error.code === 'not_merged',
  );
  assert.ok(existsSync(join(workDir, 'agents', 'first')), 'nothing was deleted');

  // other errors have no code
  assert.equal(new orchestrator.OrchestratorError('x').code, null);
});

test('clean with force deletes unmerged work once confirmed', async () => {
  let asked = 0;
  await orchestrator.cleanAgent(cleanConfig('OPEN'), 'first', { force: true, confirm: async () => (asked++, true) });
  assert.equal(asked, 1);
  assert.equal(existsSync(join(workDir, 'agents', 'first')), false);
});

test('clean after a merge deletes the folder and, if asked, the log', async () => {
  assert.equal((await runSlowAction('create', 'merged')).status, 'ok');
  mkdirSync(join(workDir, 'logs'), { recursive: true });
  writeFileSync(join(workDir, 'logs', 'merged.log'), 'log');

  await orchestrator.cleanAgent(cleanConfig('MERGED'), 'merged', { logs: true });
  assert.equal(existsSync(join(workDir, 'agents', 'merged')), false);
  assert.equal(existsSync(join(workDir, 'logs', 'merged.log')), false);
});

test('clean keeps a merged agent that still has uncommitted changes', async () => {
  assert.equal((await runSlowAction('create', 'dirty')).status, 'ok');
  writeFileSync(join(workDir, 'agents', 'dirty', 'wip.txt'), 'wip');

  await assert.rejects(orchestrator.cleanAgent(cleanConfig('MERGED'), 'dirty'), /uncommitted changes/);
  assert.ok(existsSync(join(workDir, 'agents', 'dirty')));
});
