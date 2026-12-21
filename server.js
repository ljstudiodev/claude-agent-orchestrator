// Dashboard local: mostra os agentes em abas, com o log ao vivo.
// Uso: npm run dashboard   (ou: npm run dev, que reinicia ao editar o codigo do servidor)
//
// Somente leitura: nao cria, nao altera e nao apaga nada. Sem dependencias.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import * as orchestrator from './orchestrator.js';
import { bold, cyan, dim, green, link, printError, row } from './terminal.js';

try {
  process.loadEnvFile();
} catch {
  printError('Nao achei o arquivo .env', 'Copie o .env.example para .env e preencha o REPO_URL.');
  process.exit(1);
}

let config;
try {
  config = orchestrator.loadConfig();
} catch (error) {
  printError(error.message, 'Confira o arquivo .env.');
  process.exit(1);
}

const HOST = '127.0.0.1'; // so este computador enxerga o dashboard
const PORT = Number(process.env.DASHBOARD_PORT) || 3210;
const PUBLIC_FOLDER = fileURLToPath(new URL('./public/', import.meta.url));
const TAIL_BYTES = 64 * 1024; // quanto do final do log a pagina recebe ao abrir uma aba
const POLL_MS = 500;
const HEARTBEAT_MS = 15000;
const REVIEW_CACHE_MS = 30000;
const WORKING_WINDOW_MS = 5 * 60 * 1000; // sem sinal por esse tempo, deixa de contar como "trabalhando"

// ---------- seguranca ----------

// Aceita so o nome pelo qual o proprio dashboard e acessado. Isso barra o "DNS rebinding":
// um site qualquer apontando o proprio dominio para 127.0.0.1 para ler o dashboard.
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
};

// ---------- respostas ----------

function sendJson(res, status, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// So serve estes arquivos da pasta public/: nada de montar caminho a partir da URL
const STATIC_FILES = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };

async function sendStatic(res, pathname) {
  const file = STATIC_FILES[pathname];
  if (!file) return sendError(res, 404, 'Nao encontrado');
  try {
    const content = await readFile(join(PUBLIC_FOLDER, file));
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': CONTENT_TYPES[extname(file)] });
    res.end(content);
  } catch {
    sendError(res, 500, `Nao consegui ler public/${file}`);
  }
}

// ---------- API ----------

// "trabalhando": o ultimo sinal foi um pedido ou uma ferramenta, e e recente.
// "aguardando": o agente terminou a resposta e espera voce.
function deriveState({ lastEvent, lastActivity }) {
  if (!lastEvent) return 'idle';
  if (lastEvent === 'STOP') return 'waiting';
  const recent = Date.now() - new Date(lastActivity).getTime() < WORKING_WINDOW_MS;
  return recent ? 'working' : 'idle';
}

async function listAgents() {
  const names = orchestrator.listAgentNames();
  return Promise.all(
    names.map(async (name) => {
      const info = orchestrator.logInfo(name);
      return { ...(await orchestrator.agentStatus(config, name)), ...info, state: deriveState(info) };
    }),
  );
}

// O estado do PR/MR vem de uma chamada ao gh/glab (rede), entao fica em cache um tempo
const reviewCache = new Map();

function agentReview(name) {
  const cached = reviewCache.get(name);
  if (cached && Date.now() - cached.at < REVIEW_CACHE_MS) return cached.value;

  const folder = orchestrator.agentFolder(name);
  const branch = orchestrator.branchName(config, name);
  let value;
  try {
    value = { name: config.provider.reviewName, state: orchestrator.reviewState(config, folder, branch) };
  } catch (error) {
    value = { name: config.provider.reviewName, state: null, error: error.message };
  }
  reviewCache.set(name, { at: Date.now(), value });
  return value;
}

// ---------- log ao vivo (Server-Sent Events) ----------

