// Everything specific to GitHub (Pull Request), through the GitHub CLI (gh).
// index.js only calls these three things; gitlab-management.js has the same shape.
import { execFileSync } from 'node:child_process';

export const reviewName = 'PR';

// Error with a message ready to show to the user (no stack)
function cliMissing() {
  return Object.assign(new Error('Could not find the GitHub CLI (gh). Install it and run: gh auth login'), {
    friendly: true,
  });
}

// Opens the branch's PR. gh reads GITHUB_TOKEN from the environment; without it, it uses "gh auth login"
export function createReview({ folder, branch, base }) {
  try {
    execFileSync('gh', ['pr', 'create', '--base', base, '--head', branch, '--fill'], {
      cwd: folder,
      stdio: 'inherit',
    });
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    throw error;
  }
}

// State of the branch's PR: "MERGED", "OPEN", "CLOSED", or null if there is no PR
export function reviewState({ folder, branch }) {
  try {
    return execFileSync('gh', ['pr', 'view', branch, '--json', 'state', '--jq', '.state'], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    return null;
  }
}
