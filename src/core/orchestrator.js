// Orchestrator logic with nothing terminal-specific: it does not print, read input or
// call process.exit. Whoever uses it (the CLI in index.js, the dashboard server)
// decides how to show messages and what to do on an error.
//
// Expected errors (invalid name, branch taken, PR not merged...) are thrown as
// OrchestratorError, already carrying a message ready to show to the user.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { fetchIssue } from './jira.js';
import * as github from './github-management.js';
import * as gitlab from './gitlab-management.js';

export const AGENTS_FOLDER = 'agents';
export const LOGS_FOLDER = 'logs';

// usage: true asks the caller to also show the CLI usage text.
// code: a short name for the few cases a caller wants to tell apart without reading the message
// ("not_merged": the PR/MR is still open, so nothing was deleted).
export class OrchestratorError extends Error {
  constructor(message, { usage = false, code = null, params = null } = {}) {
    super(message);
    this.name = 'OrchestratorError';
    this.usage = usage;
    this.code = code;
    this.params = params;
  }
}

// ---------- which Claude Code to run ----------

const CLAUDE_FILE = process.platform === 'win32' ? 'claude.exe' : 'claude';

// The Claude Code that comes with the Agent SDK (installed by "npm install", one package per
// platform). Null when it is not there, for example after "npm install --omit=optional".
export function bundledClaudePath() {
  try {
    const require = createRequire(import.meta.url);
    const folder = dirname(require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`));
    const file = join(folder, CLAUDE_FILE);
    return existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

// One rule for everything that starts Claude Code (the chat and "open"), in this order:
//   1. CLAUDE_BIN, when it is set: a person chose a specific one
//   2. the one bundled with the project: nothing to install or configure
//   3. "claude" from the PATH, as a last resort when the bundled one is missing
export function resolveClaude(env = process.env) {
  if (env.CLAUDE_BIN) return { path: env.CLAUDE_BIN, source: 'env' };
  const bundled = bundledClaudePath();
  if (bundled) return { path: bundled, source: 'bundled' };
  return { path: 'claude', source: 'path' };
}

// ---------- configuration ----------

// Reads the environment (process.env) and returns the configuration. The .env file must already be loaded.
export function loadConfig(env = process.env) {
  // Where the repository lives decides how to open a PR/MR and read its state
  const providers = { github, gitlab };
  const providerName = (env.GIT_PROVIDER || 'github').toLowerCase();
  const provider = providers[providerName];
  if (!provider) {
    throw new OrchestratorError(`Invalid GIT_PROVIDER: "${providerName}". Use github or gitlab.`);
  }

  if (!env.REPO_URL) throw new OrchestratorError('Set REPO_URL in the .env file');

  const claude = resolveClaude(env);

  return {
    repo: env.REPO_URL,
    base: env.BRANCH_BASE || 'main',
    provider,
    providerName,
    // The Claude Code to run, and where that choice came from: "env" (CLAUDE_BIN), "bundled" or "path"
    claudeBin: claude.path,
    claudeSource: claude.source,
    // Folder of the work branches: <prefix>/<task>. Defaults to "feature"
    workPrefix: (env.BRANCH_WORK_PREFIX || 'feature').replace(/\/+$/, ''),
  };
}

// ---------- utilities ----------

// stdio: 'inherit' shows git output in the terminal; 'pipe' captures it silently
function git(gitArgs, folder, stdio = 'inherit') {
  execFileSync('git', gitArgs, { cwd: folder, stdio });
}

// Like git(), but returns the output text instead of showing it in the terminal
function gitOutput(gitArgs, folder) {
  return execFileSync('git', gitArgs, { cwd: folder, encoding: 'utf8' }).trim();
}

export function branchName(config, name) {
  return `${config.workPrefix}/${name}`;
}

export function agentFolder(name) {
  return join(AGENTS_FOLDER, name);
}

// "master" is the name of the master agent's tab, so no agent can have it
const RESERVED_NAMES = new Set(['master']);

export function isValidName(name) {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(name) && !RESERVED_NAMES.has(name.toLowerCase());
}

const INVALID_NAME = (name) => `${name}: invalid name, use letters, numbers, - and _`;

// Validates the name coming from a command that requires a task
function requireName(name) {
  if (!name) throw new OrchestratorError('Provide the task name.', { usage: true });
  if (!isValidName(name)) throw new OrchestratorError(INVALID_NAME(name), { usage: true, code: 'invalid_name', params: { name } });
}

function requireFolder(name, folder) {
  if (!existsSync(folder)) {
    throw new OrchestratorError(`The folder ${folder} does not exist. Run this first: node index.js create ${name}`, {
      code: 'folderMissing',
      params: { name },
    });
  }
}

// Throws unless the name is valid and its folder exists (created with "node index.js create")
export function requireAgentFolder(name) {
  requireName(name);
  requireFolder(name, agentFolder(name));
}

// ---------- create: prepare the folders ----------

// Asks the remote (without cloning) whether a branch with exactly this name exists
function remoteBranchExists(config, branch) {
  const output = execFileSync('git', ['ls-remote', '--heads', config.repo, `refs/heads/${branch}`], {
    encoding: 'utf8',
  });
  return output.split('\n').some((line) => line.trim().endsWith(`\trefs/heads/${branch}`));
}

// Returns why the branch name cannot be used ({ text, code, params }), or null if it is free
function checkBranchIsFree(config, branch) {
  if (remoteBranchExists(config, branch)) {
    return { text: `the branch ${branch} already exists on the remote. Choose another task name`, code: 'branchTaken', params: { branch } };
  }
  // Git does not accept "x" and "x/y" at the same time
  if (remoteBranchExists(config, config.workPrefix)) {
    return {
      text: `the remote has a branch named "${config.workPrefix}", which conflicts with ${branch}. Change BRANCH_WORK_PREFIX`,
      code: 'prefixConflict',
      params: { prefix: config.workPrefix, branch },
    };
  }
  return null;
}

// Does not throw: returns { status: 'created' | 'skipped' | 'failed', message, code?, params? },
// because the CLI moves on to the next task even when one fails.
export function createAgent(config, name, { stdio = 'inherit' } = {}) {
  if (!isValidName(name)) return { status: 'failed', message: INVALID_NAME(name), code: 'invalid_name', params: { name } };

  const folder = agentFolder(name);
  const branch = branchName(config, name);

  if (existsSync(folder)) return { status: 'skipped', message: `${name}: the folder already exists, skipping`, code: 'exists', params: { name } };

  try {
    // Validate before cloning: this way no half-made folder is left if the name is taken
    const problem = checkBranchIsFree(config, branch);
    if (problem) return { status: 'failed', message: `${name}: ${problem.text}`, code: problem.code, params: problem.params };

    git(['clone', '--branch', config.base, config.repo, folder], undefined, stdio);
    git(['checkout', '-b', branch], folder, stdio);
    return { status: 'created', message: `${name}: ready in ${folder}, branch ${branch}`, folder, branch };
  } catch {
    // Do not leave a broken clone behind, or the next "create" would skip the folder
    rmSync(folder, { recursive: true, force: true });
    return { status: 'failed', message: `${name}: git failed, see the message above`, code: 'gitFailed', params: { name } };
  }
}

// ---------- open: chat with the agent ----------

// Path with forward slashes, which works on Windows and Linux
function toPosix(path) {
  return resolve(path).replaceAll('\\', '/');
}

// Creates (or continues) the agent's log file and returns its path
export function startLog(name, task) {
  mkdirSync(LOGS_FOLDER, { recursive: true });
  const logFile = join(LOGS_FOLDER, `${name}.log`);
  // en-GB keeps a 24-hour clock: the dashboard parser expects HH:MM:SS
  const time = new Date().toLocaleString('en-GB');
  appendFileSync(logFile, `\n===== ${time} | ${name}: ${task} =====\n`);
  return logFile;
}

// Extra Claude Code configuration: runs log-hook.js on every event
export function logSettings(logFile) {
  const hookScript = toPosix(fileURLToPath(new URL('../hooks/log-hook.js', import.meta.url)));
  const hook = { type: 'command', command: `node "${hookScript}" "${toPosix(logFile)}"` };
  return JSON.stringify({
    hooks: {
      UserPromptSubmit: [{ hooks: [hook] }],
      PostToolUse: [{ matcher: '*', hooks: [hook] }],
      Stop: [{ hooks: [hook] }],
    },
  });
}

export function buildPrompt(config, name, task) {
  return `You are on the branch ${branchName(config, name)}, in a clone that is yours alone.

Your task: ${task}

Rules:
- Do only this task.
- Do not switch branches and do not push.
- Before committing, show me a summary of what changed and wait for my approval.`;
}

// Task text coming from Jira, in the same format the prompt expects
async function taskFromJira(url) {
  try {
    const issue = await fetchIssue(url);
    return {
      label: `${issue.key} - ${issue.title}`,
      task: `${issue.key} - ${issue.title}\n\nType: ${issue.type}\n\n${issue.description}`,
    };
  } catch (error) {
    throw new OrchestratorError(`Jira: ${error.message}`);
  }
}

// Validates the "open" request and resolves the task (direct text or fetched from Jira).
// rest are the arguments after the name: the text description or --jira=<url>.
export async function resolveTask(name, rest) {
  const jiraArg = rest.find((arg) => arg.startsWith('--jira='));
  const text = rest.find((arg) => !arg.startsWith('--'));

  requireName(name);
  if (jiraArg && text) throw new OrchestratorError('Use the text description or --jira, not both.', { usage: true });
  if (!jiraArg && !text) throw new OrchestratorError('Provide a text description or --jira=<url>.', { usage: true });

  const folder = agentFolder(name);
  requireFolder(name, folder);

  // Fetch from Jira before opening the log, so an error does not leave a dangling header
  const { task, label } = jiraArg
    ? await taskFromJira(jiraArg.slice('--jira='.length))
    : { task: text, label: text };

  return { name, folder, task, label };
}

// Checks that the Claude command can be started, before anything else is created for the task.
// Throws an OrchestratorError that explains how to fix it.
export function ensureClaudeAvailable(config) {
  const { error } = spawnSync(config.claudeBin, ['--version'], { stdio: 'ignore', timeout: 15000 });
  if (!error) return;

  if (error.code === 'ENOENT') {
    if (config.claudeSource === 'env') {
      throw new OrchestratorError(
        `Could not find the Claude Code set in CLAUDE_BIN ("${config.claudeBin}").\n` +
          'Fix the path in the .env file, or remove CLAUDE_BIN to use the one that comes with the project.',
      );
    }
    throw new OrchestratorError(
      'Could not find Claude Code.\n' +
        'The copy that comes with the project is missing (run "npm install" again) and "claude" is not on your PATH.',
    );
  }
  if (error.code === 'EINVAL') {
    throw new OrchestratorError(
      `"${config.claudeBin}" is a .cmd or .bat script, which cannot be started directly.\n` +
        'Set CLAUDE_BIN in the .env file to the path of claude.exe instead.',
    );
  }
  throw new OrchestratorError(`Could not run "${config.claudeBin}": ${error.message}`);
}

// Arguments to start "claude" in the agent's folder, with logging on
export function claudeArgs(config, { name, task }, logFile) {
  return ['--settings', logSettings(logFile), buildPrompt(config, name, task)];
}

// ---------- pr: open the PR/MR ----------

// Returns why the PR cannot be opened ({ text, code, params }), or null if everything is fine
function checkReadyForPr(config, folder, branch) {
  const current = gitOutput(['branch', '--show-current'], folder);
  if (current !== branch) {
    return { text: `the current branch is "${current}", expected "${branch}"`, code: 'wrongBranch', params: { current, expected: branch } };
  }

  if (gitOutput(['status', '--porcelain'], folder)) {
    return { text: 'there are uncommitted changes. Ask the agent to commit (or discard them) first', code: 'uncommitted' };
  }

  const ahead = Number(gitOutput(['rev-list', '--count', `origin/${config.base}..HEAD`], folder));
  if (ahead === 0) return { text: `there are no commits ahead of origin/${config.base}`, code: 'noCommits', params: { base: config.base } };

  return null;
}

export function openPr(config, name, { stdio = 'inherit' } = {}) {
  requireName(name);

  const folder = agentFolder(name);
  const branch = branchName(config, name);
  requireFolder(name, folder);

  try {
    // Refresh what the clone knows about the remote (e.g. an already merged PR) before validating
    git(['fetch', 'origin'], folder, stdio);

    const problem = checkReadyForPr(config, folder, branch);
    if (problem) throw new OrchestratorError(`${name}: ${problem.text}`, { code: problem.code, params: { name, ...problem.params } });

    git(['push', '-u', 'origin', branch], folder, stdio);
    config.provider.createReview({ folder, branch, base: config.base });
  } catch (error) {
    if (error instanceof OrchestratorError) throw error;
    if (error.friendly) throw new OrchestratorError(error.message);
    throw new OrchestratorError(`${name}: failed to open the ${config.provider.reviewName}, see the message above`, {
      code: 'openReviewFailed',
      params: { name, reviewName: config.provider.reviewName },
    });
  }
}

// ---------- clean: after the merge ----------

// State of the branch's PR/MR: "MERGED", "OPEN", "CLOSED", or null if there is none
export function reviewState(config, folder, branch) {
  try {
    return config.provider.reviewState({ folder, branch });
  } catch (error) {
    throw new OrchestratorError(
      error.friendly ? error.message : `Failed to query the ${config.provider.reviewName}: ${error.message}`,
      error.friendly ? {} : { code: 'reviewQueryFailed', params: { reviewName: config.provider.reviewName, reason: error.message } },
    );
  }
}

// confirm(name) returns true if the user confirmed deleting unmerged work.
// info(text) receives progress notices (e.g. console.log).
export async function cleanAgent(
  config,
  name,
  { force = false, logs = false, confirm = async () => false, info = () => {}, stdio = 'inherit' } = {},
) {
  requireName(name);

  const folder = agentFolder(name);
  const branch = branchName(config, name);
  const reviewName = config.provider.reviewName;

  if (!existsSync(folder)) {
    throw new OrchestratorError(`The folder ${folder} does not exist, nothing to clean.`, { code: 'cleanFolderMissing', params: { name } });
  }

  const state = reviewState(config, folder, branch);
  info(`${name}: ${reviewName} state = ${state ?? `no ${reviewName}`}`);

  if (state !== 'MERGED') {
    if (!force) {
      throw new OrchestratorError(
        `The ${reviewName} has not been merged yet, so I will not delete anything. Use --force to delete anyway.`,
        { code: 'not_merged', params: { reviewName } },
      );
    }
    if (!(await confirm(name))) throw new OrchestratorError('Wrong confirmation, cancelled.', { code: 'wrongConfirmation' });
  } else if (gitOutput(['status', '--porcelain'], folder)) {
    throw new OrchestratorError(
      `${name}: the ${reviewName} was merged, but the folder has uncommitted changes. Check them before deleting.`,
      { code: 'mergedDirty', params: { name, reviewName } },
    );
  }

  try {
    // Remote branch: if GitHub already deleted it on merge, just say so
    if (gitOutput(['ls-remote', '--heads', 'origin', branch], folder)) {
      git(['push', 'origin', '--delete', branch], folder, stdio);
    } else {
      info(`${name}: the branch ${branch} no longer exists on the remote`);
    }
  } catch {
    throw new OrchestratorError(`${name}: failed to delete the remote branch, the folder was kept`, { code: 'remoteDeleteFailed', params: { name } });
  }

  // force: on Windows the files inside .git are read-only
  rmSync(folder, { recursive: true, force: true });
  info(`${name}: folder ${folder} deleted`);

  if (logs) {
    rmSync(join(LOGS_FOLDER, `${name}.log`), { force: true });
    info(`${name}: log deleted`);
  }
}

// ---------- queries: what the agents are doing (read-only) ----------
// Used by the dashboard. Nothing here changes folders, branches or logs.

const execFileAsync = promisify(execFile);

async function gitOutputAsync(gitArgs, folder) {
  const { stdout } = await execFileAsync('git', gitArgs, { cwd: folder, encoding: 'utf8' });
  return stdout.trim();
}

export function logPath(name) {
  return join(LOGS_FOLDER, `${name}.log`);
}

// Names of the folders inside agents/, in alphabetical order
export function listAgentNames() {
  if (!existsSync(AGENTS_FOLDER)) return [];
  return readdirSync(AGENTS_FOLDER, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isValidName(entry.name))
    .map((entry) => entry.name)
    .sort();
}

// State of the clone: branch, how many files have uncommitted changes and how many
// commits are ahead of the base. Fields git could not answer stay null.
export async function agentStatus(config, name) {
  const folder = agentFolder(name);
  const status = { name, folder, expectedBranch: branchName(config, name), branch: null, dirty: null, ahead: null };

  try {
    status.branch = await gitOutputAsync(['branch', '--show-current'], folder);
    const changes = await gitOutputAsync(['status', '--porcelain'], folder);
    status.dirty = changes ? changes.split('\n').length : 0;
  } catch {
    return status; // folder that is not a valid clone
  }

  try {
    status.ahead = Number(await gitOutputAsync(['rev-list', '--count', `origin/${config.base}..HEAD`], folder));
  } catch {
    // clone without origin/<base>: carry on without this information
  }
  return status;
}

// Reads the byte range [start, end) of a file. Returns bytes (Buffer), not text,
// because an accented character cut in the middle would change its size once turned into text.
export function readFileRange(file, start, end) {
  const length = end - start;
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, length, start);
  } finally {
    closeSync(fd);
  }
  return buffer;
}

// Summary of an agent's log: when it last changed and the last event recorded by
// log-hook.js (PROMPT, TOOL or STOP). Without a log, everything is null.
export function logInfo(name) {
  const file = logPath(name);
  try {
    const { size, mtime } = statSync(file);
    const tail = readFileRange(file, Math.max(0, size - 4096), size).toString('utf8');
    const lastLine = tail.split('\n').filter((line) => /^\[[\d:]+\] [A-Z]+/.test(line)).pop();
    return { hasLog: true, lastActivity: mtime.toISOString(), lastEvent: lastLine?.match(/^\[[\d:]+\] ([A-Z]+)/)?.[1] ?? null };
  } catch {
    return { hasLog: false, lastActivity: null, lastEvent: null };
  }
}
