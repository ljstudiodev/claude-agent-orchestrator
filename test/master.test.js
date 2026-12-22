// The master agent: what its tools do, which of them need approval, what it is told, and how the
// dashboard exposes it. The SDK is replaced by a fake, so no Claude process starts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { z } from 'zod';
import { MASTER_NAME, createMaster, masterPrompt, masterTools } from '../src/agents/master.js';
import * as orchestrator from '../src/core/orchestrator.js';
import { startDashboard } from '../support/dashboard-harness.js';
import { fakeQuery } from '../support/fake-query.js';

const workDir = mkdtempSync(join(tmpdir(), 'master-test-'));
process.chdir(workDir);
mkdirSync(join('agents', 'demo'), { recursive: true });

const config = orchestrator.loadConfig({ REPO_URL: 'https://example.com/repo.git', BRANCH_BASE: 'develop', BRANCH_WORK_PREFIX: 'work' });
const result = { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0, duration_ms: 1 };

async function waitFor(condition, label = 'condition') {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function recordingOps(overrides = {}) {
  const calls = [];
  const record = (name, value) => (...args) => {
    calls.push([name, ...args]);
    return typeof value === 'function' ? value(...args) : value;
  };
  const ops = {
    listAgents: record('listAgents', []),
    createAgent: record('createAgent', { message: 'demo: created' }),
    startAgent: record('startAgent', {}),
    sendToAgent: record('sendToAgent'),
    conversation: record('conversation', []),
    openPr: record('openPr', { message: 'demo: the PR was opened', url: 'https://example.com/pr/1' }),
    cleanAgent: record('cleanAgent', { message: 'demo: cleaned up' }),
    ...overrides,
  };
  return { ops, calls };
}

const toolNamed = (tools, name) => tools.find((entry) => entry.name === name);

test('reading and creating agents need no approval; publishing, deleting and messaging do', () => {
  const { ops } = recordingOps();
  const names = (needsApproval) => masterTools(ops).filter((entry) => entry.needsApproval === needsApproval).map((entry) => entry.name).sort();
  assert.deepEqual(names(false), ['create_agent', 'list_agents', 'read_agent_conversation']);
  assert.deepEqual(names(true), ['clean_agent', 'open_pull_request', 'send_to_agent']);
});

test('list_agents says what each agent is doing', async () => {
  const { ops } = recordingOps({
    listAgents: async () => [
      { name: 'login', state: 'working', chat: { state: 'working' }, branch: 'work/login', review: null },
      { name: 'export', state: 'idle', chat: null, branch: 'work/export', review: { name: 'PR', state: 'OPEN' } },
    ],
  });
  const tool = toolNamed(masterTools(ops), 'list_agents');
  assert.equal(await tool.run({}), '- login: working, branch work/login\n- export: idle, branch work/export, PR OPEN');

  const empty = toolNamed(masterTools(recordingOps().ops), 'list_agents');
  assert.equal(await empty.run({}), 'There are no agents yet.');
});

test('create_agent creates the agent and only starts it when there is a task', async () => {
  const { ops, calls } = recordingOps();
  const tool = toolNamed(masterTools(ops), 'create_agent');

  assert.equal(await tool.run({ name: 'demo' }), 'demo: created');
  assert.deepEqual(calls, [['createAgent', 'demo']]);

  calls.length = 0;
  assert.match(await tool.run({ name: 'demo', task: 'Fix the login' }), /working on the task/);
  assert.deepEqual(calls, [['createAgent', 'demo'], ['startAgent', 'demo', 'Fix the login']]);
});

test('create_agent does not start anything when creating fails', async () => {
  const { ops, calls } = recordingOps({
    createAgent: async () => {
      throw new Error('demo: the agent already exists');
    },
  });
  await assert.rejects(toolNamed(masterTools(ops), 'create_agent').run({ name: 'demo', task: 'x' }), /already exists/);
  assert.equal(calls.some(([name]) => name === 'startAgent'), false);
});

test('read_agent_conversation clips long messages and says when there is nothing', async () => {
  const long = 'x'.repeat(5000);
  const { ops } = recordingOps({ conversation: () => [{ role: 'user', text: 'Do it' }, { role: 'agent', text: long }] });
  const text = await toolNamed(masterTools(ops), 'read_agent_conversation').run({ name: 'demo' });
  assert.match(text, /^user: Do it\n\nagent: x+…$/);
  assert.ok(text.length < 1700);

  const none = await toolNamed(masterTools(recordingOps().ops), 'read_agent_conversation').run({ name: 'demo' });
  assert.match(none, /no conversation/);
});

test('open_pull_request and clean_agent pass the answer on', async () => {
  const { ops } = recordingOps();
  const tools = masterTools(ops);
  assert.equal(await toolNamed(tools, 'open_pull_request').run({ name: 'demo' }), 'demo: the PR was opened: https://example.com/pr/1');
  assert.equal(await toolNamed(tools, 'clean_agent').run({ name: 'demo' }), 'demo: cleaned up');
});

test('the tool inputs refuse names that are not valid agent names', () => {
  for (const entry of masterTools(recordingOps().ops).filter((tool) => 'name' in tool.schema)) {
    const schema = z.object(entry.schema);
    assert.equal(schema.safeParse({ name: 'fix-login_2', message: 'hi' }).success, true, entry.name);
    for (const bad of ['', '-x', '../x', 'a b', 'a;b']) assert.equal(schema.safeParse({ name: bad, message: 'hi' }).success, false, `${entry.name}: ${bad}`);
  }
});

test('the master is told about the project and how to work', () => {
  const prompt = masterPrompt(config);
  assert.match(prompt, /work\/<name>/);
  assert.match(prompt, /into develop/);
  assert.match(prompt, /never claim/i);
});

test('the master runs with no built-in tools, its own tool server, and asks before changing anything', async () => {
  const { ops } = recordingOps();
  const { queryFn, calls } = fakeQuery(async ({ options, emit }) => {
    const read = await options.canUseTool('mcp__regent__list_agents', {});
    const create = await options.canUseTool('mcp__regent__create_agent', { name: 'demo', task: 'Fix' });
    const write = options.canUseTool('mcp__regent__open_pull_request', { name: 'demo' });
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } });
    calls.firstDecision = read;
    calls.createDecision = create;
    calls.writeDecision = write;
  });
  const master = createMaster({ config, ops, queryFn });
  const session = master.send('Create an agent for the login bug');

  await waitFor(() => session.state === 'needs_permission', 'needs_permission');
  const card = session.events.find((event) => event.type === 'permission');
  assert.equal(card.tool, 'open_pull_request');
  assert.equal(card.summary, 'Open the pull request of demo');
  assert.equal(card.canAlwaysAllow, true, 'the person can allow it for the rest of the conversation');
  assert.deepEqual(calls.firstDecision, { behavior: 'allow' });
  assert.deepEqual(calls.createDecision, { behavior: 'allow' }, 'creating an agent does not ask');

  assert.deepEqual(calls.options.tools, []);
  assert.deepEqual(calls.options.settingSources, []);
  assert.deepEqual(Object.keys(calls.options.mcpServers), ['regent']);
  assert.equal(calls.options.strictMcpConfig, true, 'the account connectors stay out');
  assert.match(calls.options.systemPrompt, /main agent/);

  session.resolvePermission(card.permissionId, 'deny');
  assert.equal((await calls.writeDecision).behavior, 'deny');
  master.stop();
});

