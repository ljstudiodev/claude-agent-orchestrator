// Logica do orquestrador, sem nada de terminal: nao imprime, nao le entrada e nao
// chama process.exit. Quem usa (a CLI em index.js, e depois o servidor da interface)
// decide como mostrar mensagens e o que fazer num erro.
//
// Erros esperados (nome invalido, branch ocupada, PR nao mergeado...) sao lancados como
// OrchestratorError, ja com a mensagem pronta para o usuario.
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { fetchIssue } from './jira.js';
import * as github from './github-management.js';
import * as gitlab from './gitlab-management.js';

export const AGENTS_FOLDER = 'agents';
export const LOGS_FOLDER = 'logs';

// usage: true pede para quem chamou mostrar tambem o texto de uso da CLI
export class OrchestratorError extends Error {
  constructor(message, { usage = false } = {}) {
    super(message);
    this.name = 'OrchestratorError';
    this.usage = usage;
  }
}

// ---------- configuracao ----------

// Le o ambiente (process.env) e devolve a configuracao. O .env ja deve ter sido carregado.
export function loadConfig(env = process.env) {
  // Onde o repositorio mora decide como abrir PR/MR e ler o estado dele
  const providers = { github, gitlab };
  const providerName = (env.GIT_PROVIDER || 'github').toLowerCase();
  const provider = providers[providerName];
  if (!provider) {
    throw new OrchestratorError(`GIT_PROVIDER invalido: "${providerName}". Use github ou gitlab.`);
  }

  if (!env.REPO_URL) throw new OrchestratorError('Defina REPO_URL no .env');

  return {
    repo: env.REPO_URL,
    base: env.BRANCH_BASE || 'main',
    provider,
    providerName,
    // Pasta das branches de trabalho: <prefixo>/<tarefa>. Sem config, usa "feature"
    workPrefix: (env.BRANCH_WORK_PREFIX || 'feature').replace(/\/+$/, ''),
  };
}

// ---------- utilitarios ----------

// stdio: 'inherit' mostra a saida do git no terminal; 'pipe' a captura em silencio
function git(gitArgs, folder, stdio = 'inherit') {
  execFileSync('git', gitArgs, { cwd: folder, stdio });
}

// Igual ao git(), mas devolve o texto da saida em vez de mostrar no terminal
function gitOutput(gitArgs, folder) {
  return execFileSync('git', gitArgs, { cwd: folder, encoding: 'utf8' }).trim();
}

export function branchName(config, name) {
  return `${config.workPrefix}/${name}`;
}

export function agentFolder(name) {
  return join(AGENTS_FOLDER, name);
}

export function isValidName(name) {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(name);
}

const INVALID_NAME = (name) => `${name}: nome invalido, use letras, numeros, - e _`;

// Valida o nome vindo de um comando que exige tarefa
function requireName(name) {
  if (!name) throw new OrchestratorError('Informe o nome da tarefa.', { usage: true });
  if (!isValidName(name)) throw new OrchestratorError(INVALID_NAME(name), { usage: true });
}

function requireFolder(name, folder) {
  if (!existsSync(folder)) {
    throw new OrchestratorError(`A pasta ${folder} nao existe. Rode antes: node index.js create ${name}`);
  }
}

// ---------- criar: preparar as pastas ----------

// Pergunta ao remoto (sem clonar) se existe uma branch com exatamente esse nome
function remoteBranchExists(config, branch) {
  const output = execFileSync('git', ['ls-remote', '--heads', config.repo, `refs/heads/${branch}`], {
    encoding: 'utf8',
  });
  return output.split('\n').some((line) => line.trim().endsWith(`\trefs/heads/${branch}`));
}

// Devolve o motivo de nao poder usar esse nome de branch, ou null se esta livre
function checkBranchIsFree(config, branch) {
  if (remoteBranchExists(config, branch)) {
    return `a branch ${branch} ja existe no remoto. Escolha outro nome de tarefa`;
  }
  // O git nao aceita "x" e "x/y" ao mesmo tempo
  if (remoteBranchExists(config, config.workPrefix)) {
    return `existe no remoto uma branch chamada "${config.workPrefix}", que conflita com ${branch}. Mude o BRANCH_WORK_PREFIX`;
  }
  return null;
}

