// First-run setup: checks the tools the orchestrator needs, validates what the person types,
// tests access to the repository and writes the .env file.
// No HTTP and no terminal code in here, so it can be tested on its own.
//
// Credentials are never asked for or stored here: the checks only look at whether the Claude,
// GitHub and GitLab logins are already done, and say how to do them when they are not.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OrchestratorError, resolveClaude } from '../core/orchestrator.js';

const ENV_FILE = '.env';
const TEMPLATE_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env.example');
const CHECK_TIMEOUT_MS = 10000;
const REPO_TEST_TIMEOUT_MS = 20000;

export const DEFAULTS = { base: 'main', prefix: 'feature', provider: 'github' };
export const PROVIDERS = {
  github: { label: 'GitHub', tool: 'gh', loginCommand: 'gh auth login', installUrl: 'https://cli.github.com' },
  gitlab: { label: 'GitLab', tool: 'glab', loginCommand: 'glab auth login', installUrl: 'https://gitlab.com/gitlab-org/cli' },
};

export const envFilePath = () => resolve(ENV_FILE);

// Setup is only for a first run: with a .env file in place, it is edited by hand
export const needsSetup = () => !existsSync(envFilePath());

// ---------- running programs ----------

// Runs a program without a shell, with a time limit. Never throws: the answer says what happened.
// "notFound" covers everything that means the program could not be started at all: no such file
// (ENOENT), a .cmd/.bat that needs a shell (EINVAL), no permission (EACCES) or a file that is
// not a program (UNKNOWN on Windows, ENOEXEC elsewhere).
const CANNOT_START = new Set(['ENOENT', 'EINVAL', 'EACCES', 'UNKNOWN', 'ENOEXEC', 'EFTYPE']);

export function runProgram(command, args, { timeout = CHECK_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolveRun) => {
    const answer = (error, stdout, stderr) =>
      resolveRun({
        ok: !error,
        code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        notFound: CANNOT_START.has(error?.code),
        timedOut: Boolean(error?.killed),
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });

    // On Windows, trying to start something that is not a program throws here instead of
    // reporting it through the callback
    try {
      execFile(command, args, { timeout, env, windowsHide: true, maxBuffer: 1024 * 1024 }, answer);
    } catch (error) {
      answer(error, '', '');
    }
  });
}

// ---------- validation ----------

const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/;
const UNSAFE_IN_ENV = /["'`#\\$]/; // would be read differently (or as a comment) in a .env file
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}(:\d{1,5})?$/;
const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/+-]+$/; // git@host:group/project.git
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

// The code and params let the page say the same thing in the language the person chose
function fail(code, message, params) {
  throw new OrchestratorError(message, { code, params });
}

const FIELD_LABELS = { repo: 'The repository', base: 'The base branch', prefix: 'The work branch prefix', host: 'The GitLab host' };

function requireText(value, field) {
  if (typeof value !== 'string' || !value.trim()) fail(`${field}Required`, `${FIELD_LABELS[field]} is required.`);
  return value.trim();
}

