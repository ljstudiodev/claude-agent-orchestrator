// Starts the slow actions (create, pr, clean) in their own process and reads the answer back.
// The process itself is actions-runner.js; see the comment there for why it is separate.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isValidName } from '../core/orchestrator.js';

const RUNNER = fileURLToPath(new URL('./actions-runner.js', import.meta.url));
const RESULT_MARK = '__RESULT__ ';
const MAX_OUTPUT = 64 * 1024; // what is kept of what git prints
const MAX_DETAILS = 2000; // what is passed on to the browser
const TIMEOUTS_MS = { create: 10 * 60 * 1000, pr: 5 * 60 * 1000, clean: 5 * 60 * 1000 };

const running = new Set();

// A password inside an address (https://user:secret@host/...) never reaches the screen
export function redact(text) {
  return String(text).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1***@');
}

// The link the provider printed when it opened the PR/MR: the last https address in the output
export function extractReviewUrl(text) {
  const urls = String(text).match(/https:\/\/[^\s<>"'`)\]]+/g);
  return urls ? urls[urls.length - 1].replace(/[.,;]+$/, '') : null;
}

// What git printed, tidied for a person: progress lines that rewrite themselves (\r) keep only
// their last version, blank lines go, and only the end is kept
function tidy(text) {
  const lines = redact(text)
    .split(/\r?\n/)
    .map((line) => line.split('\r').pop().trimEnd())
    .filter((line) => line.trim());
  const joined = lines.join('\n');
  return joined.length > MAX_DETAILS ? `…${joined.slice(-MAX_DETAILS)}` : joined;
}

/**
 * @param {'create'|'pr'|'clean'} action
 * @param {string} name   agent name (validated again here, it becomes a command-line argument)
 * @param {{force?: boolean, logs?: boolean, timeoutMs?: number}} [options]
 * @returns {Promise<{status: 'ok'|'failed', message: string, code?: string, url?: string, details: string}>}
 */
export function runSlowAction(action, name, { force = false, logs = false, timeoutMs } = {}) {
  if (!(action in TIMEOUTS_MS)) return Promise.resolve({ status: 'failed', code: 'unknown', message: `Unknown action: ${action}`, details: '' });
  if (!isValidName(name)) return Promise.resolve({ status: 'failed', code: 'invalid_name', message: `${name}: invalid name`, details: '' });

  const args = [RUNNER, action, name];
  if (force) args.push('--force');
  if (logs) args.push('--logs');

  return new Promise((resolve) => {
    // No input (so nothing can wait for a password), no colors, and git/gh must never prompt
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    running.add(child);

    let output = '';
    let timedOut = false;
    const collect = (chunk) => {
      output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs ?? TIMEOUTS_MS[action]);

    const finish = (result) => {
      clearTimeout(timer);
      running.delete(child);
      resolve(result);
    };

    child.on('error', (error) => finish({ status: 'failed', code: 'internal', message: `Could not start the action: ${error.message}`, details: '' }));

    child.on('close', () => {
      const at = output.lastIndexOf(RESULT_MARK);
      const log = at >= 0 ? output.slice(0, at) : output;
      const details = tidy(log);

      if (timedOut) {
        return finish({ status: 'failed', code: 'timeout', params: { name }, message: `${name}: it took too long and was stopped`, details });
      }

      let parsed;
      try {
        parsed = at >= 0 ? JSON.parse(output.slice(at + RESULT_MARK.length).split('\n')[0]) : null;
      } catch {
        parsed = null;
      }
      if (!parsed) {
        return finish({ status: 'failed', code: 'internal', params: { name }, message: `${name}: the action ended without an answer`, details });
      }

      const result = { status: parsed.status === 'ok' ? 'ok' : 'failed', message: redact(parsed.message ?? ''), details };
      if (parsed.code) result.code = parsed.code;
      if (parsed.params) result.params = parsed.params;
      if (result.status === 'ok' && action === 'pr') {
        const url = extractReviewUrl(log);
        if (url) result.url = url;
      }
      finish(result);
    });
  });
}

// Ends whatever is still running (the dashboard is shutting down)
export function stopRunningActions() {
  for (const child of running) child.kill();
  running.clear();
}
