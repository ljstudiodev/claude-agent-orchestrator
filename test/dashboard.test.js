import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createDashboard } from '../src/server/dashboard.js';
import * as orchestrator from '../src/core/orchestrator.js';
import { fakeQuery } from '../support/fake-query.js';

// The orchestrator works on ./agents and ./logs, so the test runs inside a throwaway folder
const workDir = mkdtempSync(join(tmpdir(), 'dashboard-test-'));
process.chdir(workDir);
mkdirSync(join('agents', 'demo'), { recursive: true });
mkdirSync(join('agents', 'other'), { recursive: true });

const config = orchestrator.loadConfig({ REPO_URL: 'https://example.com/repo.git' });
const init = { type: 'system', subtype: 'init', session_id: 's1', model: 'test-model', apiKeySource: 'none' };
const result = { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.01, duration_ms: 5 };

let permissionAnswer;
const { queryFn, calls } = fakeQuery(async ({ text, options, emit }) => {
  emit(init);
  if (text.includes('needs permission')) {
    permissionAnswer = await options.canUseTool('Bash', { command: 'ls' }, { signal: new AbortController().signal });
  }
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: `echo: ${text.slice(0, 40)}` }] }, parent_tool_use_id: null });
  emit(result);
});

let dashboard;
let port;
let origin;
let cookie;

async function freePort() {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: found } = probe.address();
      probe.close(() => resolve(found));
    });
  });
}

