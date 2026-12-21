import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { OrchestratorError, bundledClaudePath, ensureClaudeAvailable, loadConfig, resolveClaude } from '../src/core/orchestrator.js';
import {
  buildEnvFile,
  runChecks,
  runProgram,
  testClaude,
  testRepo,
  explainGitFailure,
  validateBranch,
  validateClaudeBin,
  validateHost,
  validateRepo,
  validateSettings,
  writeEnvFile,
} from '../src/server/setup.js';

const workDir = mkdtempSync(join(tmpdir(), 'setup-test-'));

// ---------- validation ----------

test('accepts the repository addresses git itself uses', () => {
  for (const repo of [
    'https://github.com/you/project.git',
    'http://gitlab.internal:8080/group/sub/project.git',
    'ssh://git@github.com/you/project.git',
    'git@github.com:you/project.git',
    'file:///home/you/repo',
    'C:\\Users\\you\\repo',
    'C:/Users/you/repo',
    '/home/you/repo',
  ]) {
    assert.equal(validateRepo(`  ${repo}  `), repo, repo);
  }
});

test('refuses addresses that git would read as an option or a command', () => {
  for (const repo of [
    '',
    '   ',
    undefined,
    42,
    '-u',
    '--upload-pack=touch /tmp/x',
    'ext::sh -c touch% /tmp/x',
    'fd::17/foo',
    'foo',
    'github.com/you/project',
    'ftp://example.com/repo.git',
    'javascript:alert(1)',
  ]) {
    assert.throws(() => validateRepo(repo), OrchestratorError, String(repo));
  }
});

test('refuses tokens in the address and anything that could break the .env file', () => {
  assert.throws(() => validateRepo('https://you:ghp_secret@github.com/you/project.git'), /password or token/);
  assert.throws(() => validateRepo('https://github.com/you/project.git\nGIT_PROVIDER=gitlab'), /spaces or line breaks/);
  assert.throws(() => validateRepo('https://github.com/you/my project.git'), /spaces/);
  assert.throws(() => validateRepo('https://github.com/you/project.git#main'), /not allowed/);
  assert.throws(() => validateRepo('https://github.com/you/"x".git'), /not allowed/);
  assert.throws(() => validateRepo('/home/$(id)/repo'), /address like/);
  assert.throws(() => validateRepo(`https://github.com/${'a'.repeat(600)}`), /too long/);
  // a user name without a password is fine (ssh://git@host)
  assert.equal(validateRepo('ssh://git@github.com/you/project.git'), 'ssh://git@github.com/you/project.git');
});

test('validates branch names and strips a trailing slash from the prefix', () => {
  assert.equal(validateBranch('main', 'base'), 'main');
  assert.equal(validateBranch('release/2.1', 'base'), 'release/2.1');
  assert.equal(validateBranch('feature/', 'prefix'), 'feature');
  for (const bad of ['', '-main', 'a..b', 'a//b', 'with space', 'a;b', 'a\nb', 'x.lock', 'x.', '$(id)', 'a'.repeat(101)]) {
    assert.throws(() => validateBranch(bad, 'base'), OrchestratorError, JSON.stringify(bad));
  }
});

test('validates the GitLab host', () => {
  assert.equal(validateHost('gitlab.yourcompany.com'), 'gitlab.yourcompany.com');
  assert.equal(validateHost('gitlab.local:8443'), 'gitlab.local:8443');
  for (const bad of ['', 'a b', 'host/path', 'https://host', '-host', 'host;rm', '.host']) {
    assert.throws(() => validateHost(bad), OrchestratorError, bad);
  }
});

test('turns the form into .env settings, with defaults', () => {
  assert.deepEqual(validateSettings({ repo: 'git@github.com:you/project.git' }), {
    REPO_URL: 'git@github.com:you/project.git',
    BRANCH_BASE: 'main',
    BRANCH_WORK_PREFIX: 'feature',
    GIT_PROVIDER: 'github',
  });

  const gitlab = validateSettings({ repo: 'https://gitlab.acme.com/g/p.git', provider: 'GitLab', base: 'develop', prefix: 'work/', gitlabHost: ' gitlab.acme.com ' });
  assert.deepEqual(gitlab, {
    REPO_URL: 'https://gitlab.acme.com/g/p.git',
    BRANCH_BASE: 'develop',
    BRANCH_WORK_PREFIX: 'work',
    GIT_PROVIDER: 'gitlab',
    GITLAB_HOST: 'gitlab.acme.com',
  });

  // a GitLab host means nothing for GitHub, so it is dropped rather than saved
  assert.equal('GITLAB_HOST' in validateSettings({ repo: 'git@github.com:a/b.git', gitlabHost: 'gitlab.acme.com' }), false);
  assert.throws(() => validateSettings({ repo: 'git@github.com:a/b.git', provider: 'bitbucket' }), /GitHub or GitLab/);
  assert.throws(() => validateSettings({ provider: 'github' }), /repository is required/);
});

