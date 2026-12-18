import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

process.loadEnvFile();

const repo = process.env.REPO_URL;
const base = process.env.BRANCH_BASE || 'main';
const [command, ...args] = process.argv.slice(2);

const AGENTS_FOLDER = 'agents';
const LOGS_FOLDER = 'logs';
const USAGE = `Uso:
  node index.js create <tarefa> [outra-tarefa...]
  node index.js open <tarefa> "<descricao>"
  node index.js pr <tarefa>
  node index.js clean <tarefa> [--force] [--logs]`;

if (!repo) {
  console.error('Defina REPO_URL no .env');
  process.exit(1);
}

// ---------- utilitarios ----------

function git(gitArgs, folder) {
  execFileSync('git', gitArgs, { cwd: folder, stdio: 'inherit' });
}

// Igual ao git(), mas devolve o texto da saida em vez de mostrar no terminal
function gitOutput(gitArgs, folder) {
  return execFileSync('git', gitArgs, { cwd: folder, encoding: 'utf8' }).trim();
}

function isValidName(name) {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(name);
}

function exitWithUsage(message) {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(1);
}

// ---------- versao 1: preparar as pastas ----------

function createAgent(name) {
  if (!isValidName(name)) {
    console.error(`${name}: nome invalido, use letras, numeros, - e _`);
    return;
  }

  const folder = join(AGENTS_FOLDER, name);
  const branch = `feature/${name}`;

  if (existsSync(folder)) {
    console.log(`${name}: a pasta ja existe, pulando`);
    return;
  }

  try {
    git(['clone', '--branch', base, repo, folder]);
    git(['checkout', '-b', branch], folder);
    console.log(`${name}: pronto em ${folder}, branch ${branch}`);
  } catch {
    console.error(`${name}: o git falhou, veja a mensagem acima`);
  }
}

function runTasks(names) {
  if (names.length === 0) exitWithUsage('Informe pelo menos uma tarefa.');
  names.forEach((name) => createAgent(name));
}

// ---------- logs: o que o agente esta fazendo ----------

// Caminho com barras normais, que funciona no Windows e no Linux
function toPosix(path) {
  return resolve(path).replaceAll('\\', '/');
}

function startLog(name, task) {
  mkdirSync(LOGS_FOLDER, { recursive: true });
  const logFile = join(LOGS_FOLDER, `${name}.log`);
  const time = new Date().toLocaleString('pt-BR');
  appendFileSync(logFile, `\n===== ${time} | ${name}: ${task} =====\n`);
  console.log(`Log em ${logFile}. Para acompanhar em outro terminal:`);
  console.log(`  Get-Content ${logFile} -Wait -Tail 20\n`);
  return logFile;
}

// Configuracao extra do Claude Code: roda o log-hook.js a cada evento
function logSettings(logFile) {
  const hookScript = toPosix(fileURLToPath(new URL('./log-hook.js', import.meta.url)));
  const hook = { type: 'command', command: `node "${hookScript}" "${toPosix(logFile)}"` };
  return JSON.stringify({
    hooks: {
      UserPromptSubmit: [{ hooks: [hook] }],
      PostToolUse: [{ matcher: '*', hooks: [hook] }],
      Stop: [{ hooks: [hook] }],
    },
  });
}

// ---------- versao 2: chat com o agente ----------

function buildPrompt(name, task) {
  return `Voce esta na branch feature/${name}, em um clone so seu deste repositorio.

Sua tarefa: ${task}

Regras:
- Faca so essa tarefa.
- Nao troque de branch e nao de push.
- Antes de commitar, me mostre um resumo do que mudou e espere eu aprovar.`;
}

function openAgent(name, task) {
  if (!name || !task) exitWithUsage('Informe o nome da tarefa e a descricao.');
  if (!isValidName(name)) exitWithUsage(`${name}: nome invalido, use letras, numeros, - e _`);

  const folder = join(AGENTS_FOLDER, name);

  if (!existsSync(folder)) {
    console.error(`A pasta ${folder} nao existe. Rode antes: node index.js create ${name}`);
    process.exit(1);
  }

  const logFile = startLog(name, task);

  const result = spawnSync('claude', ['--settings', logSettings(logFile), buildPrompt(name, task)], {
    cwd: folder,
    stdio: 'inherit',
  });

  if (result.error) {
    console.error(`Nao consegui abrir o Claude: ${result.error.message}`);
    console.error('Confira se o comando "claude" funciona no terminal.');
    process.exit(1);
  }

  console.log(`\nChat de ${name} encerrado.`);
}

// ---------- versao 3: abrir o PR ----------