// Nao lanca erro: devolve { status: 'created' | 'skipped' | 'failed', message },
// porque a CLI segue para a proxima tarefa mesmo quando uma falha.
export function createAgent(config, name, { stdio = 'inherit' } = {}) {
  if (!isValidName(name)) return { status: 'failed', message: INVALID_NAME(name) };

  const folder = agentFolder(name);
  const branch = branchName(config, name);

  if (existsSync(folder)) return { status: 'skipped', message: `${name}: a pasta ja existe, pulando` };

  try {
    // Valida antes de clonar: assim nao sobra pasta pela metade se o nome estiver ocupado
    const problem = checkBranchIsFree(config, branch);
    if (problem) return { status: 'failed', message: `${name}: ${problem}` };

    git(['clone', '--branch', config.base, config.repo, folder], undefined, stdio);
    git(['checkout', '-b', branch], folder, stdio);
    return { status: 'created', message: `${name}: pronto em ${folder}, branch ${branch}`, folder, branch };
  } catch {
    // Nao deixa clone quebrado para tras, senao o proximo "create" pularia a pasta
    rmSync(folder, { recursive: true, force: true });
    return { status: 'failed', message: `${name}: o git falhou, veja a mensagem acima` };
  }
}

// ---------- abrir: chat com o agente ----------

// Caminho com barras normais, que funciona no Windows e no Linux
function toPosix(path) {
  return resolve(path).replaceAll('\\', '/');
}

// Cria (ou continua) o arquivo de log do agente e devolve o caminho dele
export function startLog(name, task) {
  mkdirSync(LOGS_FOLDER, { recursive: true });
  const logFile = join(LOGS_FOLDER, `${name}.log`);
  const time = new Date().toLocaleString('pt-BR');
  appendFileSync(logFile, `\n===== ${time} | ${name}: ${task} =====\n`);
  return logFile;
}

