// Everything specific to GitLab (Merge Request), through the GitLab CLI (glab).
// Same shape as github-management.js: index.js does not know which of the two it is using.
import { execFileSync } from 'node:child_process';

export const reviewName = 'MR';

// Error with a message ready to show to the user (no stack)
function cliMissing() {
  return Object.assign(new Error('Could not find the GitLab CLI (glab). Install it and run: glab auth login'), {
    friendly: true,
  });
}

// GitLab server, taken from REPO_URL. Accepts:
//   https://gitlab.company.com/group/project.git
//   ssh://git@gitlab.company.com:2222/group/project.git  (the port belongs to SSH, it is not used)
//   git@gitlab.company.com:group/project.git
export function hostFromRepoUrl(repoUrl) {
  if (!repoUrl) return null;

  const scpLike = repoUrl.match(/^[\w.-]+@([^:/]+):/);
  if (scpLike) return scpLike[1];

  try {
    const url = new URL(repoUrl);
    return url.protocol === 'ssh:' ? url.hostname : url.host;
  } catch {
    return null;
  }
}

// Environment for glab: tells it which server to work on.
// An explicit GITLAB_HOST in the .env still wins, for unusual cases.
function glabEnv() {
  const host = process.env.GITLAB_HOST || hostFromRepoUrl(process.env.REPO_URL);
  return host ? { ...process.env, GITLAB_HOST: host } : process.env;
}

// glab answers "opened"/"merged"/"closed"; translate to the same vocabulary as GitHub
const STATES = { opened: 'OPEN', locked: 'OPEN', merged: 'MERGED', closed: 'CLOSED' };

// Opens the branch's MR. The server comes from REPO_URL; glab reads GITLAB_TOKEN from the environment, if any
export function createReview({ folder, branch, base }) {
  try {
    execFileSync(
      'glab',
      ['mr', 'create', '--source-branch', branch, '--target-branch', base, '--fill', '--yes'],
      { cwd: folder, stdio: 'inherit', env: glabEnv() },
    );
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    throw error;
  }
}

// State of the branch's MR: "MERGED", "OPEN", "CLOSED", or null if there is no MR
export function reviewState({ folder, branch }) {
  try {
    const output = execFileSync('glab', ['mr', 'view', branch, '--output', 'json'], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: glabEnv(),
    });
    return STATES[JSON.parse(output).state] ?? null;
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    return null;
  }
}
