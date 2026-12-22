import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameAgent, slug } from '../src/agents/agent-name.js';

const answering = (result, seen = {}) =>
  async function* queryFn(request) {
    Object.assign(seen, request);
    yield { type: 'result', is_error: false, result };
  };

test('a slug has no accents, spaces or symbols', () => {
  assert.equal(slug('  Corrigir: Exportação em CSV! '), 'corrigir-exportacao-em-csv');
  assert.equal(slug(null), '');
});

test('the name is what the model answers, asked without tools, settings or connectors', async () => {
  const seen = {};
  assert.equal(await nameAgent('Add CSV export', { queryFn: answering('add-csv-export\n', seen) }), 'add-csv-export');
  assert.deepEqual(seen.options.tools, []);
  assert.deepEqual(seen.options.settingSources, []);
  assert.equal(seen.options.strictMcpConfig, true);
});

test('without an answer the first words of the task are used', async () => {
  const failing = () => {
    throw new Error('offline');
  };
  assert.equal(await nameAgent('Adicione exportação em CSV no relatório', { queryFn: failing }), 'adicione-exportacao-em-csv');
  assert.equal(await nameAgent('???', { queryFn: failing }), 'agent');
});

test('a name already in use gets a number', async () => {
  const taken = ['add-export', 'Add-Export-2'];
  assert.equal(await nameAgent('x', { taken, queryFn: answering('add-export') }), 'add-export-3');
});
