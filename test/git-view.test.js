import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitDiff, fileDiff, gitOverview } from '../src/core/git-view.js';
import * as orchestrator from '../src/core/orchestrator.js';

// The orchestrator works on ./agents, so the test runs inside a throwaway folder
process.chdir(mkdtempSync(join(tmpdir(), 'git-view-test-')));

const config = orchestrator.loadConfig({ REPO_URL: 'https://example.com/repo.git' });
const clone = join('agents', 'demo');
const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: clone, encoding: 'utf8' });
const write = (file, text) => writeFileSync(join(clone, file), text);

mkdirSync(clone, { recursive: true });
git('init', '-q', '-b', 'main');
git('config', 'core.autocrlf', 'false');
write('a.txt', 'one\n');
git('add', 'a.txt');
git('commit', '-q', '-m', 'init');
git('update-ref', 'refs/remotes/origin/main', 'HEAD');
git('switch', '-q', '-c', 'feature/demo');
write('b.txt', 'two\n');
git('add', 'b.txt');
git('commit', '-q', '-m', 'feat: add b');
write('a.txt', 'changed\n');
mkdirSync(join(clone, 'src'));
write(join('src', 'new.js'), 'const x = 1;\n');
write('image.bin', Buffer.from([1, 0, 2]));
writeFileSync('secret.txt', 'outside the clone\n');

test('the overview lists the branch, the changed files and the commits ahead of the base', async () => {
  const overview = await gitOverview(config, 'demo');
  assert.equal(overview.branch, 'feature/demo');
  assert.equal(overview.ahead, 1);
  assert.equal(overview.behind, 0);
  assert.deepEqual(overview.commits.map((commit) => commit.subject), ['feat: add b']);
  const files = Object.fromEntries(overview.files.map((file) => [file.path, file]));
  assert.deepEqual(Object.keys(files).sort(), ['a.txt', 'image.bin', 'src/new.js']);
  assert.deepEqual(files['a.txt'], { path: 'a.txt', status: 'M', added: 1, removed: 1 });
  assert.equal(files['src/new.js'].status, 'U');
});

test('a diff is shown for a changed file, a new file and one of the commits', async () => {
  assert.match((await fileDiff('demo', 'a.txt')).diff, /^-one$/m);
  assert.equal((await fileDiff('demo', 'src/new.js')).diff, '+const x = 1;');
  assert.equal((await fileDiff('demo', 'image.bin')).binary, true);
  const [commit] = (await gitOverview(config, 'demo')).commits;
  assert.match((await commitDiff(config, 'demo', commit.hash)).diff, /^\+two$/m);
});

test('only what is in those lists can be asked for', async () => {
  for (const path of ['../../secret.txt', 'b.txt', ':(top)a.txt', '.git/config', '', null]) {
    assert.equal(await fileDiff('demo', path), null, String(path));
  }
  const base = git('rev-parse', 'origin/main').trim();
  for (const hash of [base, 'HEAD', '--output=x', '']) {
    assert.equal(await commitDiff(config, 'demo', hash), null, hash);
  }
});

test('a folder that is not a clone has no branch', async () => {
  for (const [name, folder] of [['plain', join('agents', 'plain')], ['broken', join('agents', 'broken', '.git')]]) {
    mkdirSync(folder, { recursive: true });
    const overview = await gitOverview(config, name);
    assert.equal(overview.branch, null, name);
    assert.deepEqual(overview.files, [], name);
    assert.equal(await fileDiff(name, 'a.txt').catch(() => null), null, name);
  }
});
