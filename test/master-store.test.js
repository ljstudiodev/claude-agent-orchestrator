// The main agent's conversation survives a restart: it is saved to disk, taken up again with its
// history and its "always allow" choices, goes on with the same SDK session, and can be reset.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentSession } from '../src/agents/agent-session.js';
import { createMaster } from '../src/agents/master.js';
import { createMasterStore } from '../src/agents/master-store.js';
import * as orchestrator from '../src/core/orchestrator.js';
import { fakeQuery } from '../support/fake-query.js';

const config = orchestrator.loadConfig({ REPO_URL: 'https://example.com/repo.git', BRANCH_BASE: 'main', BRANCH_WORK_PREFIX: 'work' });
const ops = { listAgents: async () => [], createAgent: async () => ({ message: 'ok' }) };

const folder = () => mkdtempSync(join(tmpdir(), 'master-store-'));
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function waitFor(condition, label = 'condition') {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function replying(text) {
  return fakeQuery(({ emit }) => {
    emit({ type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'm', apiKeySource: 'none' });
    emit({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0, duration_ms: 1 });
  });
}

test('the store saves, reads back, ignores a broken file and clears', async () => {
  const file = join(folder(), 'state', 'main-agent.json');
  const store = createMasterStore(file);
  assert.equal(store.load(), null, 'nothing saved yet');

  store.save({ events: [{ id: 1, type: 'user', text: 'hi' }], sessionId: 's1', alwaysAllowed: ['mcp__regent__send_to_agent'] });
  store.flush();
  assert.deepEqual(store.load(), { events: [{ id: 1, type: 'user', text: 'hi' }], sessionId: 's1', alwaysAllowed: ['mcp__regent__send_to_agent'] });
  assert.equal(existsSync(`${file}.tmp`), false, 'no temporary file is left');

  writeFileSync(file, '{ not json');
  assert.equal(store.load(), null, 'a broken file is ignored, not fatal');

  store.save({ events: [{ id: 1, type: 'user', text: 'x' }] });
  store.clear();
  await settle();
  assert.equal(existsSync(file), false, 'a save that was waiting does not come back after clear');
});

test('the store keeps only the end of a very long conversation', () => {
  const file = join(folder(), 'main-agent.json');
  const store = createMasterStore(file);
  store.save({ events: Array.from({ length: 700 }, (_, index) => ({ id: index + 1, type: 'user', text: 'x' })) });
  store.flush();
  const { events } = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(events.length, 500);
  assert.equal(events.at(-1).id, 700);
});

test('a session taken up from a saved conversation keeps its history, ids and permissions', () => {
  const session = new AgentSession({
    name: 'master',
    folder: process.cwd(),
    restore: {
      sessionId: 'sdk-1',
      alwaysAllowed: ['tool-a'],
      events: [
        { id: 4, type: 'user', text: 'hello' },
        { id: 7, type: 'permission', permissionId: 'p3', status: 'pending', tool: 'tool-b' },
      ],
    },
  });
  assert.equal(session.state, 'idle');
  assert.equal(session.sessionId, 'sdk-1');
  assert.deepEqual(session.alwaysAllowed, ['tool-a']);
  assert.equal(session.events[1].status, 'denied', 'a request nobody can answer anymore is closed');
});

test('after a restart the conversation is back and the next message goes on with the same SDK session', async () => {
  const stateFile = join(folder(), 'main-agent.json');

  const first = replying('Hello there');
  const before = createMaster({ config, ops, queryFn: first.queryFn, store: createMasterStore(stateFile) });
  const session = before.send('Hi');
  await waitFor(() => session.state === 'waiting', 'first answer');
  before.stop(); // the server shuts down: the conversation is flushed to disk

  const second = replying('Welcome back');
  const after = createMaster({ config, ops, queryFn: second.queryFn, store: createMasterStore(stateFile) });
  const restored = after.get();
  assert.ok(restored, 'the conversation is there before anything is said');
  assert.equal(restored.state, 'idle');
  assert.deepEqual(restored.events.filter((event) => event.type === 'assistant_text').map((event) => event.text), ['Hello there']);

  after.send('And now?');
  await waitFor(() => second.calls.prompts.length === 1, 'the prompt');
  assert.equal(second.calls.options.resume, 'sdk-1', 'Claude goes on from the saved session');
  await waitFor(() => restored.state === 'waiting', 'second answer');
  assert.equal(after.get(), restored, 'the same conversation object, so open streams keep working');
  assert.equal(restored.events.filter((event) => event.type === 'user').length, 2);
  after.stop();
});

test('"always allow" is remembered across a restart', async () => {
  const stateFile = join(folder(), 'main-agent.json');
  const { queryFn } = fakeQuery(async ({ options, emit }) => {
    options.canUseTool('mcp__regent__send_to_agent', { name: 'demo' });
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'asked' }] } });
  });
  const before = createMaster({ config, ops, queryFn, store: createMasterStore(stateFile) });
  const session = before.send('Make one');
  await waitFor(() => session.state === 'needs_permission', 'the card');
  const card = session.events.find((event) => event.type === 'permission');
  session.resolvePermission(card.permissionId, 'allow_always');
  await settle();
  before.stop();

  const decisions = [];
  const restoredQuery = fakeQuery(async ({ options }) => {
    decisions.push(await options.canUseTool('mcp__regent__send_to_agent', { name: 'again' }));
  });
  const after = createMaster({ config, ops, queryFn: restoredQuery.queryFn, store: createMasterStore(stateFile) });
  assert.deepEqual(after.get().alwaysAllowed, ['mcp__regent__send_to_agent']);
  after.send('One more');
  await waitFor(() => decisions.length === 1, 'the decision');
  assert.deepEqual(decisions[0], { behavior: 'allow' }, 'no card this time');
  assert.equal(after.get().events.filter((event) => event.type === 'permission').length, 1);
  after.stop();
});

test('a new conversation forgets the old one for good', async () => {
  const stateFile = join(folder(), 'main-agent.json');
  const { queryFn } = replying('Hello');
  const master = createMaster({ config, ops, queryFn, store: createMasterStore(stateFile) });
  const session = master.send('Hi');
  await waitFor(() => session.state === 'waiting', 'answer');

  master.reset();
  await settle();
  assert.equal(master.get(), null);
  assert.equal(existsSync(stateFile), false, 'nothing is left on disk, even from events that were still being saved');

  const again = createMaster({ config, ops, queryFn, store: createMasterStore(stateFile) });
  assert.equal(again.get(), null, 'a restart starts clean');
  master.stop();
});
