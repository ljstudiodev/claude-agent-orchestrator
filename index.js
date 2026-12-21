// CLI do orquestrador: so le os argumentos, chama o orchestrator.js e mostra o resultado.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import * as orchestrator from './orchestrator.js';

process.loadEnvFile();

const [command, ...args] = process.argv.slice(2);

const USAGE = `Uso:
  node index.js create <tarefa> [outra-tarefa...]
  node index.js open <tarefa> "<descricao>"
  node index.js open <tarefa> --jira="<url da tarefa no Jira>"
  node index.js pr <tarefa>
  node index.js clean <tarefa> [--force] [--logs]`;

async function confirmByName(name) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Isso apaga trabalho que nao foi mergeado. Digite "${name}" para confirmar: `);
  rl.close();
  return answer.trim() === name;
}

function runCreate(config, names) {
  if (names.length === 0) throw new orchestrator.OrchestratorError('Informe pelo menos uma tarefa.', { usage: true });

  for (const name of names) {
    const { status, message } = orchestrator.createAgent(config, name);
    if (status === 'created') console.log(message);
    else if (status === 'skipped') console.log(message);
    else console.error(message);
  }
}

async function runOpen(config, name, rest) {
  const agent = await orchestrator.resolveTask(name, rest);
  const logFile = orchestrator.startLog(agent.name, agent.label);

  console.log(`Log em ${logFile}. Para acompanhar em outro terminal:`);
  console.log(`  Get-Content ${logFile} -Wait -Tail 20\n`);

  const result = spawnSync('claude', orchestrator.claudeArgs(config, agent, logFile), {
    cwd: agent.folder,
    stdio: 'inherit',
  });

  if (result.error) {
    throw new orchestrator.OrchestratorError(
      `Nao consegui abrir o Claude: ${result.error.message}\nConfira se o comando "claude" funciona no terminal.`,
    );
  }

  console.log(`\nChat de ${agent.name} encerrado.`);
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
