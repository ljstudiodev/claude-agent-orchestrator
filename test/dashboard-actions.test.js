// The create / pr / clean routes. The slow actions are replaced by a fake that records what it
// was asked and answers what the test says; the real ones are covered in actions.test.js.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import * as orchestrator from '../src/core/orchestrator.js';
import { startDashboard } from '../support/dashboard-harness.js';
import { fakeQuery } from '../support/fake-query.js';

const workDir = mkdtempSync(join(tmpdir(), 'dashboard-actions-test-'));
process.chdir(workDir);
mkdirSync(join('agents', 'demo'), { recursive: true });
mkdirSync(join('agents', 'busy-one'), { recursive: true });

const config = orchestrator.loadConfig({ REPO_URL: 'https://example.com/repo.git', BRANCH_WORK_PREFIX: 'work' });

// What the fake slow action answers next, and what it was asked
let answer;
let delayMs = 0;
const asked = [];
const ok = (extra = {}) => ({ status: 'ok', message: 'done', details: 'git said hi', ...extra });
const failed = (code, message = 'it failed', details = 'fatal: something') => ({ status: 'failed', code, message, details });

const runSlowAction = async (action, name, options) => {
  asked.push({ action, name, options });
  if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
  return answer;
};

// A conversation that never finishes: the agent stays "working"
const { queryFn } = fakeQuery(() => new Promise(() => {}));

let app;
before(async () => {
  app = await startDashboard({ config, queryFn, runSlowAction });
});
after(() => app.close());

function reset(nextAnswer = ok()) {
  answer = nextAnswer;
  delayMs = 0;
  asked.length = 0;
}

// ---------- the list ----------

test('the list says which prefix the work branches use', async () => {
  const list = await app.get('/api/agents');
  assert.equal(list.status, 200);
  assert.equal(list.json.branchPrefix, 'work');
  assert.equal(list.json.reviewName, 'PR');
});

// ---------- create ----------

test('creates an agent from a name', async () => {
  reset(ok({ message: 'fresh: ready in agents/fresh, branch work/fresh' }));
  const response = await app.post('/api/agents', { name: 'fresh' });

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { name: 'fresh', message: 'fresh: ready in agents/fresh, branch work/fresh' });
  assert.deepEqual(asked, [{ action: 'create', name: 'fresh', options: undefined }]);
});

test('create refuses bad names before anything runs', async () => {
  reset();
  for (const name of ['../escape', 'a b', '-rf', 'a;b', 'x'.repeat(5) + '/y', '']) {
    const response = await app.post('/api/agents', { name });
    assert.equal(response.status, 400, JSON.stringify(name));
  }
  assert.equal((await app.post('/api/agents', { name: 42 })).status, 400);
  assert.equal((await app.post('/api/agents', {})).status, 400);
  const invalid = await app.post('/api/agents', { name: '../x' });
  assert.equal(invalid.json.code, 'invalid_name');
  assert.deepEqual(invalid.json.params, { name: '../x' });
  assert.equal(asked.length, 0);
});

test('create says so when the agent already exists, without running anything', async () => {
  reset();
  const response = await app.post('/api/agents', { name: 'demo' });
  assert.equal(response.status, 409);
  assert.equal(response.json.code, 'exists');
  assert.deepEqual(response.json.params, { name: 'demo' }, 'the page needs the name to say it in its language');
  assert.equal(asked.length, 0);
});

