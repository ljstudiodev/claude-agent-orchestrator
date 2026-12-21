// First-run setup: checks the tools the orchestrator needs, validates what the person types,
// tests access to the repository and writes the .env file.
// No HTTP and no terminal code in here, so it can be tested on its own.
//
// Credentials are never asked for or stored here: the checks only look at whether the Claude,
// GitHub and GitLab logins are already done, and say how to do them when they are not.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OrchestratorError } from './orchestrator.js';

const ENV_FILE = '.env';
const TEMPLATE_FILE = join(dirname(fileURLToPath(import.meta.url)), '.env.example');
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
export function runProgram(command, args, { timeout = CHECK_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolveRun) => {
    execFile(command, args, { timeout, env, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolveRun({
        ok: !error,
        code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        // ENOENT: no such program. EINVAL: a .cmd/.bat file, which cannot run without a shell
        notFound: error?.code === 'ENOENT' || error?.code === 'EINVAL',
        timedOut: Boolean(error?.killed),
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

// ---------- validation ----------

const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/;
const UNSAFE_IN_ENV = /["'`#\\$]/; // would be read differently (or as a comment) in a .env file
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}(:\d{1,5})?$/;
const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/+-]+$/; // git@host:group/project.git
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

function fail(message) {
  throw new OrchestratorError(message);
}

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} is required.`);
  return value.trim();
}

// Accepts the forms git itself uses for a remote. Anything else (for example "ext::" helpers,
// which run commands) is refused, and so is anything that would turn into an option.
export function validateRepo(value) {
  const repo = requireText(value, 'The repository');
  if (repo.length > 500) fail('The repository address is too long.');
  if (CONTROL_OR_SPACE.test(repo)) fail('The repository address cannot contain spaces or line breaks.');
  if (repo.startsWith('-')) fail('That is not a repository address.');

  if (/^(https?|ssh|file|git):\/\//i.test(repo)) {
    let url;
    try {
      url = new URL(repo);
    } catch {
      fail('That is not a valid repository address.');
    }
    if (url.password) {
      fail('Do not put a password or token in the address. Sign in with "gh auth login" or "glab auth login" instead.');
    }
    if (url.protocol !== 'file:' && !url.hostname) fail('The address has no host name.');
    if (/["'`#]/.test(repo)) fail('The repository address has characters that are not allowed.');
    return repo;
  }

  if (SCP_LIKE.test(repo)) return repo;

  // A local folder (an absolute path)
  if ((repo.startsWith('/') || WINDOWS_DRIVE.test(repo)) && !UNSAFE_IN_ENV.test(repo.replace(/\\/g, ''))) return repo;

  return fail('Use an address like https://github.com/you/project.git or git@github.com:you/project.git.');
}

export function validateBranch(value, label) {
  const name = requireText(value, label).replace(/\/+$/, '');
  if (!BRANCH_NAME.test(name) || name.includes('..') || name.includes('//') || /\.(lock)?$/.test(name)) {
    fail(`${label} can only have letters, numbers, ".", "_", "-" and "/".`);
  }
  return name;
}

export function validateHost(value) {
  const host = requireText(value, 'The GitLab host');
  if (!HOST_NAME.test(host)) fail('The GitLab host should look like gitlab.yourcompany.com.');
  return host;
}

// Turns what the form sent into the values that go in the .env file
export function validateSettings(input = {}) {
  const provider = String(input.provider ?? DEFAULTS.provider).toLowerCase();
  if (!PROVIDERS[provider]) fail('Choose GitHub or GitLab.');

  const settings = {
    REPO_URL: validateRepo(input.repo),
    BRANCH_BASE: validateBranch(input.base ?? DEFAULTS.base, 'The base branch'),
    BRANCH_WORK_PREFIX: validateBranch(input.prefix ?? DEFAULTS.prefix, 'The work branch prefix'),
    GIT_PROVIDER: provider,
  };
  // Only a company-hosted GitLab needs a host
  if (provider === 'gitlab' && typeof input.gitlabHost === 'string' && input.gitlabHost.trim()) {
    settings.GITLAB_HOST = validateHost(input.gitlabHost);
  }
  return settings;
}

// ---------- access to the repository ----------

// Asks the remote for the base branch without cloning. Never prompts for a password.
export async function testRepo({ repo, base }, run = runProgram) {
  const result = await run('git', ['-c', 'protocol.ext.allow=never', 'ls-remote', '--exit-code', '--heads', '--', repo, base], {
    timeout: REPO_TEST_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  });

  if (result.ok) return { ok: true, message: `Found the ${base} branch.` };
  if (result.notFound) return { ok: false, message: 'Git is not installed, so the repository cannot be checked.' };
  if (result.timedOut) return { ok: false, message: 'The repository did not answer in time. Check the address and your connection.' };
  // --exit-code answers 2 when it reached the repository but found no such branch
  if (result.code === 2) return { ok: false, message: `The repository was reached, but it has no branch called "${base}".` };

  const reason = result.stderr.split('\n').map((line) => line.trim()).find(Boolean) ?? 'unknown error';
  return { ok: false, message: `Could not reach the repository: ${reason.slice(0, 300)}` };
}

// ---------- tool checks ----------

const quote = (path) => (/\s/.test(path) ? `"${path}"` : path);

// Where a Claude Code executable can be found: the one set in CLAUDE_BIN, the one on the PATH,
// and the one that comes with the Agent SDK
function claudeCandidates(env) {
  const list = [];
  if (env.CLAUDE_BIN) list.push(env.CLAUDE_BIN);
  list.push('claude');
  try {
    const require = createRequire(import.meta.url);
    const folder = dirname(require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`));
    list.push(join(folder, process.platform === 'win32' ? 'claude.exe' : 'claude'));
  } catch {
    // the SDK's own executable is not installed for this platform
  }
  return list;
}

async function checkClaude(env, run) {
  const base = { id: 'claude', label: 'Claude sign-in', required: true };

  // An API key counts as a way in; its value is never read out or shown
  if (env.ANTHROPIC_API_KEY) return { ...base, status: 'ok', detail: 'Using the ANTHROPIC_API_KEY set in your environment.' };

  for (const bin of claudeCandidates(env)) {
    const result = await run(bin, ['auth', 'status']);
    if (result.notFound) continue;

    let loggedIn;
    let method;
    try {
      const status = JSON.parse(result.stdout);
      loggedIn = status.loggedIn === true;
      method = typeof status.authMethod === 'string' && /^[\w. -]{1,30}$/.test(status.authMethod) ? status.authMethod : null;
    } catch {
      // not JSON: the version of Claude Code does not support this command
    }

    const login = `${quote(bin)} auth login`;
    if (loggedIn) return { ...base, status: 'ok', detail: `Signed in${method ? ` (${method})` : ''}.` };
    if (loggedIn === false) return { ...base, status: 'fail', detail: 'Not signed in yet.', fix: login };
    return { ...base, status: 'warn', detail: 'Could not tell whether you are signed in.', fix: login };
  }

  return {
    ...base,
    status: 'fail',
    detail: 'Claude Code was not found. Run "npm install" in this folder, or set CLAUDE_BIN in the .env file.',
  };
}

async function checkGit(run) {
  const base = { id: 'git', label: 'Git', required: true };
  const result = await run('git', ['--version']);
  if (result.ok) return { ...base, status: 'ok', detail: result.stdout.trim() };
  return { ...base, status: 'fail', detail: 'Git was not found.', fix: 'Install it from https://git-scm.com/downloads' };
}

async function checkProvider(provider, host, run) {
  const info = PROVIDERS[provider];
  const base = { id: info.tool, label: `${info.tool} (${info.label} CLI)`, required: false };
  const args = ['auth', 'status'];
  if (provider === 'gitlab' && host) args.push('--hostname', host);

  const result = await run(info.tool, args);
  if (result.ok) return { ...base, status: 'ok', detail: 'Installed and signed in.' };
  if (result.notFound) {
    return { ...base, status: 'warn', detail: 'Not installed. It is only needed to open pull requests from here.', fix: `Install it from ${info.installUrl}, then run: ${info.loginCommand}` };
  }
  return { ...base, status: 'warn', detail: 'Installed, but not signed in. It is only needed to open pull requests.', fix: info.loginCommand };
}

// provider and host come from the form; both are validated before they reach a command
export async function runChecks({ provider = DEFAULTS.provider, gitlabHost, env = process.env, run = runProgram } = {}) {
  if (!PROVIDERS[provider]) fail('Choose GitHub or GitLab.');
  const host = provider === 'gitlab' && gitlabHost ? validateHost(gitlabHost) : undefined;
  return Promise.all([checkGit(run), checkClaude(env, run), checkProvider(provider, host, run)]);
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
    if (error.code === 'EEXIST') fail('A .env file already exists. Edit it by hand instead.');
    throw error;
  }
  return path;
}