function streamLog(req, res, name) {
  const file = orchestrator.logPath(name);

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    Connection: 'keep-alive',
  });

  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const sizeOf = () => {
    try {
      return statSync(file).size;
    } catch {
      return 0;
    }
  };

  // Le de "from" ate a ultima linha completa. Devolve o texto e a nova posicao,
  // assim uma linha ainda sendo escrita nunca chega pela metade.
  const readCompleteLines = (from, to) => {
    const buffer = orchestrator.readFileRange(file, from, to);
    const lastNewline = buffer.lastIndexOf(0x0a);
    if (lastNewline === -1) return { text: '', position: from };
    return { text: buffer.subarray(0, lastNewline + 1).toString('utf8'), position: from + lastNewline + 1 };
  };

  // Primeiro envio: o final do log, comecando numa linha inteira
  const size = sizeOf();
  let start = Math.max(0, size - TAIL_BYTES);
  if (start > 0) {
    const chunk = orchestrator.readFileRange(file, start, size);
    const firstNewline = chunk.indexOf(0x0a);
    start = firstNewline === -1 ? size : start + firstNewline + 1;
  }
  const initial = readCompleteLines(start, size);
  let position = initial.position;
  send('init', initial.text);

  // Acompanha o arquivo. Polling, porque o fs.watch e instavel no Windows.
  const poll = setInterval(() => {
    try {
      const current = sizeOf();
      if (current < position) {
        // O log foi apagado ou recriado: recomeca do zero
        position = 0;
        send('reset', '');
      }
      if (current > position) {
        const next = readCompleteLines(position, current);
        if (next.text) send('append', next.text);
        position = next.position;
      }
    } catch {
      // arquivo em uso no momento da leitura: tenta de novo no proximo ciclo
    }
  }, POLL_MS);

  // Comentario SSE so para a conexao nao ser considerada ociosa
  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);

  req.on('close', () => {
    clearInterval(poll);
    clearInterval(heartbeat);
  });
}

// ---------- rotas ----------

const AGENT_ROUTE = /^\/api\/agents\/([^/]+)\/(review|log)$/;

async function handle(req, res) {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return sendError(res, 403, 'Host nao permitido');
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'So leitura');

  const { pathname } = new URL(req.url, `http://${HOST}:${PORT}`);

  if (pathname === '/api/agents') {
    return sendJson(res, 200, { agents: await listAgents(), reviewName: config.provider.reviewName });
  }

  const route = pathname.match(AGENT_ROUTE);
  if (route) {
    const name = decodeURIComponent(route[1]);
    // Valida o nome e confere se o agente existe antes de tocar em qualquer arquivo
    if (!orchestrator.isValidName(name) || !orchestrator.listAgentNames().includes(name)) {
      return sendError(res, 404, 'Agente nao encontrado');
    }
    if (route[2] === 'review') return sendJson(res, 200, agentReview(name));
    return streamLog(req, res, name);
  }

  return sendStatic(res, pathname);
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) sendError(res, 500, 'Erro interno');
    else res.end();
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    printError(`A porta ${PORT} ja esta em uso`, 'Feche o outro dashboard ou defina outra porta em DASHBOARD_PORT no .env.');
  } else {
    printError(error.message);
  }
  process.exit(1);
});

// O REPO_URL pode trazer usuario e senha (https://user:token@host/...): nunca vai para a tela
function safeRepoUrl(repoUrl) {
  try {
    const url = new URL(repoUrl);
    url.username = '';
    url.password = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return repoUrl; // formato scp (git@host:grupo/projeto.git): nao carrega senha
  }
}

function printBanner() {
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const url = `http://localhost:${PORT}/`;
  const total = orchestrator.listAgentNames().length;
  const agents = total
    ? `${bold(total)} ${total === 1 ? 'agente' : 'agentes'} em ${dim(`${orchestrator.AGENTS_FOLDER}/`)}`
    : `${dim('nenhum ainda, crie com')} ${cyan('node index.js create <tarefa>')}`;
  const provider = config.providerName === 'gitlab' ? 'GitLab' : 'GitHub';

  console.log();
  console.log(`  ${green('●')} ${bold('Orquestrador de agentes')} ${dim(`v${version}`)}  ${dim('dashboard')}`);
  console.log();
  console.log(row('Local', cyan(link(url))));
  console.log(row('Agentes', agents));
  console.log(row('Repo', safeRepoUrl(config.repo), { icon: dim('➜') }));
  console.log(row('Provedor', `${provider} ${dim(`(${config.provider.reviewName})`)} ${dim('·')} base ${bold(config.base)}`, { icon: dim('➜') }));
  console.log();
  console.log(`  ${dim('Segure Ctrl e clique no link para abrir  ·  Ctrl+C para parar')}`);
  console.log();
}

server.listen(PORT, HOST, printBanner);