// ---------- the .env file ----------

const TEMPLATE = ['# Repository the agents will clone', 'REPO_URL=', 'BRANCH_BASE=main', '', '# Access to Claude', 'ANTHROPIC_API_KEY=', 'GIT_PROVIDER=github', ''].join('\n');

test('fills in the template, keeping comments and untouched settings', () => {
  const file = buildEnvFile(TEMPLATE, { REPO_URL: 'git@github.com:a/b.git', BRANCH_BASE: 'develop', GITLAB_HOST: 'gl.acme.com' });
  assert.equal(
    file,
    ['# Repository the agents will clone', 'REPO_URL=git@github.com:a/b.git', 'BRANCH_BASE=develop', '', '# Access to Claude', 'ANTHROPIC_API_KEY=', 'GIT_PROVIDER=github', 'GITLAB_HOST=gl.acme.com', ''].join('\n'),
  );
  assert.equal(buildEnvFile('A=1\r\nB=2\r\n', { B: '3' }), 'A=1\nB=3\n', 'Windows line endings in the template');
});

test('the generated file is read back by Node with the same values', () => {
  const path = join(workDir, 'roundtrip.env');
  const settings = validateSettings({ repo: 'C:\\Users\\you\\repo', base: 'main', prefix: 'feature' });
  writeEnvFile(settings, path);

  const read = {};
  const before = { ...process.env };
  process.loadEnvFile(path);
  for (const key of Object.keys(settings)) {
    read[key] = process.env[key];
    if (before[key] === undefined) delete process.env[key];
  }
  assert.deepEqual(read, settings);
});

test('writes the .env once and never overwrites an existing one', () => {
  const path = join(workDir, 'once.env');
  writeEnvFile({ REPO_URL: 'git@github.com:a/b.git' }, path);
  assert.match(readFileSync(path, 'utf8'), /^REPO_URL=git@github\.com:a\/b\.git$/m);

  writeFileSync(path, 'REPO_URL=mine\n');
  assert.throws(() => writeEnvFile({ REPO_URL: 'git@github.com:x/y.git' }, path), /already exists/);
  assert.equal(readFileSync(path, 'utf8'), 'REPO_URL=mine\n', 'the existing file is untouched');
});

// ---------- repository access (real git, local repository) ----------

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe' });
}

test('tells a reachable repository from a missing branch and a missing repository', async () => {
  const repo = join(workDir, 'remote');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'a.txt'), 'x');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');

  assert.deepEqual(await testRepo({ repo, base: 'main' }), { ok: true, code: 'repoFound', params: { base: 'main' }, message: 'Found the main branch.' });

  const noBranch = await testRepo({ repo, base: 'develop' });
  assert.equal(noBranch.ok, false);
  assert.match(noBranch.message, /no branch called "develop"/);

  const missing = await testRepo({ repo: join(workDir, 'does-not-exist'), base: 'main' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'repoMissing');
  assert.match(missing.message, /No repository was found/);
});

test('repository test handles git missing and slow remotes', async () => {
  const notFound = await testRepo({ repo: 'x', base: 'main' }, async () => ({ ok: false, notFound: true, stderr: '' }));
  assert.match(notFound.message, /Git is not installed/);
  const slow = await testRepo({ repo: 'x', base: 'main' }, async () => ({ ok: false, timedOut: true, stderr: '' }));
  assert.match(slow.message, /did not answer in time/);
});

test('repository test never lets git ask for a password and refuses ext transports', async () => {
  let seen;
  await testRepo({ repo: 'git@github.com:a/b.git', base: 'main' }, async (command, args, options) => {
    seen = { command, args, options };
    return { ok: true };
  });
  assert.equal(seen.command, 'git');
  assert.equal(seen.options.env.GIT_TERMINAL_PROMPT, '0');
  assert.ok(seen.args.includes('protocol.ext.allow=never'));
  // "--" keeps the address from being read as an option
  assert.deepEqual(seen.args.slice(-3), ['--', 'git@github.com:a/b.git', 'main']);
});

