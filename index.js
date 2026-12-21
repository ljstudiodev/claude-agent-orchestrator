// Orchestrator CLI: only reads the arguments, calls src/core/orchestrator.js and prints the result.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import * as orchestrator from './src/core/orchestrator.js';

process.loadEnvFile();

const [command, ...args] = process.argv.slice(2);

const USAGE = `Usage:
  node index.js create <task> [another-task...]
  node index.js open <task> "<description>"
  node index.js open <task> --jira="<Jira issue URL>"
  node index.js pr <task>
  node index.js clean <task> [--force] [--logs]`;

async function confirmByName(name) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`This deletes work that was not merged. Type "${name}" to confirm: `);
  rl.close();
  return answer.trim() === name;
}

function runCreate(config, names) {
  if (names.length === 0) throw new orchestrator.OrchestratorError('Provide at least one task.', { usage: true });

  for (const name of names) {
    const { status, message } = orchestrator.createAgent(config, name);
    if (status === 'failed') console.error(message);
    else console.log(message);
  }
}

async function runOpen(config, name, rest) {
  const agent = await orchestrator.resolveTask(name, rest);
  // Before opening the log, so a missing Claude does not leave a dangling header in it
  orchestrator.ensureClaudeAvailable(config);
  const logFile = orchestrator.startLog(agent.name, agent.label);

  console.log(`Log at ${logFile}. To follow it from another terminal:`);
  console.log(`  Get-Content ${logFile} -Wait -Tail 20\n`);

  const result = spawnSync(config.claudeBin, orchestrator.claudeArgs(config, agent, logFile), {
    cwd: agent.folder,
    stdio: 'inherit',
  });

  if (result.error) {
    throw new orchestrator.OrchestratorError(`Could not open Claude: ${result.error.message}`);
  }

  console.log(`\nChat for ${agent.name} ended.`);
}

async function main() {
  const config = orchestrator.loadConfig();

  switch (command) {
    case 'create':
      runCreate(config, args);
      break;
    case 'open':
      await runOpen(config, args[0], args.slice(1));
      break;
    case 'pr':
      orchestrator.openPr(config, args[0]);
      break;
    case 'clean':
      await orchestrator.cleanAgent(config, args[0], {
        force: args.slice(1).includes('--force'),
        logs: args.slice(1).includes('--logs'),
        confirm: confirmByName,
        info: console.log,
      });
      break;
    default:
      throw new orchestrator.OrchestratorError('', { usage: true });
  }
}

try {
  await main();
} catch (error) {
  if (!(error instanceof orchestrator.OrchestratorError)) throw error;
  if (error.message) console.error(error.message);
  if (error.usage) console.error(USAGE);
  process.exit(1);
}