// Configuracao extra do Claude Code: roda o log-hook.js a cada evento
export function logSettings(logFile) {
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

export function buildPrompt(config, name, task) {
  return `Voce esta na branch ${branchName(config, name)}, em um clone so seu deste repositorio.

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
    throw new OrchestratorError(`Jira: ${error.message}`);
  }
}

// Valida o pedido de "open" e resolve a tarefa (texto direto ou buscada no Jira).
// rest sao os argumentos depois do nome: a descricao em texto ou --jira=<url>.
export async function resolveTask(name, rest) {
  const jiraArg = rest.find((arg) => arg.startsWith('--jira='));
  const text = rest.find((arg) => !arg.startsWith('--'));

  requireName(name);
  if (jiraArg && text) throw new OrchestratorError('Use a descricao em texto ou --jira, nao os dois.', { usage: true });
  if (!jiraArg && !text) throw new OrchestratorError('Informe a descricao em texto ou --jira=<url>.', { usage: true });

  const folder = agentFolder(name);
  requireFolder(name, folder);

  // Busca no Jira antes de abrir o log, para um erro nao deixar cabecalho solto
  const { task, label } = jiraArg
    ? await taskFromJira(jiraArg.slice('--jira='.length))
    : { task: text, label: text };

  return { name, folder, task, label };
}

// Argumentos para iniciar o "claude" na pasta do agente, com o log ligado
export function claudeArgs(config, { name, task }, logFile) {
  return ['--settings', logSettings(logFile), buildPrompt(config, name, task)];
}

// ---------- pr: abrir o PR/MR ----------

// Devolve o motivo de nao poder abrir o PR, ou null se esta tudo certo
function checkReadyForPr(config, folder, branch) {
  const current = gitOutput(['branch', '--show-current'], folder);
  if (current !== branch) return `a branch atual e "${current}", esperava "${branch}"`;

  if (gitOutput(['status', '--porcelain'], folder)) {
    return 'ha mudancas sem commit. Peca ao agente para commitar (ou descarte) antes';
  }

  const ahead = Number(gitOutput(['rev-list', '--count', `origin/${config.base}..HEAD`], folder));
  if (ahead === 0) return `nao ha commits a frente de origin/${config.base}`;

  return null;
}

export function openPr(config, name, { stdio = 'inherit' } = {}) {
  requireName(name);

  const folder = agentFolder(name);
  const branch = branchName(config, name);
  requireFolder(name, folder);

  try {
    // Atualiza o que o clone sabe do remoto (ex: PR ja mergeado) antes de validar
    git(['fetch', 'origin'], folder, stdio);

    const problem = checkReadyForPr(config, folder, branch);
    if (problem) throw new OrchestratorError(`${name}: ${problem}`);

    git(['push', '-u', 'origin', branch], folder, stdio);
    config.provider.createReview({ folder, branch, base: config.base });
  } catch (error) {
    if (error instanceof OrchestratorError) throw error;
    if (error.friendly) throw new OrchestratorError(error.message);
    throw new OrchestratorError(`${name}: falhou ao abrir o ${config.provider.reviewName}, veja a mensagem acima`);
  }
}

// ---------- clean: depois do merge ----------

// Estado do PR/MR da branch: "MERGED", "OPEN", "CLOSED", ou null se nao existe
export function reviewState(config, folder, branch) {
  try {
    return config.provider.reviewState({ folder, branch });
  } catch (error) {
    throw new OrchestratorError(
      error.friendly ? error.message : `Falhou ao consultar o ${config.provider.reviewName}: ${error.message}`,
    );
  }
}

// confirm(name) devolve true se o usuario confirmou apagar trabalho nao mergeado.
// info(texto) recebe os avisos de andamento (ex: console.log).
export async function cleanAgent(
  config,
  name,
  { force = false, logs = false, confirm = async () => false, info = () => {}, stdio = 'inherit' } = {},
) {
  requireName(name);

  const folder = agentFolder(name);
  const branch = branchName(config, name);
  const reviewName = config.provider.reviewName;

  if (!existsSync(folder)) throw new OrchestratorError(`A pasta ${folder} nao existe, nada a limpar.`);

  const state = reviewState(config, folder, branch);
  info(`${name}: estado do ${reviewName} = ${state ?? `sem ${reviewName}`}`);

  if (state !== 'MERGED') {
    if (!force) {
      throw new OrchestratorError(
        `O ${reviewName} ainda nao foi mergeado, nao vou apagar. Use --force para apagar mesmo assim.`,
      );
    }
    if (!(await confirm(name))) throw new OrchestratorError('Confirmacao errada, cancelado.');
  } else if (gitOutput(['status', '--porcelain'], folder)) {
    throw new OrchestratorError(
      `${name}: o ${reviewName} foi mergeado, mas ha mudancas sem commit na pasta. Confira antes de apagar.`,
    );
  }

  try {
    // Branch remota: se o GitHub ja apagou no merge, so avisa
    if (gitOutput(['ls-remote', '--heads', 'origin', branch], folder)) {
      git(['push', 'origin', '--delete', branch], folder, stdio);
    } else {
      info(`${name}: a branch ${branch} ja nao existe no remoto`);
    }
  } catch {
    throw new OrchestratorError(`${name}: falhou ao apagar a branch remota, a pasta foi mantida`);
  }

  // force: no Windows os arquivos dentro de .git sao somente leitura
  rmSync(folder, { recursive: true, force: true });
  info(`${name}: pasta ${folder} apagada`);

  if (logs) {
    rmSync(join(LOGS_FOLDER, `${name}.log`), { force: true });
    info(`${name}: log apagado`);
  }
}

// ---------- consulta: o que os agentes estao fazendo (so leitura) ----------
// Usado pelo dashboard. Nada aqui altera pastas, branches ou logs.

const execFileAsync = promisify(execFile);

async function gitOutputAsync(gitArgs, folder) {
  const { stdout } = await execFileAsync('git', gitArgs, { cwd: folder, encoding: 'utf8' });
  return stdout.trim();
}

export function logPath(name) {
  return join(LOGS_FOLDER, `${name}.log`);
}

// Nomes das pastas dentro de agents/, em ordem alfabetica
export function listAgentNames() {
  if (!existsSync(AGENTS_FOLDER)) return [];
  return readdirSync(AGENTS_FOLDER, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isValidName(entry.name))
    .map((entry) => entry.name)
    .sort();
}

// Situacao do clone: branch, quantos arquivos com mudanca sem commit e quantos
// commits a frente da base. Campos que o git nao conseguiu responder ficam null.
export async function agentStatus(config, name) {
  const folder = agentFolder(name);
  const status = { name, folder, expectedBranch: branchName(config, name), branch: null, dirty: null, ahead: null };

  try {
    status.branch = await gitOutputAsync(['branch', '--show-current'], folder);
    const changes = await gitOutputAsync(['status', '--porcelain'], folder);
    status.dirty = changes ? changes.split('\n').length : 0;
  } catch {
    return status; // pasta que nao e um clone valido
  }

  try {
    status.ahead = Number(await gitOutputAsync(['rev-list', '--count', `origin/${config.base}..HEAD`], folder));
  } catch {
    // clone sem origin/<base>: segue sem essa informacao
  }
  return status;
}

// Le o intervalo de bytes [start, end) de um arquivo. Devolve bytes (Buffer) e nao texto,
// porque um caractere acentuado cortado no meio mudaria o tamanho ao virar texto.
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

// Resumo do log de um agente: quando mexeu pela ultima vez e qual foi o ultimo evento
// registrado pelo log-hook.js (PROMPT, TOOL ou STOP). Sem log, tudo null.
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
