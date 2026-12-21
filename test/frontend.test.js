// The page's logic that does not need a browser: how a server answer becomes a sentence in the
// chosen language, how a command is split for the terminal block, and that the scripts and
// translations stay consistent with each other and with the server.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { splitCommand } from '../public/command.js';
import { es } from '../public/locale-es.js';
import { pt } from '../public/locale-pt.js';
import { describe, fill } from '../public/messages.js';

const publicDir = new URL('../public/', import.meta.url);
const read = (name) => readFileSync(new URL(name, publicDir), 'utf8');

test('fill puts the values in the placeholders and drops the missing ones', () => {
  assert.equal(fill('Found {base} on {host}', { base: 'main', host: 'origin' }), 'Found main on origin');
  assert.equal(fill('Hello{name}!', {}), 'Hello!');
  assert.equal(fill('No placeholders', { a: 1 }), 'No placeholders');
});

test('describe uses the translated template when the code is known', () => {
  const messages = { using: 'Using {source}', signedIn: 'Signed in{method}. {using}{version}.', repoFound: 'Found {base}.' };
  const sources = { bundled: 'the bundled one' };

  const signedIn = { code: 'signedIn', params: { source: 'bundled', version: '2.1', method: 'claude.ai' }, detail: 'English' };
  assert.equal(describe(signedIn, { messages, sources }), 'Signed in (claude.ai). Using the bundled one (2.1).');
  assert.equal(describe({ code: 'signedIn', params: { source: 'bundled' }, detail: 'x' }, { messages, sources }), 'Signed in. Using the bundled one.');
  assert.equal(describe({ code: 'repoFound', params: { base: 'main' }, message: 'x' }, { messages }), 'Found main.');
});

test('describe falls back to the server text when there is no code or no translation', () => {
  assert.equal(describe({ message: 'Server words' }, { messages: {} }), 'Server words');
  assert.equal(describe({ code: 'new_code', detail: 'Detail words' }, { messages: {} }), 'Detail words');
  assert.equal(describe(new Error('boom'), { messages: {} }), 'boom');
  assert.equal(describe({}, { messages: {} }), '');
});

test('splitCommand separates the program from its arguments', () => {
  assert.deepEqual(splitCommand('gh auth login'), { name: 'gh', args: 'auth login' });
  assert.deepEqual(splitCommand('  glab   auth  login '), { name: 'glab', args: 'auth login' });
  assert.deepEqual(splitCommand('claude'), { name: 'claude', args: '' });
});

test('every script the page imports exists in public/', () => {
  const scripts = readdirSync(publicDir).filter((name) => name.endsWith('.js'));
  for (const script of scripts) {
    for (const [, target] of read(script).matchAll(/from '\/([^']+)'/g)) {
      assert.ok(scripts.includes(target), `${script} imports /${target}, which is not in public/`);
    }
  }
});

test('the page scripts and styles carry no comments', () => {
  for (const name of readdirSync(publicDir).filter((file) => /\.(js|css)$/.test(file))) {
    const text = read(name).replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
    assert.doesNotMatch(text, /(^|[^:])\/\/ |\/\*/, `${name} has a comment`);
  }
});

const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

function flatten(value, path = '') {
  if (typeof value === 'string') return [[path, value]];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => flatten(inner, path ? `${path}.${key}` : key));
}

test('a translation keeps the same placeholders as the other one', () => {
  const spanish = new Map(flatten(es));
  for (const [path, text] of flatten(pt)) {
    assert.deepEqual(placeholders(spanish.get(path)), placeholders(text), path);
  }
});

test('the translations cover every code the server answers with outside the setup', () => {
  const sources = ['core/orchestrator.js', 'agents/agent-session.js', 'server/workspace.js', 'server/http.js', 'server/dashboard.js', 'server/actions.js']
    .map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'))
    .join('\n');
  const codes = new Set([
    ...[...sources.matchAll(/code: '(\w+)'/g)].map((match) => match[1]),
    ...[...sources.matchAll(/SessionError\([^;]*?, '(\w+)'/g)].map((match) => match[1]),
  ]);
  for (const none of ['failed', 'unknown']) codes.delete(none);
  assert.ok(codes.size > 25, `found only ${codes.size} codes`);

  const english = read('text.js');
  for (const code of codes) assert.match(english, new RegExp(`\\n    ${code}: `), `en has no text for "${code}"`);
  for (const [language, locale] of [['pt', pt], ['es', es]]) {
    for (const code of codes) assert.ok(code in locale.app.problems, `${language} has no text for "${code}"`);
  }
});

test('the translations cover every code the setup can answer with', () => {
  const server = readFileSync(new URL('../src/server/setup.js', import.meta.url), 'utf8');
  const codes = new Set([
    ...[...server.matchAll(/code: '([\w.]+)'/g)].map((match) => match[1]),
    ...[...server.matchAll(/fail\('(\w+)'/g)].map((match) => match[1]),
    ...['repo', 'base', 'prefix', 'host'].map((field) => `${field}Required`),
    ...['base', 'prefix'].map((field) => `${field}Invalid`),
    ...['chosen', 'env', 'bundled', 'path'].map((source) => `notFound.${source}`),
  ]);
  assert.ok(codes.size > 30);

  for (const [language, locale] of [['pt', pt], ['es', es]]) {
    const known = { ...locale.setup.checks.messages, ...locale.setup.errors };
    for (const code of codes) assert.ok(code in known, `${language} has no text for "${code}"`);
  }
});
