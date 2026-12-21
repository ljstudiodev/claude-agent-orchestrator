import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createDashboard } from '../src/server/dashboard.js';
import { needsSetup } from '../src/server/setup.js';

// A first run: a folder with no .env file
const workDir = mkdtempSync(join(tmpdir(), 'setup-mode-test-'));
process.chdir(workDir);

const servers = [];
const cleanEnv = ['REPO_URL', 'BRANCH_BASE', 'BRANCH_WORK_PREFIX', 'GIT_PROVIDER', 'GITLAB_HOST'];
for (const key of cleanEnv) delete process.env[key];

async function freePort() {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// Starts a dashboard with no configuration and gives helpers bound to it
async function startSetupDashboard(setupTools) {
  const port = await freePort();
  const dashboard = createDashboard({ config: null, port, setupTools });
  await new Promise((resolve) => dashboard.server.listen(port, '127.0.0.1', resolve));
  servers.push(dashboard);

  const origin = `http://localhost:${port}`;
  const call = (method, path, { headers = {}, body, json = true } = {}) =>
    new Promise((resolve, reject) => {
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

  const page = await call('GET', '/', { headers: { Host: `127.0.0.1:${port}` } });
  const cookie = page.headers['set-cookie'][0].split(';')[0];
  const authed = (extra = {}) => ({ Cookie: cookie, Host: `127.0.0.1:${port}`, ...extra });

  return {
    dashboard,
    port,
    cookie,
    call,
    get: (path) => call('GET', path, { headers: authed() }),
    post: (path, body, extra = {}) => call('POST', path, { body, headers: authed({ Origin: origin, ...extra }) }),
    authed,
    origin,
  };
}

// Tools that record what they were asked and answer what the test says
function fakeTools({ access = { ok: true, message: 'Found the main branch.' }, claude = { ok: true, message: 'Claude Code 2.1.258' }, delay = 0 } = {}) {
  const seen = { checks: [], tests: [], writes: [], claude: [] };
  return {
    seen,
    tools: {
      runChecks: async (options) => {
        seen.checks.push(options);
        return [{ id: 'git', label: 'Git', required: true, status: 'ok', detail: 'git version 2' }];
      },
      testRepo: async (input) => {
        seen.tests.push(input);
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        return access;
      },
      testClaude: async (path) => {
        seen.claude.push(path);
        return claude;
      },
      writeEnvFile: (settings) => {
        seen.writes.push(settings);
        return '.env';
      },
      loadConfig: () => ({ repo: 'x', base: 'main', providerName: 'github', provider: { reviewName: 'PR' }, claudeBin: 'claude', workPrefix: 'feature' }),
    },
  };
}

after(async () => {
  await Promise.all(servers.map((dashboard) => dashboard.close()));
  for (const key of cleanEnv) delete process.env[key];
});

before(() => {
  assert.equal(needsSetup(), true, 'the test folder must start without a .env');
});

const VALID = { repo: 'git@github.com:you/project.git', base: 'main', prefix: 'feature', provider: 'github' };

// ---------- before the setup is saved ----------

test('in setup mode the page and the setup state are available, everything else is not', async () => {
  const { tools } = fakeTools();
  const app = await startSetupDashboard(tools);

  const setupState = await app.get('/api/setup');
  assert.equal(setupState.status, 200);
  assert.equal(setupState.json.needed, true);
  assert.deepEqual(setupState.json.defaults, { base: 'main', prefix: 'feature', provider: 'github' });

  for (const path of ['/api/agents', '/api/agents/demo/chat', '/api/agents/demo/log', '/api/agents/demo/review']) {
    const response = await app.get(path);
    assert.equal(response.status, 409, path);
    assert.equal(response.json.setup, true, path);
  }
  assert.equal((await app.post('/api/agents/demo/start', { task: 'x' })).status, 409);
});

test('the setup API needs the session cookie, a known Host and an Origin for POSTs', async () => {
  const { tools, seen } = fakeTools();
  const app = await startSetupDashboard(tools);
  const host = { Host: `127.0.0.1:${app.port}` };

  assert.equal((await app.call('GET', '/api/setup', { headers: host })).status, 401);
  assert.equal((await app.call('GET', '/api/setup/checks', { headers: { ...host, Cookie: 'orchestrator_session=nope' } })).status, 401);
  assert.equal((await app.call('GET', '/api/setup', { headers: { Cookie: app.cookie, Host: 'evil.example.com' } })).status, 403);

  for (const path of ['/api/setup/test', '/api/setup/save']) {
    assert.equal((await app.call('POST', path, { body: VALID, headers: app.authed() })).status, 403, `${path} without Origin`);
    assert.equal((await app.post(path, VALID, { Origin: 'https://evil.example.com' })).status, 403, `${path} foreign Origin`);
    assert.equal((await app.call('POST', path, { body: VALID, headers: { ...host, Origin: app.origin } })).status, 401, `${path} without cookie`);
    assert.equal((await app.call('POST', path, { body: 'repo=x', json: false, headers: app.authed({ Origin: app.origin, 'Content-Type': 'text/plain' }) })).status, 415);
  }
  assert.equal(seen.tests.length + seen.writes.length, 0, 'nothing ran for a refused request');
});

test('checks run for the chosen provider and refuse a bad one', async () => {
  const { tools, seen } = fakeTools();
  const app = await startSetupDashboard(tools);

  const github = await app.get('/api/setup/checks');
  assert.equal(github.status, 200);
  assert.equal(github.json.checks[0].id, 'git');
  assert.deepEqual(seen.checks[0], { provider: 'github', gitlabHost: undefined, claudeBin: undefined });

  await app.get('/api/setup/checks?provider=gitlab&gitlabHost=gitlab.acme.com');
  assert.deepEqual(seen.checks[1], { provider: 'gitlab', gitlabHost: 'gitlab.acme.com', claudeBin: undefined });
});

test('the repository test validates the form and reports what git found', async () => {
  const { tools, seen } = fakeTools({ access: { ok: false, message: 'The repository was reached, but it has no branch called "main".' } });
  const app = await startSetupDashboard(tools);

  const response = await app.post('/api/setup/test', VALID);
  assert.equal(response.status, 200);
  assert.equal(response.json.ok, false);
  assert.match(response.json.message, /no branch/);
  assert.deepEqual(seen.tests[0], { repo: VALID.repo, base: 'main' });
  assert.equal(seen.writes.length, 0, 'testing never writes the file');
});

test('dangerous or malformed input is refused before git or the disk is touched', async () => {
  const { tools, seen } = fakeTools();
  const app = await startSetupDashboard(tools);

  for (const bad of [
    { ...VALID, repo: 'ext::sh -c "touch /tmp/pwned"' },
    { ...VALID, repo: '--upload-pack=calc' },
    { ...VALID, repo: 'https://you:ghp_secret@github.com/you/p.git' },
    { ...VALID, repo: 'https://github.com/you/p.git\nGIT_PROVIDER=gitlab' },
    { ...VALID, repo: '' },
    { ...VALID, base: 'main; rm -rf' },
    { ...VALID, prefix: '../x' },
    { ...VALID, provider: 'bitbucket' },
    { ...VALID, provider: 'gitlab', gitlabHost: 'a b' },
  ]) {
    for (const path of ['/api/setup/test', '/api/setup/save']) {
      const response = await app.post(path, bad);
      assert.equal(response.status, 400, `${path} ${JSON.stringify(bad)}`);
      assert.ok(response.json.error);
    }
  }
  assert.equal((await app.post('/api/setup/save', ['not', 'an', 'object'])).status, 400);
  assert.equal(seen.tests.length + seen.writes.length, 0);
  assert.equal(needsSetup(), true);
});

test('saving does not write anything when the repository cannot be reached', async () => {
  const { tools, seen } = fakeTools({ access: { ok: false, message: 'Could not reach the repository: not found' } });
  const app = await startSetupDashboard(tools);

  const response = await app.post('/api/setup/save', VALID);
  assert.equal(response.status, 422);
  assert.match(response.json.error, /Could not reach/);
  assert.equal(seen.writes.length, 0);
  assert.equal((await app.get('/api/setup')).json.needed, true, 'still in setup mode');
});

test('two saves at the same time: one wins, the other is told to wait', async () => {
  const { tools, seen } = fakeTools({ delay: 80 });
  const app = await startSetupDashboard(tools);

  const [a, b] = await Promise.all([app.post('/api/setup/save', VALID), app.post('/api/setup/save', VALID)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(seen.writes.length, 1);
});

test('after saving, the setup is closed and the normal API takes over', async () => {
  const { tools, seen } = fakeTools();
  const app = await startSetupDashboard(tools);

  const saved = await app.post('/api/setup/save', { ...VALID, provider: 'GitHub', prefix: 'work/' });
  assert.equal(saved.status, 200);
  assert.deepEqual(seen.writes[0], { REPO_URL: VALID.repo, BRANCH_BASE: 'main', BRANCH_WORK_PREFIX: 'work', GIT_PROVIDER: 'github' });

  assert.equal((await app.get('/api/setup')).json.needed, false);
  assert.equal((await app.get('/api/agents')).status, 200);
  for (const path of ['/api/setup/checks']) assert.equal((await app.get(path)).status, 409);
  assert.equal((await app.post('/api/setup/save', VALID)).status, 409, 'cannot be run again');
  assert.equal((await app.post('/api/setup/test', VALID)).status, 409);
});

// ---------- the Claude Code location ----------

const CLAUDE_FILE = process.platform === 'win32' ? 'claude.exe' : 'claude';
const claudeDir = join(workDir, 'claude-bin');
mkdirSync(claudeDir);
// Any program will do for a test: it only has to be called claude and answer --version
copyFileSync(process.execPath, join(claudeDir, CLAUDE_FILE));

test('a chosen Claude Code is tested, saved as CLAUDE_BIN, and passed to the checks', async () => {
  const { tools, seen } = fakeTools();
  const app = await startSetupDashboard(tools);

  await app.get(`/api/setup/checks?claudeBin=${encodeURIComponent(claudeDir)}`);
  assert.equal(seen.checks[0].claudeBin, claudeDir);

  const tested = await app.post('/api/setup/test', { ...VALID, claudeBin: claudeDir });
  assert.equal(tested.json.ok, true);
  assert.equal(tested.json.message, 'Claude Code 2.1.258 · Found the main branch.');
  assert.deepEqual(seen.claude, [resolve(claudeDir, CLAUDE_FILE)]);
  assert.equal(seen.writes.length, 0);

  const saved = await app.post('/api/setup/save', { ...VALID, claudeBin: claudeDir });
  assert.equal(saved.status, 200);
  assert.equal(seen.writes[0].CLAUDE_BIN, resolve(claudeDir, CLAUDE_FILE));
});

test('without a chosen Claude Code nothing is run for it and CLAUDE_BIN is not saved', async () => {
  const { tools, seen } = fakeTools();
  const app = await startSetupDashboard(tools);

  await app.post('/api/setup/save', VALID);
  assert.deepEqual(seen.claude, []);
  assert.equal('CLAUDE_BIN' in seen.writes[0], false);
});

test('a Claude Code that does not start stops the test and the save, and nothing is written', async () => {
  const { tools, seen } = fakeTools({ claude: { ok: false, message: 'That file did not answer like Claude Code.' } });
  const app = await startSetupDashboard(tools);

  const tested = await app.post('/api/setup/test', { ...VALID, claudeBin: claudeDir });
  assert.equal(tested.json.ok, false);
  assert.match(tested.json.message, /did not answer like Claude Code/);
  assert.equal(seen.tests.length, 0, 'the repository is not tested before Claude Code works');

  const saved = await app.post('/api/setup/save', { ...VALID, claudeBin: claudeDir });
  assert.equal(saved.status, 422);
  assert.equal(seen.writes.length, 0);
});

test('a bad Claude Code location is refused before anything runs', async () => {
  const { tools, seen } = fakeTools();
  const app = await startSetupDashboard(tools);

  for (const claudeBin of ['relative/claude', join(workDir, 'nope'), process.execPath, `${claudeDir}"`]) {
    for (const path of ['/api/setup/test', '/api/setup/save']) {
      assert.equal((await app.post(path, { ...VALID, claudeBin })).status, 400, `${path} ${claudeBin}`);
    }
  }
  assert.deepEqual(seen.claude, []);
  assert.equal(seen.writes.length, 0);
});

// ---------- the whole flow, with real git and the real .env file ----------

test('full first run: local repository, real git, real .env, then a working dashboard', async () => {
  // A local repository stands in for the remote
  const remote = join(workDir, 'remote-repo');
  mkdirSync(remote);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd: remote, stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(join(remote, 'a.txt'), 'x');
  git('add', '.');
  git('commit', '-q', '-m', 'init');

  const app = await startSetupDashboard(undefined); // the real tools
  assert.equal(needsSetup(), true);

  // The real checks run real programs: only their shape is asserted, not the machine they ran on
  const checks = await app.get('/api/setup/checks');
  assert.equal(checks.status, 200);
  assert.deepEqual(checks.json.checks.map((c) => c.id), ['git', 'claude', 'gh']);
  assert.equal(checks.json.checks[0].status, 'ok');
  assert.equal(JSON.stringify(checks.json).includes('@'), false, 'no e-mail address in the answer');

  // A wrong address is caught by the real git, and nothing is written
  const wrong = await app.post('/api/setup/save', { ...VALID, repo: join(workDir, 'no-such-repo') });
  assert.equal(wrong.status, 422);
  assert.equal(needsSetup(), true);

  // A branch that does not exist is told apart from a missing repository
  const noBranch = await app.post('/api/setup/test', { ...VALID, repo: remote, base: 'develop' });
  assert.equal(noBranch.json.ok, false);
  assert.match(noBranch.json.message, /no branch called "develop"/);

  // The right one is saved
  // A Claude Code location that is not what it says is caught by really starting it
  const fake = join(workDir, 'fake-claude');
  mkdirSync(fake);
  writeFileSync(join(fake, CLAUDE_FILE), 'this is not an executable');
  const broken = await app.post('/api/setup/save', { ...VALID, repo: remote, claudeBin: fake });
  assert.equal(broken.status, 422);
  assert.match(broken.json.error, /could not be started|did not answer/);
  assert.equal(needsSetup(), true);

  const saved = await app.post('/api/setup/save', { ...VALID, repo: remote, claudeBin: claudeDir });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(needsSetup(), false);

  const env = readFileSync(join(workDir, '.env'), 'utf8');
  assert.match(env, new RegExp(`^REPO_URL=${remote.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`, 'm'));
  assert.ok(env.split('\n').includes(`CLAUDE_BIN=${resolve(claudeDir, CLAUDE_FILE)}`), 'the Claude Code file is remembered');
  assert.match(env, /^BRANCH_BASE=main$/m);
  assert.match(env, /^GIT_PROVIDER=github$/m);
  assert.match(env, /^# Access to Claude/m, 'the comments of the template are kept');
  assert.match(env, /^ANTHROPIC_API_KEY=$/m, 'no key is ever written');

  // The dashboard is now the normal one, without a restart
  const agents = await app.get('/api/agents');
  assert.equal(agents.status, 200);
  assert.deepEqual(agents.json.agents, []);
  assert.equal(agents.json.reviewName, 'PR');
  assert.equal((await app.post('/api/setup/save', { ...VALID, repo: remote })).status, 409);
  assert.equal(existsSync(join(workDir, '.env')), true);
});
