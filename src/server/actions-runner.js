// Runs ONE slow action (create, pr or clean) for the dashboard, in its own process.
// Usage: node actions-runner.js <create|pr|clean> <name> [--force] [--logs]
//
// Why a separate process: these steps run git (clone, fetch, push) and gh/glab synchronously, and a
// slow clone must not freeze the dashboard server and every conversation in it. Why not
// "node index.js ...": that CLI prints for a person and, for "create", exits with 0 even when git
// failed. Here the answer is structured: everything git prints goes to this process's output (the
// server keeps it as "details"), and the last line is the result, in JSON.
//
// It reads the configuration from the environment, which the dashboard already has loaded.
import * as orchestrator from '../core/orchestrator.js';

const RESULT_MARK = '__RESULT__ ';
const [action, name, ...flags] = process.argv.slice(2);

// The orchestrator says "see the message above" because it prints to a terminal; here the
// message above is kept separately as details
const withoutPointer = (message) => message.replace(/,? see the message above$/, '');

async function run() {
  const config = orchestrator.loadConfig();

  switch (action) {
    case 'create': {
      const { status, message, code, params } = orchestrator.createAgent(config, name);
      if (status === 'created') return { status: 'ok', message };
      return { status: 'failed', code: code ?? 'failed', params, message: withoutPointer(message) };
    }
    case 'pr':
      orchestrator.openPr(config, name);
      return { status: 'ok', message: `${name}: the ${config.provider.reviewName} was opened` };
    case 'clean':
      // The person already confirmed in the browser; the server checked the name for a forced clean
      await orchestrator.cleanAgent(config, name, {
        force: flags.includes('--force'),
        logs: flags.includes('--logs'),
        confirm: async () => true,
        info: (text) => console.log(text),
      });
      return { status: 'ok', message: `${name}: cleaned up` };
    default:
      return { status: 'failed', code: 'unknown', message: `Unknown action: ${action}` };
  }
}

let result;
try {
  result = await run();
} catch (error) {
  result =
    error instanceof orchestrator.OrchestratorError
      ? { status: 'failed', code: error.code ?? 'failed', params: error.params ?? undefined, message: withoutPointer(error.message) }
      : { status: 'failed', code: 'internal', message: `Unexpected error: ${error.message}` };
}

process.stdout.write(`\n${RESULT_MARK}${JSON.stringify(result)}\n`);
