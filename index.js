import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { fetchIssue } from './jira.js';
import * as github from './github-management.js';
import * as gitlab from './gitlab-management.js';

process.loadEnvFile();

const repo = process.env.REPO_URL;
const base = process.env.BRANCH_BASE || 'main';
// Onde o repositorio mora decide como abrir PR/MR e ler o estado dele
const providers = { github, gitlab };
const providerName = (process.env.GIT_PROVIDER || 'github').toLowerCase();
const provider = providers[providerName];
if (!provider) {
  console.error(`GIT_PROVIDER invalido: "${providerName}". Use github ou gitlab.`);
  process.exit(1);
}
// Pasta das branches de trabalho: <prefixo>/<tarefa>. Sem config, usa "feature"
const workPrefix = (process.env.BRANCH_WORK_PREFIX || 'feature').replace(/\/+$/, '');
const [command, ...args] = process.argv.slice(2);

const AGENTS_FOLDER = 'agents';
const LOGS_FOLDER = 'logs';
const USAGE = `Uso:
  node index.js create <tarefa> [outra-tarefa...]
  node index.js open <tarefa> "<descricao>"
  node index.js open <tarefa> --jira="<url da tarefa no Jira>"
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

function branchName(name) {
  return `${workPrefix}/${name}`;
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

// Pergunta ao remoto (sem clonar) se existe uma branch com exatamente esse nome
function remoteBranchExists(branch) {
  const output = execFileSync('git', ['ls-remote', '--heads', repo, `refs/heads/${branch}`], {
    encoding: 'utf8',
  });
  return output.split('\n').some((line) => line.trim().endsWith(`\trefs/heads/${branch}`));
}

// Devolve o motivo de nao poder usar esse nome de branch, ou null se esta livre
function checkBranchIsFree(branch) {
  if (remoteBranchExists(branch)) {
    return `a branch ${branch} ja existe no remoto. Escolha outro nome de tarefa`;
  }
  // O git nao aceita "x" e "x/y" ao mesmo tempo
  if (remoteBranchExists(workPrefix)) {
    return `existe no remoto uma branch chamada "${workPrefix}", que conflita com ${branch}. Mude o BRANCH_WORK_PREFIX`;
  }
  return null;
}

function createAgent(name) {
  if (!isValidName(name)) {
    console.error(`${name}: nome invalido, use letras, numeros, - e _`);
    return;
  }

  const folder = join(AGENTS_FOLDER, name);
  const branch = branchName(name);

  if (existsSync(folder)) {
    console.log(`${name}: a pasta ja existe, pulando`);
    return;
  }

  try {
    // Valida antes de clonar: assim nao sobra pasta pela metade se o nome estiver ocupado
    const problem = checkBranchIsFree(branch);
    if (problem) {
      console.error(`${name}: ${problem}`);
      return;
    }

    git(['clone', '--branch', base, repo, folder]);
    git(['checkout', '-b', branch], folder);
    console.log(`${name}: pronto em ${folder}, branch ${branch}`);
  } catch {
    console.error(`${name}: o git falhou, veja a mensagem acima`);
    // Nao deixa clone quebrado para tras, senao o proximo "create" pularia a pasta
    rmSync(folder, { recursive: true, force: true });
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
  return `Voce esta na branch ${branchName(name)}, em um clone so seu deste repositorio.

Sua tarefa: ${task}

Regras:
- Faca so essa tarefa.
- Nao troque de branch e nao de push.
- Antes de commitar, me mostre um resumo do que mudou e espere eu aprovar.`;
}

// Texto da tarefa vindo do Jira, no mesmo formato que o prompt espera
async function taskFromJira(url) {
  try {
    const issue = await fetchIssue(url);
    return {
      label: `${issue.key} - ${issue.title}`,
      task: `${issue.key} - ${issue.title}\n\nTipo: ${issue.type}\n\n${issue.description}`,
    };
  } catch (error) {
    console.error(`Jira: ${error.message}`);
    process.exit(1);
  }
}

async function openAgent(name, rest) {
  const jiraArg = rest.find((arg) => arg.startsWith('--jira='));
  const text = rest.find((arg) => !arg.startsWith('--'));

  if (!name) exitWithUsage('Informe o nome da tarefa.');
  if (!isValidName(name)) exitWithUsage(`${name}: nome invalido, use letras, numeros, - e _`);
  if (jiraArg && text) exitWithUsage('Use a descricao em texto ou --jira, nao os dois.');
  if (!jiraArg && !text) exitWithUsage('Informe a descricao em texto ou --jira=<url>.');

  const folder = join(AGENTS_FOLDER, name);

  if (!existsSync(folder)) {
    console.error(`A pasta ${folder} nao existe. Rode antes: node index.js create ${name}`);
    process.exit(1);
  }

  // Busca no Jira antes de abrir o log, para um erro nao deixar cabecalho solto
  const { task, label } = jiraArg
    ? await taskFromJira(jiraArg.slice('--jira='.length))
    : { task: text, label: text };

  const logFile = startLog(name, label);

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
  const branch = branchName(name);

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
    provider.createReview({ folder, branch, base });
  } catch (error) {
    if (error.friendly) {
      console.error(error.message);
    } else {
      console.error(`${name}: falhou ao abrir o ${provider.reviewName}, veja a mensagem acima`);
    }
    process.exit(1);
  }
}

// ---------- limpeza: depois do merge ----------

// Estado do PR/MR da branch: "MERGED", "OPEN", "CLOSED", ou null se nao existe
function prState(folder, branch) {
  try {
    return provider.reviewState({ folder, branch });
  } catch (error) {
    console.error(error.friendly ? error.message : `Falhou ao consultar o ${provider.reviewName}: ${error.message}`);
    process.exit(1);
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
  const branch = branchName(name);
  const force = flags.includes('--force');

  if (!existsSync(folder)) {
    console.error(`A pasta ${folder} nao existe, nada a limpar.`);
    process.exit(1);
  }

  const state = prState(folder, branch);
  console.log(`${name}: estado do ${provider.reviewName} = ${state ?? `sem ${provider.reviewName}`}`);

  if (state !== 'MERGED') {
    if (!force) {
      console.error(`O ${provider.reviewName} ainda nao foi mergeado, nao vou apagar. Use --force para apagar mesmo assim.`);
      process.exit(1);
    }
    if (!(await confirmByName(name))) {
      console.error('Confirmacao errada, cancelado.');
      process.exit(1);
    }
  } else if (gitOutput(['status', '--porcelain'], folder)) {
    console.error(`${name}: o ${provider.reviewName} foi mergeado, mas ha mudancas sem commit na pasta. Confira antes de apagar.`);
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
    await openAgent(args[0], args.slice(1));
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