// Devolve o motivo de nao poder abrir o PR, ou null se esta tudo certo
function checkReadyForPr(folder, branch) {
  const current = gitOutput(['branch', '--show-current'], folder);
  if (current !== branch) return `a branch atual e "${current}", esperava "${branch}"`;

  if (gitOutput(['status', '--porcelain'], folder)) {
    return 'ha mudancas sem commit. Peca ao agente para commitar (ou descarte) antes';
  }

  const ahead = Number(gitOutput(['rev-list', '--count', `origin/${base}..HEAD`], folder));
  if (ahead === 0) return `nao ha commits a frente de origin/${base}`;

  return null;
}

function openPr(name) {
  if (!name) exitWithUsage('Informe o nome da tarefa.');
  if (!isValidName(name)) exitWithUsage(`${name}: nome invalido, use letras, numeros, - e _`);

  const folder = join(AGENTS_FOLDER, name);
  const branch = `feature/${name}`;

  if (!existsSync(folder)) {
    console.error(`A pasta ${folder} nao existe. Rode antes: node index.js create ${name}`);
    process.exit(1);
  }

  try {
    // Atualiza o que o clone sabe do remoto (ex: PR ja mergeado) antes de validar
    git(['fetch', 'origin'], folder);

    const problem = checkReadyForPr(folder, branch);
    if (problem) {
      console.error(`${name}: ${problem}`);
      process.exit(1);
    }

    git(['push', '-u', 'origin', branch], folder);
    // gh le o GITHUB_TOKEN do ambiente sozinho; sem ele, usa o "gh auth login"
    execFileSync('gh', ['pr', 'create', '--base', base, '--head', branch, '--fill'], {
      cwd: folder,
      stdio: 'inherit',
    });
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.error('Nao achei o GitHub CLI (gh). Instale e rode: gh auth login');
    } else {
      console.error(`${name}: falhou ao abrir o PR, veja a mensagem acima`);
    }
    process.exit(1);
  }
}

// ---------- limpeza: depois do merge ----------

// Estado do PR da branch: "MERGED", "OPEN", "CLOSED", ou null se nao existe PR
function prState(folder, branch) {
  try {
    return execFileSync('gh', ['pr', 'view', branch, '--json', 'state', '--jq', '.state'], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

async function confirmByName(name) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Isso apaga trabalho que nao foi mergeado. Digite "${name}" para confirmar: `);
  rl.close();
  return answer.trim() === name;
}

async function cleanAgent(name, flags) {
  if (!name) exitWithUsage('Informe o nome da tarefa.');
  if (!isValidName(name)) exitWithUsage(`${name}: nome invalido, use letras, numeros, - e _`);

  const folder = join(AGENTS_FOLDER, name);
  const branch = `feature/${name}`;
  const force = flags.includes('--force');

  if (!existsSync(folder)) {
    console.error(`A pasta ${folder} nao existe, nada a limpar.`);
    process.exit(1);
  }

  const state = prState(folder, branch);
  console.log(`${name}: estado do PR = ${state ?? 'sem PR'}`);

  if (state !== 'MERGED') {
    if (!force) {
      console.error('O PR ainda nao foi mergeado, nao vou apagar. Use --force para apagar mesmo assim.');
      process.exit(1);
    }
    if (!(await confirmByName(name))) {
      console.error('Confirmacao errada, cancelado.');
      process.exit(1);
    }
  } else if (gitOutput(['status', '--porcelain'], folder)) {
    console.error(`${name}: o PR foi mergeado, mas ha mudancas sem commit na pasta. Confira antes de apagar.`);
    process.exit(1);
  }

  try {
    // Branch remota: se o GitHub ja apagou no merge, so avisa
    if (gitOutput(['ls-remote', '--heads', 'origin', branch], folder)) {
      git(['push', 'origin', '--delete', branch], folder);
    } else {
      console.log(`${name}: a branch ${branch} ja nao existe no remoto`);
    }
  } catch {
    console.error(`${name}: falhou ao apagar a branch remota, a pasta foi mantida`);
    process.exit(1);
  }

  // force: no Windows os arquivos dentro de .git sao somente leitura
  rmSync(folder, { recursive: true, force: true });
  console.log(`${name}: pasta ${folder} apagada`);

  if (flags.includes('--logs')) {
    rmSync(join(LOGS_FOLDER, `${name}.log`), { force: true });
    console.log(`${name}: log apagado`);
  }
}

// ---------- comandos ----------

switch (command) {
  case 'create':
    runTasks(args);
    break;
  case 'open':
    openAgent(args[0], args[1]);
    break;
  case 'pr':
    openPr(args[0]);
    break;
  case 'clean':
    await cleanAgent(args[0], args.slice(1));
    break;
  default:
    exitWithUsage();
}