// Accepts the forms git itself uses for a remote. Anything else (for example "ext::" helpers,
// which run commands) is refused, and so is anything that would turn into an option.
export function validateRepo(value) {
  const repo = requireText(value, 'repo');
  if (repo.length > 500) fail('repoTooLong', 'The repository address is too long.');
  if (CONTROL_OR_SPACE.test(repo)) fail('repoSpaces', 'The repository address cannot contain spaces or line breaks.');
  if (repo.startsWith('-')) fail('repoOption', 'That is not a repository address.');

  if (/^(https?|ssh|file|git):\/\//i.test(repo)) {
    let url;
    try {
      url = new URL(repo);
    } catch {
      fail('repoInvalid', 'That is not a valid repository address.');
    }
    if (url.password) {
      fail('repoCredentials', 'Do not put a password or token in the address. Sign in with "gh auth login" or "glab auth login" instead.');
    }
    if (url.protocol !== 'file:' && !url.hostname) fail('repoNoHost', 'The address has no host name.');
    if (/["'`#]/.test(repo)) fail('repoChars', 'The repository address has characters that are not allowed.');
    return repo;
  }

  if (SCP_LIKE.test(repo)) return repo;

  // A local folder (an absolute path)
  if ((repo.startsWith('/') || WINDOWS_DRIVE.test(repo)) && !UNSAFE_IN_ENV.test(repo.replace(/\\/g, ''))) return repo;

  return fail('repoFormat', 'Use an address like https://github.com/you/project.git or git@github.com:you/project.git.');
}

export function validateBranch(value, field) {
  const name = requireText(value, field).replace(/\/+$/, '');
  if (!BRANCH_NAME.test(name) || name.includes('..') || name.includes('//') || /\.(lock)?$/.test(name)) {
    fail(`${field}Invalid`, `${FIELD_LABELS[field]} can only have letters, numbers, ".", "_", "-" and "/".`);
  }
  return name;
}

export function validateHost(value) {
  const host = requireText(value, 'host');
  if (!HOST_NAME.test(host)) fail('hostInvalid', 'The GitLab host should look like gitlab.yourcompany.com.');
  return host;
}

// The Claude Code executable: a folder that has it, or the file itself. Optional (empty means
// "use the one that comes with the project"). Only a file called claude / claude.exe is accepted,
// so this can never point at some other program.
const CLAUDE_FILE = process.platform === 'win32' ? 'claude.exe' : 'claude';

export function validateClaudeBin(value) {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  if (typeof value !== 'string') fail('claudeBinType', 'The Claude Code location is not valid.');
  let path = value.trim();
  if (path.length > 500) fail('claudeBinLong', 'The Claude Code location is too long.');
  if (/[\u0000-\u001f\u007f]/.test(path)) fail('claudeBinBreaks', 'The Claude Code location cannot contain line breaks.');
  if (/["'`#$]/.test(path)) fail('claudeBinChars', 'The Claude Code location has characters that are not allowed.');
  if (!isAbsolute(path)) fail('claudeBinRelative', 'Use the full path, for example C:\\Users\\you\\.local\\bin.');

  path = resolve(path);
  let stats;
  try {
    stats = statSync(path);
  } catch {
    fail('claudeBinMissing', 'That folder or file does not exist.');
  }
  if (stats.isDirectory()) {
    path = join(path, CLAUDE_FILE);
    if (!existsSync(path)) fail('claudeBinNoFile', `There is no ${CLAUDE_FILE} in that folder.`, { file: CLAUDE_FILE });
  }
  if (!statSync(path).isFile() || !/^claude(\.exe)?$/i.test(basename(path))) {
    fail('claudeBinName', `The file has to be called ${CLAUDE_FILE}.`, { file: CLAUDE_FILE });
  }
  return path;
}

// Runs "<claude> --version": proves the file starts, and says which version it is
export async function testClaude(path, run = runProgram) {
  const result = await run(path, ['--version']);
  if (result.ok) {
    const version = result.stdout.trim().slice(0, 60);
    return { ok: true, code: 'claudeOk', params: { release: version }, message: `Claude Code ${version}` };
  }
  if (result.notFound) return { ok: false, code: 'claudeNotStarted', message: 'That file could not be started.' };
  if (result.timedOut) return { ok: false, code: 'claudeTimeout', message: 'Claude Code did not answer in time.' };
  return { ok: false, code: 'claudeWrong', message: 'That file did not answer like Claude Code.' };
}

// Turns what the form sent into the values that go in the .env file
export function validateSettings(input = {}) {
  const provider = String(input.provider ?? DEFAULTS.provider).toLowerCase();
  if (!PROVIDERS[provider]) fail('providerInvalid', 'Choose GitHub or GitLab.');

  const settings = {
    REPO_URL: validateRepo(input.repo),
    BRANCH_BASE: validateBranch(input.base ?? DEFAULTS.base, 'base'),
    BRANCH_WORK_PREFIX: validateBranch(input.prefix ?? DEFAULTS.prefix, 'prefix'),
    GIT_PROVIDER: provider,
  };
  const claudeBin = validateClaudeBin(input.claudeBin);
  if (claudeBin) settings.CLAUDE_BIN = claudeBin;
  // Only a company-hosted GitLab needs a host
  if (provider === 'gitlab' && typeof input.gitlabHost === 'string' && input.gitlabHost.trim()) {
    settings.GITLAB_HOST = validateHost(input.gitlabHost);
  }
  return settings;
}

// ---------- access to the repository ----------

// What git printed when it could not reach the repository, as a reason the person can act on
const GIT_FAILURES = [
  { code: 'repoHost', pattern: /could not resolve host|name or service not known|unknown host/i, message: 'The server in the address could not be found. Check how it is spelled and your connection.' },
  { code: 'repoSshKey', pattern: /permission denied \(publickey|host key verification failed/i, message: 'The server refused your SSH key. Check that the key is added to your account.' },
  { code: 'repoLogin', pattern: /authentication failed|could not read username|terminal prompts disabled|invalid username or password/i, message: 'The repository asks for a login. Sign in with "gh auth login" or "glab auth login" and try again.' },
  { code: 'repoMissing', pattern: /repository not found|does not appear to be a git repository|not found|does not exist/i, message: 'No repository was found at that address, or you do not have access to it.' },
];

export function explainGitFailure(stderr) {
  return GIT_FAILURES.find(({ pattern }) => pattern.test(stderr));
}

// Asks the remote for the base branch without cloning. Never prompts for a password.
export async function testRepo({ repo, base }, run = runProgram) {
  const result = await run('git', ['-c', 'protocol.ext.allow=never', 'ls-remote', '--exit-code', '--heads', '--', repo, base], {
    timeout: REPO_TEST_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  });

  if (result.ok) return { ok: true, code: 'repoFound', params: { base }, message: `Found the ${base} branch.` };
  if (result.notFound) return { ok: false, code: 'repoGitMissing', message: 'Git is not installed, so the repository cannot be checked.' };
  if (result.timedOut) return { ok: false, code: 'repoTimeout', message: 'The repository did not answer in time. Check the address and your connection.' };
  // --exit-code answers 2 when it reached the repository but found no such branch
  if (result.code === 2) return { ok: false, code: 'repoNoBranch', params: { base }, message: `The repository was reached, but it has no branch called "${base}".` };

  const known = explainGitFailure(result.stderr);
  if (known) return { ok: false, code: known.code, message: known.message };
  const reason = result.stderr.split('\n').map((line) => line.trim()).find(Boolean) ?? 'unknown error';
  return { ok: false, code: 'repoUnreachable', params: { reason: reason.slice(0, 300) }, message: `Could not reach the repository: ${reason.slice(0, 300)}` };
}

// ---------- tool checks ----------

const quote = (path) => (/\s/.test(path) ? `"${path}"` : path);

// Which Claude Code is in use, in the words shown on the screen
const CLAUDE_SOURCE = {
  chosen: 'the one you chose',
  env: 'the one set in CLAUDE_BIN',
  bundled: 'the Claude Code that comes with the project',
  path: 'the "claude" found on your PATH',
};

// Reports on the Claude Code that will really be used: the location typed in the form, or else
// what resolveClaude() picks (CLAUDE_BIN, the bundled one, the PATH)
async function checkClaude(env, run, chosen) {
  const { path: bin, source } = chosen ? { path: chosen, source: 'chosen' } : resolveClaude(env);
  const base = { id: 'claude', label: 'Claude Code', required: true, source };
  const using = `Using ${CLAUDE_SOURCE[source]}`;

  // An API key counts as a way in; its value is never read out or shown
  if (env.ANTHROPIC_API_KEY) return { ...base, status: 'ok', code: 'apiKey', params: { source }, detail: `Using the ANTHROPIC_API_KEY set in your environment. ${using}.` };

  const [auth, versionRun] = await Promise.all([run(bin, ['auth', 'status']), run(bin, ['--version'])]);

  if (auth.notFound) {
    const detail = {
      chosen: 'That file could not be started.',
      env: 'The Claude Code set in CLAUDE_BIN could not be started. Fix the path in the .env file, or remove CLAUDE_BIN to use the one that comes with the project.',
      bundled: 'The Claude Code that comes with the project could not be started. Run "npm install" again.',
      path: 'Claude Code was not found. Run "npm install" in this folder.',
    }[source];
    return { ...base, status: 'fail', code: `notFound.${source}`, detail };
  }

  let loggedIn;
  let method;
  try {
    const status = JSON.parse(auth.stdout);
    loggedIn = status.loggedIn === true;
    method = typeof status.authMethod === 'string' && /^[\w. -]{1,30}$/.test(status.authMethod) ? status.authMethod : null;
  } catch {
    // not JSON: this version of Claude Code does not support the command
  }
  const version = versionRun.ok ? versionRun.stdout.trim().match(/^\d+(\.\d+)+/)?.[0] : null;
  const which = `${using}${version ? ` (${version})` : ''}.`;
  const login = `${quote(bin)} auth login`;
  const params = { source, version, method };

  if (loggedIn) return { ...base, status: 'ok', code: 'signedIn', params, detail: `Signed in${method ? ` (${method})` : ''}. ${which}` };
  if (loggedIn === false) return { ...base, status: 'fail', code: 'notSignedIn', params, detail: `Not signed in yet. ${which}`, fix: login };
  return { ...base, status: 'warn', code: 'unknown', params, detail: `Could not tell whether you are signed in. ${which}`, fix: login };
}

async function checkGit(run) {
  const base = { id: 'git', label: 'Git', required: true };
  const result = await run('git', ['--version']);
  if (result.ok) return { ...base, status: 'ok', detail: result.stdout.trim() };
  return { ...base, status: 'fail', code: 'gitMissing', detail: 'Git was not found. Install it from https://git-scm.com/downloads' };
}

async function checkProvider(provider, host, run) {
  const info = PROVIDERS[provider];
  const base = { id: info.tool, label: `${info.tool} (${info.label} CLI)`, required: false };
  const args = ['auth', 'status'];
  if (provider === 'gitlab' && host) args.push('--hostname', host);

  const result = await run(info.tool, args);
  if (result.ok) return { ...base, status: 'ok', code: 'providerOk', detail: 'Installed and signed in. Pull requests can be opened straight from here.' };
  if (result.notFound) {
    return {
      ...base,
      status: 'warn',
      code: 'providerMissing',
      params: { url: info.installUrl },
      detail: `Not installed. It is only needed to open pull requests from here. Install it from ${info.installUrl}, then sign in with:`,
      fix: info.loginCommand,
    };
  }
  return {
    ...base,
    status: 'warn',
    code: 'providerSignedOut',
    detail: 'Installed, but not signed in. It is only needed to open pull requests. Sign in with:',
    fix: info.loginCommand,
  };
}

// provider and host come from the form; both are validated before they reach a command
export async function runChecks({ provider = DEFAULTS.provider, gitlabHost, claudeBin, env = process.env, run = runProgram } = {}) {
  if (!PROVIDERS[provider]) fail('providerInvalid', 'Choose GitHub or GitLab.');
  const host = provider === 'gitlab' && gitlabHost ? validateHost(gitlabHost) : undefined;

  // A location typed in the form is checked first; a wrong one is reported, not thrown, because
  // the person may still be typing it
  let claude;
  try {
    claude = checkClaude(env, run, validateClaudeBin(claudeBin));
  } catch (error) {
    if (!(error instanceof OrchestratorError)) throw error;
    claude = Promise.resolve({ id: 'claude', label: 'Claude Code', required: true, status: 'fail', code: error.code, params: error.params, detail: error.message });
  }
  return Promise.all([checkGit(run), claude, checkProvider(provider, host, run)]);
}

// ---------- writing the .env file ----------

// Fills the .env.example template: lines of a given setting are replaced, comments are kept
export function buildEnvFile(template, settings) {
  const pending = new Map(Object.entries(settings));
  const lines = template.split(/\r?\n/).map((line) => {
    const key = line.match(/^([A-Z][A-Z0-9_]*)=/)?.[1];
    if (key && pending.has(key)) {
      const value = pending.get(key);
      pending.delete(key);
      return `${key}=${value}`;
    }
    return line;
  });
  // Settings the template does not list go at the end, without a stray blank line before them
  while (lines.length && lines.at(-1) === '') lines.pop();
  for (const [key, value] of pending) lines.push(`${key}=${value}`);
  return lines.join('\n').replace(/\n*$/, '\n');
}

// Never overwrites: if a .env appeared in the meantime, it is left alone
export function writeEnvFile(settings, path = envFilePath()) {
  const template = existsSync(TEMPLATE_FILE) ? readFileSync(TEMPLATE_FILE, 'utf8') : '';
  try {
    writeFileSync(path, buildEnvFile(template, settings), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') fail('envExists', 'A .env file already exists. Edit it by hand instead.');
    throw error;
  }
  return path;
}
