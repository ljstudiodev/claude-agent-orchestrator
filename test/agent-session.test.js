import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentSession } from '../src/agents/agent-session.js';
import { fakeQuery } from '../support/fake-query.js';

const FOLDER = join(tmpdir(), 'agent-session-test-folder');

const init = { type: 'system', subtype: 'init', session_id: 's1', model: 'test-model', apiKeySource: 'none' };
const assistant = (...content) => ({ type: 'assistant', message: { content }, parent_tool_use_id: null });
const result = { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.01, duration_ms: 5 };

async function waitFor(condition, label = 'condition') {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const types = (session) => session.events.map((event) => event.type);

test('turns the SDK stream into UI events and ends up waiting for the user', async () => {
  const { queryFn } = fakeQuery(({ emit }) => {
    emit(init);
    emit(assistant({ type: 'text', text: 'Looking at it.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }));
    emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'all green' }] }] } });
    emit(result);
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'full prompt', display: 'Fix the bug' });
  await waitFor(() => session.state === 'waiting', 'waiting');

  assert.deepEqual(types(session), ['user', 'session', 'assistant_text', 'tool_use', 'tool_result', 'result']);
  assert.equal(session.events[0].text, 'Fix the bug', 'the person sees the task, not the full prompt');
  assert.equal(session.events[3].summary, 'npm test');
  assert.equal(session.events[4].text, 'all green');
  assert.equal(session.events[5].costUsd, 0.01);
  assert.equal(session.sessionId, 's1');
  session.stop();
});

test('sends the full prompt first and follow-up messages after it, in order', async () => {
  const { queryFn, calls } = fakeQuery(({ emit }) => emit(result));
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'full prompt', display: 'task' });
  await waitFor(() => session.state === 'waiting');
  session.send('  now do the second thing  ');
  assert.equal(session.state, 'working');
  await waitFor(() => session.state === 'waiting' && calls.prompts.length === 2);

  assert.deepEqual(calls.prompts, ['full prompt', 'now do the second thing']);
  assert.equal(session.events.filter((e) => e.type === 'user').at(-1).text, 'now do the second thing');
  session.stop();
});

test('rejects empty messages, double starts and messages to a stopped agent', async () => {
  const { queryFn } = fakeQuery(({ emit }) => emit(result));
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  assert.throws(() => session.send('hi'), /not running/);
  session.start({ prompt: 'p' });
  assert.throws(() => session.start({ prompt: 'p' }), /already started/);
  await waitFor(() => session.state === 'waiting');
  assert.throws(() => session.send('   '), /empty/);

  session.stop();
  assert.equal(session.state, 'stopped');
  assert.throws(() => session.send('hi'), /not running/);
});

test('holds a tool permission until a person allows it', async () => {
  let decision;
  const { queryFn } = fakeQuery(async ({ options, emit }) => {
    emit(init);
    decision = await options.canUseTool('Bash', { command: 'rm -rf build' }, { signal: new AbortController().signal });
    emit(result);
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });
  const live = [];
  session.on('event', (event) => live.push(event));

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'needs_permission', 'needs_permission');

  const card = session.events.find((e) => e.type === 'permission');
  assert.equal(card.tool, 'Bash');
  assert.equal(card.summary, 'rm -rf build');
  assert.equal(card.status, 'pending');
  assert.equal(decision, undefined, 'the tool must not run before the answer');

  assert.equal(session.resolvePermission(card.permissionId, 'allow'), true);
  await waitFor(() => session.state === 'waiting');

  assert.deepEqual(decision, { behavior: 'allow' });
  assert.equal(card.status, 'allowed');
  assert.ok(live.some((e) => e.type === 'permission_resolved' && e.status === 'allowed'));
  assert.equal(session.resolvePermission(card.permissionId, 'allow'), false, 'a request can only be answered once');
  session.stop();
});