// ---------- tool checks (fake programs) ----------

const EMAIL = 'someone@example.com';
const loggedIn = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: EMAIL, orgName: 'Acme' });

// A fake machine: "programs" maps a command to what it answers; unlisted commands do not exist
function machine(programs) {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    const answer = programs[command];
    if (!answer) return { ok: false, code: null, notFound: true, stdout: '', stderr: '' };
    return typeof answer === 'function' ? answer(args) : answer;
  };
  return { run, calls };
}
const ok = (stdout = '') => ({ ok: true, code: 0, notFound: false, stdout, stderr: '' });
const failed = (code = 1) => ({ ok: false, code, notFound: false, stdout: '', stderr: '' });
// What runChecks looks at when nobody chose anything: the bundled Claude Code (or the PATH one)
const DEFAULT_CLAUDE = resolveClaude({}).path;
const byId = (checks) => Object.fromEntries(checks.map((check) => [check.id, check]));

test('reports everything as fine when git, Claude and gh are ready', async () => {
  const { run } = machine({ git: ok('git version 2.52.0'), [DEFAULT_CLAUDE]: ok(loggedIn), gh: ok() });
  const checks = byId(await runChecks({ provider: 'github', env: {}, run }));

  assert.equal(checks.git.status, 'ok');
  assert.equal(checks.claude.status, 'ok');
  assert.match(checks.claude.detail, /^Signed in \(claude\.ai\)\. Using /);
  assert.equal(checks.gh.status, 'ok');
  assert.equal(JSON.stringify(checks).includes(EMAIL), false, 'the e-mail is never passed on');
  assert.equal(JSON.stringify(checks).includes('Acme'), false);
});

test('says how to sign in to Claude when not signed in, with the path that exists', async () => {
  const bin = 'C:\\Users\\you\\Program Files\\claude.exe';
  const { run } = machine({ git: ok('git version 2'), [bin]: ok(JSON.stringify({ loggedIn: false })), gh: ok() });
  const checks = byId(await runChecks({ env: { CLAUDE_BIN: bin }, run }));

  assert.equal(checks.claude.status, 'fail');
  assert.equal(checks.claude.fix, `"${bin}" auth login`, 'quoted, because the path has a space');
});

test('checks the Claude Code that will really be used: the bundled one unless CLAUDE_BIN says otherwise', async () => {
  const chosen = 'C:\\tools\\claude.exe';
  const everything = { git: ok('git version 2'), gh: ok(), claude: ok(loggedIn), [chosen]: ok(loggedIn), [DEFAULT_CLAUDE]: ok(loggedIn) };

  const without = machine(everything);
  const bundled = byId(await runChecks({ env: {}, run: without.run })).claude;
  assert.equal(bundled.source, resolveClaude({}).source);
  assert.deepEqual(without.calls.filter((c) => c[0] !== 'gh' && c[1] === 'auth').map((c) => c[0]), [DEFAULT_CLAUDE], 'nothing else is tried');
  assert.match(bundled.detail, bundledClaudePath() ? /Using the Claude Code that comes with the project/ : /Using the "claude" found on your PATH/);

  const withEnv = machine(everything);
  const set = byId(await runChecks({ env: { CLAUDE_BIN: chosen }, run: withEnv.run })).claude;
  assert.equal(set.source, 'env');
  assert.match(set.detail, /the one set in CLAUDE_BIN/);
  assert.deepEqual(withEnv.calls.filter((c) => c[0] !== 'gh' && c[1] === 'auth').map((c) => c[0]), [chosen]);
});

test('a CLAUDE_BIN that does not exist is reported, never silently replaced by another Claude', async () => {
  const { run, calls } = machine({ git: ok('git version 2'), claude: ok(loggedIn), [DEFAULT_CLAUDE]: ok(loggedIn), gh: ok() });
  const checks = byId(await runChecks({ env: { CLAUDE_BIN: 'C:\\missing\\claude.exe' }, run }));

  assert.equal(checks.claude.status, 'fail');
  assert.match(checks.claude.detail, /CLAUDE_BIN.*remove CLAUDE_BIN/);
  assert.equal(calls.some((c) => c[0] === DEFAULT_CLAUDE || c[0] === 'claude'), false);
});