test('starting twice while it is active returns the same conversation', async () => {
  const { queryFn } = fakeQuery(() => new Promise(() => {}));
  const master = createMaster({ config, ops: recordingOps().ops, queryFn });
  const first = master.send('hello');
  assert.equal(master.send('again'), first);
  master.stop();
});

// ---------- through the dashboard ----------

let app;
let fake;
before(async () => {
  fake = fakeQuery(({ emit }) => {
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'On it.' }] } });
    emit(result);
  });
  app = await startDashboard({ config, queryFn: fake.queryFn, runSlowAction: async () => ({ status: 'ok', message: 'ok', details: '' }) });
});
after(() => app.close());

test('the list says whether the master was started', async () => {
  assert.equal((await app.get('/api/agents')).json.master, null);
});

test('the master talks through the same routes as an agent, under a name no agent can have', async () => {
  assert.equal(MASTER_NAME, 'master');
  assert.equal(orchestrator.isValidName('master'), false);
  assert.equal(orchestrator.isValidName('Master'), false);
  assert.equal((await app.post('/api/agents', { name: 'master' })).status, 400);

  assert.equal((await app.get('/api/agents/master/chat')).status, 404, 'no conversation before the first message');
  assert.equal((await app.post('/api/agents/master/interrupt', {})).status, 404, 'nothing to interrupt yet');

  const started = await app.post('/api/agents/master/start', { task: 'Create an agent for the login bug' });
  assert.equal(started.status, 200);
  await waitFor(() => fake.calls.prompts.length === 1);
  assert.equal(fake.calls.prompts[0], 'Create an agent for the login bug');
  assert.equal((await app.get('/api/agents')).json.master.state !== undefined, true);

  await waitFor(() => app.dashboard.master.get().state === 'waiting', 'waiting');
  assert.equal((await app.post('/api/agents/master/message', { text: 'and another' })).status, 200);
  await waitFor(() => fake.calls.prompts.length === 2);
});

test('the master routes keep the checks the others have', async () => {
  const noOrigin = await app.call('POST', '/api/agents/master/message', { body: { text: 'x' }, headers: app.authed() });
  assert.equal(noOrigin.status, 403);
  assert.equal((await app.post('/api/agents/master/pr', {})).status, 404, 'only conversation actions exist for the master');
  assert.equal((await app.post('/api/agents/master/permission', { decision: 'maybe', permissionId: 'p1' })).status, 400);
  assert.equal((await app.post('/api/agents/master/permission', { decision: 'allow_always', permissionId: 'p1' })).status, 409, 'a known decision for a request that does not exist');
});
