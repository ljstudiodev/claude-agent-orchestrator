// What the dashboard's Git panel shows about one agent's clone. It only reads: status, commits and
// diffs. A file or a commit can only be asked for if it is in the lists this module produced.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as orchestrator from './orchestrator.js';

const run = promisify(execFile);
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_DIFF_CHARS = 200 * 1024;
const MAX_COMMITS = 50;
const MAX_FILES = 300;

// The agent can write in its clone, so nothing configured there may run a program from here
async function git(folder, args) {
  const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args], {
    cwd: folder,
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  return stdout;
}

const attempt = (promise, fallback) => promise.catch(() => fallback);

// Without its own .git, git would answer about whatever repository is around the folder
const isClone = (folder) => existsSync(join(folder, '.git'));

async function lineCounts(folder) {
  const output = await attempt(git(folder, ['diff', 'HEAD', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', '-z']), '');
  const counts = new Map();
  for (const entry of output.split('\0').filter(Boolean)) {
    const [added, removed, path] = entry.split('\t');
    counts.set(path, { added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  return counts;
}

async function changedFiles(folder) {
  const tokens = (await git(folder, ['status', '--porcelain=v1', '--untracked-files=all', '-z'])).split('\0').filter(Boolean);
  const counts = await lineCounts(folder);
  const files = [];
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i].slice(0, 2);
    const path = tokens[i].slice(3);
    if (/[RC]/.test(code)) i++; // the next token is where it came from
    const status = code === '??' ? 'U' : code.trim()[0];
    files.push({ path, status, ...(counts.get(path) ?? { added: null, removed: null }) });
  }
  return files;
}

async function commitsAhead(folder, base) {
  const output = await attempt(git(folder, ['log', `origin/${base}..HEAD`, `-n${MAX_COMMITS}`, '--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI']), '');
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, short, subject, author, at] = line.split('\x1f');
      return { hash, short, subject, author, at };
    });
}

const count = async (folder, range) => {
  const output = await attempt(git(folder, ['rev-list', '--count', range]), null);
  return output === null ? null : Number(output);
};

export async function gitOverview(config, name) {
  const folder = orchestrator.agentFolder(name);
  const overview = { base: config.base, expectedBranch: orchestrator.branchName(config, name), branch: null, ahead: null, behind: null, files: [], commits: [], moreFiles: 0 };

  if (!isClone(folder)) return overview;

  try {
    overview.branch = (await git(folder, ['branch', '--show-current'])).trim();
    const files = await changedFiles(folder);
    overview.files = files.slice(0, MAX_FILES);
    overview.moreFiles = files.length - overview.files.length;
  } catch {
    return { ...overview, branch: null }; // not a valid clone
  }

  overview.ahead = await count(folder, `origin/${config.base}..HEAD`);
  overview.behind = await count(folder, `HEAD..origin/${config.base}`);
  overview.commits = await commitsAhead(folder, config.base);
  return overview;
}

const clipDiff = (text) => ({ diff: text.slice(0, MAX_DIFF_CHARS), truncated: text.length > MAX_DIFF_CHARS });

// A file git does not track yet has no diff: all of it is new
async function newFileDiff(folder, path) {
  const file = join(folder, path);
  const info = await lstat(file);
  if (!info.isFile() || info.size > MAX_DIFF_CHARS) return { diff: '', binary: true };
  const content = await readFile(file);
  if (content.includes(0)) return { diff: '', binary: true };
  return clipDiff(content.toString('utf8').replace(/\n$/, '').split('\n').map((line) => `+${line}`).join('\n'));
}

// Returns null when the file is not among the changed ones
export async function fileDiff(name, path) {
  const folder = orchestrator.agentFolder(name);
  if (!isClone(folder)) return null;
  const file = (await changedFiles(folder)).find((entry) => entry.path === path);
  if (!file) return null;
  if (file.status === 'U') return newFileDiff(folder, path);
  return clipDiff(await git(folder, ['diff', 'HEAD', '--no-color', '--no-ext-diff', '--no-textconv', '--', `:(literal)${path}`]));
}

// Returns null when the commit is not one of the agent's
export async function commitDiff(config, name, hash) {
  const folder = orchestrator.agentFolder(name);
  if (!isClone(folder)) return null;
  if (!(await commitsAhead(folder, config.base)).some((commit) => commit.hash === hash)) return null;
  return clipDiff(await git(folder, ['show', '--format=', '--no-color', '--no-ext-diff', '--no-textconv', hash]));
}