test('create needs the session cookie and an Origin from the dashboard', async () => {
  reset();
  const host = { Host: `127.0.0.1:${app.port}` };
  const body = { name: 'sneaky' };
  assert.equal((await app.call('POST', '/api/agents', { body, headers: { ...host, Origin: app.origin } })).status, 401);
  assert.equal((await app.call('POST', '/api/agents', { body, headers: app.authed() })).status, 403);
  assert.equal((await app.post('/api/agents', body, { Origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await app.call('POST', '/api/agents', { body: 'name=x', json: false, headers: app.authed({ Origin: app.origin, 'Content-Type': 'text/plain' }) })).status, 415);
  assert.equal((await app.call('DELETE', '/api/agents', { headers: app.authed() })).status, 405);
  assert.equal(asked.length, 0);
});

test('a failed create reports why, with what git printed, and a code', async () => {
  reset(failed('failed', 'fresh2: git failed', 'fatal: Remote branch main not found'));
  const response = await app.post('/api/agents', { name: 'fresh2' });

  assert.equal(response.status, 422);
  assert.equal(response.json.error, 'fresh2: git failed');
  assert.equal(response.json.code, 'failed');
  assert.equal(response.json.details, 'fatal: Remote branch main not found');
});

test('the runner saying "exists" is a conflict, not a server error', async () => {
  reset(failed('exists', 'x: the folder already exists'));
  assert.equal((await app.post('/api/agents', { name: 'raced' })).status, 409);
});

test('one action at a time per agent, but other agents are not held up', async () => {
  reset(ok());
  delayMs = 150;
  const [first, second, other] = await Promise.all([
    app.post('/api/agents', { name: 'same' }),
    app.post('/api/agents', { name: 'same' }),
    app.post('/api/agents', { name: 'another' }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  assert.equal([first, second].find((r) => r.status === 409).json.code, 'busy');
  assert.equal(other.status, 200);

  // and the lock is released afterwards
  delayMs = 0;
  assert.equal((await app.post('/api/agents', { name: 'same' })).status, 200);
});

// ---------- pr ----------

test('opens a pull request and returns its link', async () => {
  reset(ok({ message: 'demo: the PR was opened', url: 'https://github.com/a/b/pull/7' }));
  const response = await app.post('/api/agents/demo/pr', {});

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { message: 'demo: the PR was opened', url: 'https://github.com/a/b/pull/7' });
  assert.deepEqual(asked, [{ action: 'pr', name: 'demo', options: undefined }]);
});

test('a pull request without a link still succeeds', async () => {
  reset(ok());
  assert.equal((await app.post('/api/agents/demo/pr', {})).json.url, null);
});

test('a pull request that cannot be opened explains the problem', async () => {
  reset(failed('failed', 'demo: there are uncommitted changes. Ask the agent to commit (or discard them) first', 'From origin'));
  const response = await app.post('/api/agents/demo/pr', {});
  assert.equal(response.status, 422);
  assert.match(response.json.error, /uncommitted changes/);
  assert.equal(response.json.details, 'From origin');
});

test('pr and clean only exist for agents that exist, and only as POST with an Origin', async () => {
  reset();
  assert.equal((await app.post('/api/agents/ghost/pr', {})).status, 404);
  assert.equal((await app.post('/api/agents/ghost/clean', {})).status, 404);
  assert.equal((await app.post('/api/agents/..%2F..%2Fx/clean', {})).status, 404);
  assert.equal((await app.call('POST', '/api/agents/demo/pr', { body: {}, headers: app.authed() })).status, 403);
  assert.equal((await app.call('POST', '/api/agents/demo/clean', { body: {}, headers: app.authed() })).status, 403);
  assert.equal((await app.get('/api/agents/demo/pr')).status, 404, 'not something to GET');
  assert.equal(asked.length, 0);
});

// ---------- clean ----------

test('cleans up a merged agent', async () => {
  reset(ok({ message: 'demo: cleaned up' }));
  const response = await app.post('/api/agents/demo/clean', { logs: true });

  assert.equal(response.status, 200);
  assert.deepEqual(asked, [{ action: 'clean', name: 'demo', options: { force: false, logs: true } }]);
});

test('clean passes "force" and "logs" only when they are exactly true', async () => {
  reset();
  await app.post('/api/agents/demo/clean', { logs: 'yes', force: 1 });
  assert.deepEqual(asked[0].options, { force: false, logs: false });
});

test('a pull request that is not merged comes back as a conflict the page can recognise', async () => {
  reset(failed('not_merged', 'The PR has not been merged yet, so I will not delete anything.', ''));
  const response = await app.post('/api/agents/demo/clean', {});

  assert.equal(response.status, 409);
  assert.equal(response.json.code, 'not_merged');
});

test('deleting unmerged work needs the agent name typed, checked on the server', async () => {
  reset();
  for (const confirmName of [undefined, '', 'Demo', 'demo ', 'other', 7]) {
    const response = await app.post('/api/agents/demo/clean', { force: true, confirmName });
    assert.equal(response.status, 400, JSON.stringify(confirmName));
    assert.equal(response.json.code, 'confirm_name');
  }
  assert.equal(asked.length, 0, 'nothing ran without the right name');

  const confirmed = await app.post('/api/agents/demo/clean', { force: true, confirmName: 'demo', logs: false });
  assert.equal(confirmed.status, 200);
  assert.deepEqual(asked[0].options, { force: true, logs: false });
});

test('an agent that is still working cannot be cleaned up', async () => {
  reset();
  assert.equal((await app.post('/api/agents/busy-one/start', { task: 'a long task' })).status, 200);

  const response = await app.post('/api/agents/busy-one/clean', {});
  assert.equal(response.status, 409);
  assert.equal(response.json.code, 'running');
  assert.deepEqual(response.json.params, { name: 'busy-one' });
  assert.equal((await app.post('/api/agents/busy-one/clean', { force: true, confirmName: 'busy-one' })).json.code, 'running', 'force does not get around it');
  assert.equal(asked.length, 0);

  // once it is stopped, it can be
  await app.post('/api/agents/busy-one/stop', {});
  assert.equal((await app.post('/api/agents/busy-one/clean', {})).status, 200);
});

test('every answer to these routes is JSON that the page can read', async () => {
  reset(failed('internal', 'Unexpected error: boom', ''));
  const response = await app.post('/api/agents/demo/pr', {});
  assert.equal(response.status, 422);
  assert.equal(typeof response.json.error, 'string');
});