// node:http, not fetch, because the tests need to set the Host and Origin headers by hand
function call(method, path, { headers = {}, body, json = true } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = request(
      { host: '127.0.0.1', port, method, path, headers: { ...(json && payload ? { 'Content-Type': 'application/json' } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json: parsed });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const authed = (extra = {}) => ({ Cookie: cookie, Host: `127.0.0.1:${port}`, ...extra });
const post = (path, body, extra = {}) => call('POST', path, { body, headers: authed({ Origin: origin, ...extra }) });

// Reads an SSE stream until "done(events)" is true, then closes it
function readStream(path, done) {
  return new Promise((resolve, reject) => {
    const events = [];
    let buffer = '';
    const req = request({ host: '127.0.0.1', port, path, headers: authed() }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let split;
        while ((split = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const name = block.match(/^event: (.*)$/m)?.[1];
          const data = block.match(/^data: (.*)$/m)?.[1];
          if (name) events.push({ name, data: JSON.parse(data) });
        }
        if (done(events)) {
          req.destroy();
          resolve(events);
        }
      });
    });
    req.on('error', (error) => (error.code === 'ECONNRESET' ? resolve(events) : reject(error)));
    setTimeout(() => {
      req.destroy();
      reject(new Error(`stream timed out; got ${JSON.stringify(events.map((e) => e.name))}`));
    }, 3000);
    req.end();
  });
}

before(async () => {
  port = await freePort();
  origin = `http://localhost:${port}`;
  dashboard = createDashboard({ config, port, queryFn });
  await new Promise((resolve) => dashboard.server.listen(port, '127.0.0.1', resolve));

  const page = await call('GET', '/', { headers: { Host: `127.0.0.1:${port}` } });
  cookie = page.headers['set-cookie'][0].split(';')[0];
});

after(async () => {
  await dashboard.close();
});

// ---------- who may talk to the server ----------

test('the page hands out an HttpOnly, SameSite=Strict session cookie, and the assets do not', async () => {
  const page = await call('GET', '/', { headers: { Host: `127.0.0.1:${port}` } });
  assert.equal(page.status, 200);
  assert.match(page.headers['set-cookie'][0], /^orchestrator_session=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);

  const script = await call('GET', '/app.js', { headers: { Host: `127.0.0.1:${port}` } });
  assert.equal(script.status, 200);
  assert.equal(script.headers['set-cookie'], undefined);
});

test('the API refuses requests without a valid session cookie', async () => {
  const host = { Host: `127.0.0.1:${port}` };
  assert.equal((await call('GET', '/api/agents', { headers: host })).status, 401);
  assert.equal((await call('GET', '/api/agents', { headers: { ...host, Cookie: 'orchestrator_session=wrong' } })).status, 401);
  assert.equal((await call('GET', '/api/agents', { headers: { ...host, Cookie: `orchestrator_session=${'0'.repeat(64)}` } })).status, 401);
  assert.equal((await call('GET', '/api/agents', { headers: authed() })).status, 200);
});

test('a foreign Host header is refused even with a valid cookie (DNS rebinding)', async () => {
  const response = await call('GET', '/api/agents', { headers: { Cookie: cookie, Host: 'evil.example.com' } });
  assert.equal(response.status, 403);
  assert.equal((await call('GET', '/', { headers: { Host: 'evil.example.com' } })).status, 403);
});

test('actions need an Origin from the dashboard, a JSON body and a sane size', async () => {
  const path = '/api/agents/demo/start';
  const noOrigin = await call('POST', path, { body: { task: 'x' }, headers: authed() });
  assert.equal(noOrigin.status, 403);

  const foreign = await post(path, { task: 'x' }, { Origin: 'https://evil.example.com' });
  assert.equal(foreign.status, 403);

  const notJson = await call('POST', path, { body: 'task=x', json: false, headers: authed({ Origin: origin, 'Content-Type': 'text/plain' }) });
  assert.equal(notJson.status, 415);

  const broken = await call('POST', path, { body: '{nope', headers: authed({ Origin: origin }) });
  assert.equal(broken.status, 400);

  const huge = await post('/api/agents/demo/pr', { title: 'x'.repeat(300 * 1024) });
  assert.equal(huge.status, 413);

  const tooLong = await post(path, { task: 'x'.repeat(20001) });
  assert.equal(tooLong.status, 400);

  const noCookie = await call('POST', path, { body: { task: 'x' }, headers: { Host: `127.0.0.1:${port}`, Origin: origin } });
  assert.equal(noCookie.status, 401);
});

test('unknown agents, odd names and other paths are 404, and other methods are refused', async () => {
  for (const path of ['/api/agents/nope/chat', '/api/agents/..%2F..%2Fsecret/log', '/api/agents/demo/unknown', '/api/other', '/../.env', '/server.js']) {
    assert.equal((await call('GET', path, { headers: authed() })).status, 404, path);
  }
  assert.equal((await post('/api/agents/nope/start', { task: 'x' })).status, 404);
  assert.equal((await call('DELETE', '/api/agents/demo/stop', { headers: authed() })).status, 405);
  // POST /api/agents creates an agent now: without a name it is a bad request, not a missing route
  assert.equal((await call('POST', '/api/agents', { body: {}, headers: authed({ Origin: origin }) })).status, 400);
  assert.equal((await call('PUT', '/api/agents', { body: {}, headers: authed({ Origin: origin }) })).status, 405);
});

// ---------- talking to an agent ----------

test('chat requests for an agent that was not started from the dashboard are 404', async () => {
  assert.equal((await call('GET', '/api/agents/other/chat', { headers: authed() })).status, 404);
  assert.equal((await post('/api/agents/other/message', { text: 'hi' })).status, 404);
  assert.equal((await post('/api/agents/other/stop', {})).status, 404);
});

test('starts an agent, streams the conversation and takes follow-up messages', async () => {
  assert.equal((await post('/api/agents/demo/start', {})).status, 400, 'a task is required');

  const started = await post('/api/agents/demo/start', { task: 'Fix the login bug' });
  assert.equal(started.status, 200);
  assert.equal(started.json.state, 'working');
  assert.equal(calls.options.pathToClaudeCodeExecutable, config.claudeBin, 'the chat runs the Claude Code the configuration chose');
  assert.equal(calls.options.settingsDelivery, config.claudeSource === 'bundled' ? 'initialize' : 'argv');

  assert.equal((await post('/api/agents/demo/start', { task: 'again' })).status, 409, 'cannot start twice');

  const first = await readStream('/api/agents/demo/chat', (events) => events.some((e) => e.name === 'state' && e.data === 'waiting') || events[0]?.data.state === 'waiting');
  assert.equal(first[0].name, 'init');
  const texts = [...first[0].data.events, ...first.slice(1).filter((e) => e.name === 'event').map((e) => e.data)];
  assert.equal(texts.find((e) => e.type === 'user').text, 'Fix the login bug');

  assert.equal((await post('/api/agents/demo/message', { text: '   ' })).status, 400);
  assert.equal((await post('/api/agents/demo/message', { text: 'now add tests' })).status, 200);

  const second = await readStream('/api/agents/demo/chat', (events) => JSON.stringify(events[0]?.data.events).includes('echo: now add tests'));
  const replies = second[0].data.events.filter((e) => e.type === 'assistant_text').map((e) => e.text);
  assert.deepEqual(replies.at(-1), 'echo: now add tests');

  const list = await call('GET', '/api/agents', { headers: authed() });
  const demo = list.json.agents.find((a) => a.name === 'demo');
  assert.equal(demo.chat.state, 'waiting');
  assert.equal(demo.state, 'waiting');
  assert.equal(list.json.agents.find((a) => a.name === 'other').chat, null);
});

test('the hook log of an agent started from the dashboard gets its header', async () => {
  // The log stream never ends by itself, so it is read as a stream and closed
  const events = await readStream('/api/agents/demo/log', (items) => items.length > 0);
  assert.equal(events[0].name, 'init');
  assert.match(events[0].data, /demo/);
  assert.match(events[0].data, /Fix the login bug/);
});

test('a permission request waits for the answer sent through the API', async () => {
  await post('/api/agents/other/start', { task: 'a task that needs permission' });

  const pending = await readStream('/api/agents/other/chat', (events) => events[0]?.data.events.some((e) => e.type === 'permission'));
  const card = pending[0].data.events.find((e) => e.type === 'permission');
  assert.equal(card.status, 'pending');
  assert.equal(card.tool, 'Bash');
  assert.equal(pending[0].data.state, 'needs_permission');
  assert.equal(permissionAnswer, undefined, 'the tool must not run before the answer');

  assert.equal((await post('/api/agents/other/permission', { permissionId: card.permissionId, decision: 'maybe' })).status, 400);
  assert.equal((await post('/api/agents/other/permission', { permissionId: 'p999', decision: 'allow' })).status, 409);

  const answered = await post('/api/agents/other/permission', { permissionId: card.permissionId, decision: 'allow' });
  assert.equal(answered.status, 200);
  assert.equal((await post('/api/agents/other/permission', { permissionId: card.permissionId, decision: 'allow' })).status, 409, 'only once');

  await readStream('/api/agents/other/chat', (events) => events[0]?.data.state === 'waiting');
  assert.deepEqual(permissionAnswer, { behavior: 'allow' });
});

test('stopping an agent ends its session', async () => {
  const stopped = await post('/api/agents/demo/stop', {});
  assert.equal(stopped.status, 200);
  assert.equal(stopped.json.state, 'stopped');
  assert.equal((await post('/api/agents/demo/message', { text: 'hello?' })).status, 409);

  const list = await call('GET', '/api/agents', { headers: authed() });
  assert.equal(list.json.agents.find((a) => a.name === 'demo').state, 'idle');
});

test('an agent can be started again after it stopped', async () => {
  const again = await post('/api/agents/demo/start', { task: 'Second run' });
  assert.equal(again.status, 200);
  await post('/api/agents/demo/stop', {});
  writeFileSync('placeholder.txt', 'keeps the temp folder in use until the end');
});

test('the git routes answer about one agent, and only about changes that exist', async () => {
  const overview = await call('GET', '/api/agents/demo/git', { headers: authed() });
  assert.equal(overview.status, 200);
  assert.deepEqual(overview.json.files, []);
  assert.equal((await call('GET', '/api/agents/demo/diff?file=..%2Fplaceholder.txt', { headers: authed() })).status, 404);
  assert.equal((await call('GET', '/api/agents/nope/git', { headers: authed() })).status, 404);
});

test('files go along with a message, and closing the conversation forgets it', async () => {
  const data = Buffer.from('remember this').toString('base64');
  const started = await post('/api/agents/demo/start', { task: 'Read the note', attachments: [{ name: 'note.txt', data }] });
  assert.equal(started.status, 200);

  const events = await readStream('/api/agents/demo/chat', (items) => items[0]?.data.state === 'waiting');
  assert.deepEqual(events[0].data.events.findLast((e) => e.type === 'user').attachments, ['note.txt']);

  const binary = await post('/api/agents/demo/message', { text: 'x', attachments: [{ name: 'a.exe', data: Buffer.from([0, 1]).toString('base64') }] });
  assert.equal(binary.json.code, 'fileType');

  assert.equal((await post('/api/agents/demo/reset', {})).status, 200);
  assert.equal((await call('GET', '/api/agents/demo/chat', { headers: authed() })).status, 404);
});