test('shows which version of Claude Code is in use', async () => {
  const answer = (args) => (args[0] === '--version' ? ok('2.1.353 (Claude Code)\n') : ok(loggedIn));
  const { run } = machine({ git: ok('git version 2'), [DEFAULT_CLAUDE]: answer, gh: ok() });
  const checks = byId(await runChecks({ env: {}, run }));
  assert.match(checks.claude.detail, /\(2\.1\.353\)\.$/);
});

test('an API key in the environment counts as signed in without running anything', async () => {
  const { run, calls } = machine({ git: ok('git version 2'), gh: ok() });
  const checks = byId(await runChecks({ env: { ANTHROPIC_API_KEY: 'sk-ant-secret-value' }, run }));

  assert.equal(checks.claude.status, 'ok');
  assert.equal(JSON.stringify(checks).includes('sk-ant-secret-value'), false, 'the key is never echoed');
  assert.equal(calls.some((c) => c[1] === 'auth' && c[2] === 'status' && c[0] !== 'gh'), false);
});

test('does not claim a login it could not read', async () => {
  const { run } = machine({ git: ok('git version 2'), [DEFAULT_CLAUDE]: ok('not json at all'), gh: ok() });
  const checks = byId(await runChecks({ env: {}, run }));
  assert.equal(checks.claude.status, 'warn');
});

test('reports git and Claude as missing, and the CLI as optional', async () => {
  const { run } = machine({});
  const checks = byId(await runChecks({ provider: 'github', env: {}, run }));

  assert.equal(checks.git.status, 'fail');
  assert.equal(checks.git.required, true);
  assert.equal(checks.claude.status, 'fail');
  assert.equal(checks.gh.status, 'warn');
  assert.equal(checks.gh.required, false);
  assert.match(checks.gh.detail, /cli\.github\.com/);
  assert.equal(checks.gh.fix, 'gh auth login');
});

test('tells apart a CLI that is installed but not signed in', async () => {
  const { run } = machine({ git: ok('git version 2'), claude: ok(loggedIn), gh: failed(1) });
  const checks = byId(await runChecks({ env: {}, run }));
  assert.equal(checks.gh.status, 'warn');
  assert.equal(checks.gh.fix, 'gh auth login');
});

test('checks glab for GitLab, with the company host when there is one', async () => {
  const { run, calls } = machine({ git: ok('git version 2'), claude: ok(loggedIn), glab: ok() });
  const checks = byId(await runChecks({ provider: 'gitlab', gitlabHost: 'gitlab.acme.com', env: {}, run }));

  assert.equal(checks.glab.status, 'ok');
  assert.equal(checks.gh, undefined);
  assert.deepEqual(calls.find((c) => c[0] === 'glab'), ['glab', 'auth', 'status', '--hostname', 'gitlab.acme.com']);
});

test('refuses a bad provider or host before running anything', async () => {
  const { run, calls } = machine({});
  await assert.rejects(runChecks({ provider: 'bitbucket', run }), /GitHub or GitLab/);
  await assert.rejects(runChecks({ provider: 'gitlab', gitlabHost: 'a b; rm -rf', run }), /GitLab host/);
  assert.equal(calls.length, 0);
});

test('the setup files exist next to each other', () => {
  assert.ok(existsSync(new URL('../.env.example', import.meta.url)));
});

// ---------- the Claude Code location ----------

const CLAUDE_FILE = process.platform === 'win32' ? 'claude.exe' : 'claude';

// A folder with a file that is called claude, and a few that are not
function claudeFolder(name = 'claude-home') {
  const folder = join(workDir, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, CLAUDE_FILE), 'not really claude');
  writeFileSync(join(folder, 'notclaude.exe'), 'x');
  writeFileSync(join(folder, 'claude.txt'), 'x');
  return folder;
}

test('the Claude Code location is optional', () => {
  for (const empty of [undefined, null, '', '   ']) assert.equal(validateClaudeBin(empty), undefined);
  assert.equal('CLAUDE_BIN' in validateSettings({ repo: 'git@github.com:a/b.git', claudeBin: '' }), false);
});