test('a denial reaches the agent with a message', async () => {
  let decision;
  const { queryFn } = fakeQuery(async ({ options, emit }) => {
    decision = await options.canUseTool('Write', { file_path: 'a.txt', content: 'x' }, { signal: new AbortController().signal });
    emit(result);
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'needs_permission');
  session.resolvePermission(session.events.find((e) => e.type === 'permission').permissionId, 'deny', 'not now');
  await waitFor(() => session.state === 'waiting');

  assert.deepEqual(decision, { behavior: 'deny', message: 'not now' });
  session.stop();
});

test('lets read-only tools inside the agent folder through without asking', async () => {
  const outcomes = {};
  const { queryFn } = fakeQuery(async ({ options, emit }) => {
    const ask = (name, input) => options.canUseTool(name, input, { signal: new AbortController().signal });
    outcomes.readInside = await ask('Read', { file_path: join(FOLDER, 'src', 'a.js') });
    outcomes.relative = await ask('Read', { file_path: 'src/a.js' });
    outcomes.grepDefault = await ask('Grep', { pattern: 'todo' });
    outcomes.globInside = await ask('Glob', { pattern: '*.js', path: 'src' });
    emit(result);
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'waiting');

  for (const outcome of Object.values(outcomes)) assert.deepEqual(outcome, { behavior: 'allow' });
  assert.equal(session.events.some((e) => e.type === 'permission'), false, 'no card for allowed reads');
  session.stop();
});

test('asks before reading outside the folder and before any write or command', async () => {
  const { queryFn } = fakeQuery(async ({ options }) => {
    const signal = new AbortController().signal;
    options.canUseTool('Read', { file_path: join(FOLDER, '..', 'secret.txt') }, { signal });
    options.canUseTool('Read', { file_path: 'C:\\Windows\\win.ini' }, { signal });
    options.canUseTool('Grep', { pattern: 'x', path: '../other' }, { signal });
    options.canUseTool('Edit', { file_path: 'a.js' }, { signal });
    options.canUseTool('Bash', { command: 'ls' }, { signal });
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.events.filter((e) => e.type === 'permission').length === 5, 'five permission cards');
  assert.equal(session.state, 'needs_permission');
  session.stop();
});

test('stopping the agent denies pending requests and closes the SDK query', async () => {
  let decision;
  const { queryFn, calls } = fakeQuery(async ({ options }) => {
    decision = await options.canUseTool('Bash', { command: 'sleep 99' }, { signal: new AbortController().signal });
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'needs_permission');
  session.stop();
  await waitFor(() => decision !== undefined, 'decision');

  assert.equal(decision.behavior, 'deny');
  assert.equal(session.state, 'stopped');
  assert.equal(calls.closed, 1);
  assert.equal(calls.options.abortController.signal.aborted, true);
});

test('interrupt denies pending requests and asks the SDK to stop the turn', async () => {
  let decision;
  const { queryFn, calls } = fakeQuery(async ({ options }) => {
    decision = await options.canUseTool('Bash', { command: 'sleep 99' }, { signal: new AbortController().signal });
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'needs_permission');
  await session.interrupt();
  await waitFor(() => decision !== undefined);

  assert.equal(decision.behavior, 'deny');
  assert.equal(calls.interrupted, 1);
  session.stop();
});

test('an SDK failure becomes an error event and the error state', async () => {
  const queryFn = () => ({
    async *[Symbol.asyncIterator]() {
      throw new Error('Claude Code exited with code 1');
    },
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'error', 'error state');

  const error = session.events.find((e) => e.type === 'error');
  assert.match(error.message, /exited with code 1/);
  assert.throws(() => session.send('hi'), /not running/);
});

test('passes the folder, hook settings and executable to the SDK', async () => {
  const { queryFn, calls } = fakeQuery(({ emit }) => emit(result));
  const session = new AgentSession({
    name: 'a',
    folder: FOLDER,
    settings: '{"hooks":{}}',
    claudeBin: 'C:/tools/claude.exe',
    settingsDelivery: 'initialize',
    queryFn,
  });

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'waiting');

  assert.equal(calls.options.cwd, FOLDER);
  assert.equal(calls.options.settings, '{"hooks":{}}');
  assert.equal(calls.options.pathToClaudeCodeExecutable, 'C:/tools/claude.exe');
  assert.equal(calls.options.settingsDelivery, 'initialize');
  session.stop();
});

test('without hook settings no delivery option is sent', async () => {
  const { queryFn, calls } = fakeQuery(({ emit }) => emit(result));
  const session = new AgentSession({ name: 'a', folder: FOLDER, settingsDelivery: 'initialize', queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.state === 'waiting');
  assert.equal('settingsDelivery' in calls.options, false);
  session.stop();
});

test('"always allow" lasts for the conversation, for that tool only, and answers the ones already waiting', async () => {
  const decisions = [];
  const { queryFn } = fakeQuery(async ({ options, emit }) => {
    const first = options.canUseTool('Create', { name: 'a' });
    const second = options.canUseTool('Create', { name: 'b' });
    decisions.push(first, second);
    await first;
    decisions.push(await options.canUseTool('Create', { name: 'c' }));
    decisions.push(options.canUseTool('Delete', { name: 'd' }));
    emit(result);
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn, allowAlways: true });

  session.start({ prompt: 'p' });
  await waitFor(() => session.events.filter((e) => e.type === 'permission').length === 2, 'two cards');
  const [card, other] = session.events.filter((e) => e.type === 'permission');
  assert.equal(card.canAlwaysAllow, true);

  assert.equal(session.resolvePermission(card.permissionId, 'allow_always'), true);
  await waitFor(() => session.events.filter((e) => e.type === 'permission').length === 3, 'the Delete card');

  assert.equal(card.status, 'allowed');
  assert.equal(card.always, true);
  assert.equal(other.status, 'allowed', 'the same tool that was already waiting is answered too');
  assert.equal(session.events.filter((e) => e.tool === 'Create').length, 2, 'the third Create did not ask');
  assert.equal(session.events.filter((e) => e.type === 'permission').at(-1).tool, 'Delete', 'another tool still asks');
  session.stop();
});

test('without the option, "always allow" is a plain allow and nothing is remembered', async () => {
  const { queryFn } = fakeQuery(async ({ options, emit }) => {
    await options.canUseTool('Create', {});
    options.canUseTool('Create', {});
    emit(result);
  });
  const session = new AgentSession({ name: 'a', folder: FOLDER, queryFn });

  session.start({ prompt: 'p' });
  await waitFor(() => session.events.some((e) => e.type === 'permission'));
  const card = session.events.find((e) => e.type === 'permission');
  assert.equal(card.canAlwaysAllow, false);
  session.resolvePermission(card.permissionId, 'allow_always');
  await waitFor(() => session.events.filter((e) => e.type === 'permission').length === 2, 'asks again');
  assert.equal(card.always, undefined);
  session.stop();
});
