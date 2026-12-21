// Local dashboard: shows the agents as tabs, with the live log.
// Usage: npm run dashboard   (or: npm run dev, which restarts when the server code changes)
//
// Read-only: it does not create, change or delete anything. No dependencies.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as orchestrator from './orchestrator.js';
import { bold, cyan, dim, green, link, printError, row } from './terminal.js';

try {
  process.loadEnvFile();
} catch {
  printError('Could not find the .env file', 'Copy .env.example to .env and fill in REPO_URL.');
  process.exit(1);
}

let config;
try {
  config = orchestrator.loadConfig();
} catch (error) {
  printError(error.message, 'Check your .env file.');
  process.exit(1);
}

const HOST = '127.0.0.1'; // only this computer can reach the dashboard
const PORT = Number(process.env.DASHBOARD_PORT) || 3210;
const PUBLIC_FOLDER = fileURLToPath(new URL('./public/', import.meta.url));
const TAIL_BYTES = 64 * 1024; // how much of the end of the log the page receives when a tab opens
const POLL_MS = 500;
const HEARTBEAT_MS = 15000;
const REVIEW_CACHE_MS = 30000;
const WORKING_WINDOW_MS = 5 * 60 * 1000; // with no signal for this long, it stops counting as "working"

// ---------- security ----------

// Accepts only the name the dashboard itself is reached by. This blocks "DNS rebinding":
// an arbitrary site pointing its own domain at 127.0.0.1 to read the dashboard.
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
};

// ---------- responses ----------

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

// Only these files are served from public/: no building a path from the URL
const STATIC_FILES = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };

async function sendStatic(res, pathname) {
  const file = STATIC_FILES[pathname];
  if (!file) return sendError(res, 404, 'Not found');
  try {
    const content = await readFile(join(PUBLIC_FOLDER, file));
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': CONTENT_TYPES[extname(file)] });
    res.end(content);
  } catch {
    sendError(res, 500, `Could not read public/${file}`);
  }
}

// ---------- API ----------

// "working": the last signal was a prompt or a tool, and it is recent.
// "waiting": the agent finished its response and is waiting for you.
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

// The PR/MR state comes from a call to gh/glab (network), so it is cached for a while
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

// ---------- live log (Server-Sent Events) ----------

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

  // Reads from "from" up to the last complete line. Returns the text and the new position,
  // so a line that is still being written never arrives cut in half.
  const readCompleteLines = (from, to) => {
    const buffer = orchestrator.readFileRange(file, from, to);
    const lastNewline = buffer.lastIndexOf(0x0a);
    if (lastNewline === -1) return { text: '', position: from };
    return { text: buffer.subarray(0, lastNewline + 1).toString('utf8'), position: from + lastNewline + 1 };
  };

  // First send: the end of the log, starting at a whole line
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

  // Follows the file. Polling, because fs.watch is unreliable on Windows.
  const poll = setInterval(() => {
    try {
      const current = sizeOf();
      if (current < position) {
        // The log was deleted or recreated: start over from zero
        position = 0;
        send('reset', '');
      }
      if (current > position) {
        const next = readCompleteLines(position, current);
        if (next.text) send('append', next.text);
        position = next.position;
      }
    } catch {
      // file in use at the moment of reading: try again on the next cycle
    }
  }, POLL_MS);

  // SSE comment, only so the connection is not considered idle
  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);

  req.on('close', () => {
    clearInterval(poll);
    clearInterval(heartbeat);
  });
}

// ---------- routes ----------

const AGENT_ROUTE = /^\/api\/agents\/([^/]+)\/(review|log)$/;

async function handle(req, res) {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return sendError(res, 403, 'Host not allowed');
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'Read-only');

  const { pathname } = new URL(req.url, `http://${HOST}:${PORT}`);

  if (pathname === '/api/agents') {
    return sendJson(res, 200, { agents: await listAgents(), reviewName: config.provider.reviewName });
  }

  const route = pathname.match(AGENT_ROUTE);
  if (route) {
    const name = decodeURIComponent(route[1]);
    // Validate the name and check the agent exists before touching any file
    if (!orchestrator.isValidName(name) || !orchestrator.listAgentNames().includes(name)) {
      return sendError(res, 404, 'Agent not found');
    }
    if (route[2] === 'review') return sendJson(res, 200, agentReview(name));
    return streamLog(req, res, name);
  }

  return sendStatic(res, pathname);
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) sendError(res, 500, 'Internal error');
    else res.end();
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    printError(`Port ${PORT} is already in use`, 'Close the other dashboard or set another port in DASHBOARD_PORT in the .env file.');
  } else {
    printError(error.message);
  }
  process.exit(1);
});

// REPO_URL may carry a user and password (https://user:token@host/...): it never reaches the screen
function safeRepoUrl(repoUrl) {
  try {
    const url = new URL(repoUrl);
    url.username = '';
    url.password = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return repoUrl; // scp format (git@host:group/project.git): carries no password
  }
}

function printBanner() {
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const url = `http://localhost:${PORT}/`;
  const total = orchestrator.listAgentNames().length;
  const agents = total
    ? `${bold(total)} ${total === 1 ? 'agent' : 'agents'} in ${dim(`${orchestrator.AGENTS_FOLDER}/`)}`
    : `${dim('none yet, create one with')} ${cyan('node index.js create <task>')}`;
  const provider = config.providerName === 'gitlab' ? 'GitLab' : 'GitHub';

  console.log();
  console.log(`  ${green('●')} ${bold('Agent Orchestrator')} ${dim(`v${version}`)}  ${dim('dashboard')}`);
  console.log();
  console.log(row('Local', cyan(link(url))));
  console.log(row('Agents', agents));
  console.log(row('Repo', safeRepoUrl(config.repo), { icon: dim('➜') }));
  console.log(row('Provider', `${provider} ${dim(`(${config.provider.reviewName})`)} ${dim('·')} base ${bold(config.base)}`, { icon: dim('➜') }));
  console.log();
  console.log(`  ${dim('Hold Ctrl and click the link to open it  ·  Ctrl+C to stop')}`);
  console.log();
}

server.listen(PORT, HOST, printBanner);