test('accepts the folder that has claude, or the file itself, and returns the file', () => {
  const folder = claudeFolder();
  const file = join(folder, CLAUDE_FILE);

  assert.equal(validateClaudeBin(folder), resolve(file));
  assert.equal(validateClaudeBin(`  ${folder}  `), resolve(file));
  assert.equal(validateClaudeBin(file), resolve(file));
  assert.equal(validateSettings({ repo: 'git@github.com:a/b.git', claudeBin: folder }).CLAUDE_BIN, resolve(file));
});

test('refuses a location that is not an existing claude executable', () => {
  const folder = claudeFolder();
  const empty = join(workDir, 'empty-folder');
  mkdirSync(empty);

  const refused = [
    ['relative path', 'bin/claude', /full path/],
    ['relative dot path', '.\\claude.exe', /full path/],
    ['does not exist', join(workDir, 'nope', CLAUDE_FILE), /does not exist/],
    ['folder without claude', empty, /no ${CLAUDE_FILE}|There is no/],
    ['some other program', join(folder, 'notclaude.exe'), /has to be called/],
    ['almost the name', join(folder, 'claude.txt'), /has to be called/],
    ['quote', `${folder}"`, /not allowed/],
    ['dollar sign', `${folder}$HOME`, /not allowed/],
    ['comment mark', `${folder}#`, /not allowed/],
    ['line break', `${folder}\nGIT_PROVIDER=gitlab`, /line breaks/],
    ['not text', 42, /not valid/],
    ['too long', 'C:\\' + 'a'.repeat(600), /too long/],
  ];
  for (const [label, value, message] of refused) {
    assert.throws(() => validateClaudeBin(value), (error) => error instanceof OrchestratorError && message.test(error.message), label);
  }
});

test('starts the chosen executable to prove it works', async () => {
  const good = await testClaude('x', async (command, args) => ({ ok: command === 'x' && args[0] === '--version', stdout: '2.1.258 (Claude Code)\n' }));
  assert.deepEqual(good, { ok: true, code: 'claudeOk', params: { release: '2.1.258 (Claude Code)' }, message: 'Claude Code 2.1.258 (Claude Code)' });

  assert.match((await testClaude('x', async () => ({ ok: false, notFound: true }))).message, /could not be started/);
  assert.match((await testClaude('x', async () => ({ ok: false, timedOut: true }))).message, /in time/);
  const wrong = await testClaude('x', async () => ({ ok: false, code: 1 }));
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /did not answer like Claude Code/);
});

test('a location typed in the form is the one checked', async () => {
  const folder = claudeFolder();
  const file = resolve(join(folder, CLAUDE_FILE));
  const { run, calls } = machine({ git: ok('git version 2'), [file]: ok(loggedIn), claude: ok(loggedIn), [DEFAULT_CLAUDE]: ok(loggedIn), gh: ok() });

  const checks = byId(await runChecks({ claudeBin: folder, env: { CLAUDE_BIN: 'C:\\other\\claude.exe' }, run }));
  assert.equal(checks.claude.status, 'ok');
  assert.equal(checks.claude.source, 'chosen');
  assert.deepEqual(calls.filter((c) => c[0] !== 'gh' && c[1] === 'auth').map((c) => c[0]), [file], 'it wins over CLAUDE_BIN and the bundled one');
});

test('a wrong location is reported as a failed check instead of an error, and nothing is run for it', async () => {
  const { run, calls } = machine({ git: ok('git version 2'), claude: ok(loggedIn), gh: ok() });
  const checks = byId(await runChecks({ claudeBin: 'not/absolute', env: {}, run }));

  assert.equal(checks.claude.status, 'fail');
  assert.match(checks.claude.detail, /full path/);
  assert.equal(calls.some((c) => c[0] === 'claude' || c[0] === 'not/absolute'), false);
});

test('a path with spaces survives the .env file', () => {
  const path = join(workDir, 'spaced.env');
  const value = 'C:\\Program Files\\Claude Code\\claude.exe';
  writeEnvFile({ CLAUDE_BIN: value }, path);

  const before = process.env.CLAUDE_BIN;
  delete process.env.CLAUDE_BIN;
  process.loadEnvFile(path);
  const read = process.env.CLAUDE_BIN;
  if (before === undefined) delete process.env.CLAUDE_BIN;
  else process.env.CLAUDE_BIN = before;
  assert.equal(read, value);
});

test('running something that is not a program is an answer, never an exception', async () => {
  const notAProgram = join(workDir, process.platform === 'win32' ? 'text.exe' : 'text');
  writeFileSync(notAProgram, 'just text');

  for (const command of [notAProgram, join(workDir, 'missing-program'), 'definitely-not-installed-anywhere']) {
    const result = await runProgram(command, ['--version']);
    assert.equal(result.ok, false, command);
    assert.equal(result.notFound, true, command);
  }
  const fine = await runProgram(process.execPath, ['--version']);
  assert.equal(fine.ok, true);
  assert.match(fine.stdout, /^v\d+/);
});

// ---------- which Claude Code runs (orchestrator.js) ----------

test('CLAUDE_BIN wins, then the bundled Claude Code, then the PATH', () => {
  assert.deepEqual(resolveClaude({ CLAUDE_BIN: 'C:\\x\\claude.exe' }), { path: 'C:\\x\\claude.exe', source: 'env' });

  const bundled = bundledClaudePath();
  if (bundled) {
    assert.deepEqual(resolveClaude({}), { path: bundled, source: 'bundled' });
    assert.deepEqual(resolveClaude({ CLAUDE_BIN: '' }), { path: bundled, source: 'bundled' }, 'an empty CLAUDE_BIN means "not set"');
    assert.ok(existsSync(bundled), 'the bundled file exists');
  } else {
    assert.deepEqual(resolveClaude({}), { path: 'claude', source: 'path' });
  }
});

test('the configuration carries the chosen Claude Code for the chat and for "open"', () => {
  const config = loadConfig({ REPO_URL: 'x' });
  assert.equal(config.claudeBin, resolveClaude({}).path);
  assert.equal(config.claudeSource, resolveClaude({}).source);
  assert.equal('claudeBinExplicit' in config, false);

  const custom = loadConfig({ REPO_URL: 'x', CLAUDE_BIN: 'C:\\x\\claude.exe' });
  assert.deepEqual([custom.claudeBin, custom.claudeSource], ['C:\\x\\claude.exe', 'env']);
});

test('"open" explains a missing Claude Code according to where the choice came from', () => {
  assert.throws(
    () => ensureClaudeAvailable({ claudeBin: join(workDir, 'no-such-claude'), claudeSource: 'env' }),
    (error) => error instanceof OrchestratorError && /set in CLAUDE_BIN/.test(error.message) && /remove CLAUDE_BIN/.test(error.message),
  );
  assert.throws(
    () => ensureClaudeAvailable({ claudeBin: join(workDir, 'no-such-claude'), claudeSource: 'path' }),
    (error) => error instanceof OrchestratorError && /npm install/.test(error.message) && /PATH/.test(error.message),
  );
  // a program that does start is fine, whatever its origin
  assert.doesNotThrow(() => ensureClaudeAvailable({ claudeBin: process.execPath, claudeSource: 'env' }));
});

test('every refusal carries a code, so the page can say it in the chosen language', () => {
  const codeOf = (action) => {
    try {
      action();
    } catch (error) {
      return error.code;
    }
    return undefined;
  };
  assert.equal(codeOf(() => validateRepo('')), 'repoRequired');
  assert.equal(codeOf(() => validateRepo('https://you:secret@github.com/you/p.git')), 'repoCredentials');
  assert.equal(codeOf(() => validateBranch('', 'base')), 'baseRequired');
  assert.equal(codeOf(() => validateBranch('a..b', 'prefix')), 'prefixInvalid');
  assert.equal(codeOf(() => validateHost('a b')), 'hostInvalid');
  assert.equal(codeOf(() => validateSettings({ repo: 'git@github.com:a/b.git', provider: 'bitbucket' })), 'providerInvalid');
});

test('explains why git could not reach the repository', () => {
  const codeFor = (stderr) => explainGitFailure(stderr)?.code;
  assert.equal(codeFor("fatal: unable to access 'https://x.invalid/a.git/': Could not resolve host: x.invalid"), 'repoHost');
  assert.equal(codeFor('git@github.com: Permission denied (publickey).'), 'repoSshKey');
  assert.equal(codeFor("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), 'repoLogin');
  assert.equal(codeFor("fatal: 'C:/x/y.git' does not appear to be a git repository"), 'repoMissing');
  assert.equal(codeFor('remote: Repository not found.'), 'repoMissing');
  assert.equal(codeFor('something nobody has seen'), undefined);
});
