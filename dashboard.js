// The dashboard's HTTP side: pages, the read API, the live log and chat streams, and the
// actions (start an agent, send a message, answer a permission, stop).
// createDashboard() only builds the server; server.js listens and prints the banner.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as actions from './actions.js';
import { SessionError, createSessionManager } from './agent-session.js';
import { MASTER_NAME, createMaster } from './master.js';
import * as orchestrator from './orchestrator.js';
import * as setup from './setup.js';

const HOST = '127.0.0.1'; // only this computer can reach the dashboard
const PUBLIC_FOLDER = fileURLToPath(new URL('./public/', import.meta.url));
const TAIL_BYTES = 64 * 1024; // how much of the end of the log the page receives when a tab opens
const POLL_MS = 500;
const HEARTBEAT_MS = 15000;
const REVIEW_CACHE_MS = 30000;
const WORKING_WINDOW_MS = 5 * 60 * 1000; // with no signal for this long, it stops counting as "working"
const MAX_BODY_BYTES = 256 * 1024;
const MAX_TEXT_CHARS = 20000; // longest task or message accepted
const COOKIE_NAME = 'orchestrator_session';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// Only these files are served from public/: no building a path from the URL
const PUBLIC_ASSETS = [
  'agent-actions.js',
  'agent.css',
  'api.js',
  'app.js',
  'base.css',
  'buttons.css',
  'chat.css',
  'chat.js',
  'check-row.js',
  'checks-card.js',
  'chips.js',
  'choice.css',
  'choice.js',
  'command.js',
  'dialog.css',
  'dialog.js',
  'dom.js',
  'favicon.png',
  'flag-br.svg',
  'flag-es.svg',
  'flag-us.svg',
  'help.css',
  'help.js',
  'i18n.js',
  'icon-check.svg',
  'icon-copy.svg',
  'icon-github.svg',
  'icon-gitlab.svg',
  'layout.css',
  'locale-es.js',
  'locale-pt.js',
  'log.js',
  'logo.png',
  'messages.js',
  'notify.js',
  'panel.js',
  'repo-access.js',
  'scroll.js',
  'select.css',
  'select.js',
  'setup-fields.js',
  'setup-text.js',
  'setup.css',
  'setup.js',
  'state.js',
  'tabs.js',
  'terminal.js',
  'text.js',
  'toasts.css',
  'tokens.css',
  'wordmark.png',
];

const STATIC_FILES = Object.fromEntries([['/', 'index.html'], ...PUBLIC_ASSETS.map((file) => [`/${file}`, file])]);

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
};

// A problem with the request itself, answered with this status and message
class RequestError extends Error {
  // extra: more fields for the answer (a "code" the page can act on, the "details" git printed)
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// What the first-run setup uses. Replaceable, so tests do not need real tools.
const REAL_SETUP_TOOLS = {
  runChecks: setup.runChecks,
  testRepo: setup.testRepo,
  testClaude: setup.testClaude,
  writeEnvFile: setup.writeEnvFile,
  // Reads the .env file that was just written
  loadConfig() {
    process.loadEnvFile(setup.envFilePath());
    return orchestrator.loadConfig();
  },
};

// config is null on a first run (no .env yet): the dashboard then only offers the setup, and
// turns into the normal dashboard as soon as the setup is saved.
export function createDashboard({
  config: initialConfig,
  port,
  queryFn,
  setupTools = REAL_SETUP_TOOLS,
  runSlowAction = actions.runSlowAction,
}) {
  let config = null;
  let sessions = null;
  let master = null;
  let saving = false;
  const busy = new Map(); // agent name -> the slow action running for it (create, pr, clean)

  function activate(newConfig) {
    config = newConfig;
    sessions = createSessionManager({ config, queryFn });
    master = createMaster({ config, queryFn, claudeBin: config.claudeBin, ops: masterOperations });
  }

  // ---------- security ----------
  //
  // Anyone who can make this server do something can make an agent run commands on this
  // computer, so every request is checked:
  //  - Host must be the name the dashboard is reached by (blocks "DNS rebinding": a site
  //    pointing its own domain at 127.0.0.1).
  //  - /api needs the session cookie. It is random for each run of the server, only handed
  //    out with the page itself, and SameSite=Strict, so other sites cannot use it.
  //  - Actions (POST) also need an Origin from the dashboard itself and a JSON body.
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const sessionToken = randomBytes(32).toString('hex');

  function hasValidCookie(req) {
    const header = req.headers.cookie ?? '';
    const value = header
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${COOKIE_NAME}=`))
      ?.slice(COOKIE_NAME.length + 1);
    if (!value || value.length !== sessionToken.length) return false;
    return timingSafeEqual(Buffer.from(value), Buffer.from(sessionToken));
  }

  // ---------- responses ----------

  function sendJson(res, status, body, extraHeaders = {}) {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
    res.end(JSON.stringify(body));
  }

  function sendError(res, status, message, extra = {}) {
    sendJson(res, status, { error: message, ...extra });
  }

  async function sendStatic(res, pathname) {
    const file = STATIC_FILES[pathname];
    if (!file) return sendError(res, 404, 'Not found');
    try {
      const content = await readFile(join(PUBLIC_FOLDER, file));
      const headers = { ...SECURITY_HEADERS, 'Content-Type': CONTENT_TYPES[extname(file)] };
      // The session cookie travels with the page and nothing else
      if (file === 'index.html') headers['Set-Cookie'] = `${COOKIE_NAME}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`;
      res.writeHead(200, headers);
      res.end(content);
    } catch {
      sendError(res, 500, `Could not read public/${file}`);
    }
  }

  async function readJson(req) {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      throw new RequestError(415, 'Send JSON (Content-Type: application/json)');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new RequestError(413, 'The request is too large');
      chunks.push(chunk);
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
      return body;
    } catch {
      throw new RequestError(400, 'The body is not valid JSON');
    }
  }

  function textField(body, field) {
    const value = body[field];
    if (typeof value !== 'string' || !value.trim()) throw new RequestError(400, `"${field}" is required`);
    if (value.length > MAX_TEXT_CHARS) throw new RequestError(400, `"${field}" is too long`);
    return value.trim();
  }

  // ---------- read API ----------

  // "working": the last signal was a prompt or a tool, and it is recent.
  // "waiting": the agent finished its response and is waiting for you.
  function deriveLogState({ lastEvent, lastActivity }) {
    if (!lastEvent) return 'idle';
    if (lastEvent === 'STOP') return 'waiting';
    const recent = Date.now() - new Date(lastActivity).getTime() < WORKING_WINDOW_MS;
    return recent ? 'working' : 'idle';
  }

  // An agent run from the dashboard reports its own state; one run from the terminal is read from its log
  function chatToDotState(chatState) {
    if (chatState === 'working') return 'working';
    if (chatState === 'needs_permission' || chatState === 'waiting') return 'waiting';
    return 'idle';
  }

  async function listAgents() {
    const names = orchestrator.listAgentNames();
    return Promise.all(
      names.map(async (name) => {
        const info = orchestrator.logInfo(name);
        const session = sessions.get(name);
        return {
          ...(await orchestrator.agentStatus(config, name)),
          ...info,
          chat: session ? { state: session.state } : null,
          state: session ? chatToDotState(session.state) : deriveLogState(info),
        };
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

  // ---------- streams (Server-Sent Events) ----------

  function openStream(res) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      Connection: 'keep-alive',
    });
    return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  // The hook log of an agent, followed live
  function streamLog(req, res, name) {
    const file = orchestrator.logPath(name);
    const send = openStream(res);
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

  // The conversation of an agent started from the dashboard: what happened so far, then live
  function streamChat(req, res, session) {
    const send = openStream(res);
    send('init', session.snapshot());

    const onEvent = (event) => send('event', event);
    const onState = (state) => send('state', state);
    session.on('event', onEvent);
    session.on('state', onState);

    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    req.on('close', () => {
      clearInterval(heartbeat);
      session.off('event', onEvent);
      session.off('state', onState);
    });
  }

  // ---------- actions ----------

  // Creating, opening a PR and cleaning run git and gh for a while, so they run in their own
  // process (see actions-runner.js). One at a time per agent.
  async function runSlow(action, name, options) {
    if (busy.has(name)) throw new RequestError(409, `${name}: ${busy.get(name)} is already running`, { code: 'busy' });
    busy.set(name, action);
    try {
      const result = await runSlowAction(action, name, options);
      if (result.status === 'ok') return result;
      const status = result.code === 'exists' || result.code === 'not_merged' ? 409 : 422;
      throw new RequestError(status, result.message, { code: result.code, details: result.details });
    } finally {
      busy.delete(name);
      reviewCache.delete(name); // the PR/MR state may have just changed
    }
  }

  async function createAgent(name) {
    if (orchestrator.listAgentNames().includes(name)) {
      throw new RequestError(409, `${name}: the agent already exists`, { code: 'exists' });
    }
    const result = await runSlow('create', name);
    return { name, message: result.message };
  }

  // What the master agent can do: the same operations the page offers, with the same checks
  function requireAgent(name) {
    if (!orchestrator.isValidName(name) || !orchestrator.listAgentNames().includes(name)) {
      throw new RequestError(404, `${name}: there is no such agent`);
    }
  }

  const masterOperations = {
    async listAgents() {
      const agents = await listAgents();
      return agents.map((agent) => ({ ...agent, review: reviewCache.get(agent.name)?.value ?? null }));
    },
    async createAgent(name) {
      if (!orchestrator.isValidName(name)) throw new RequestError(400, `${name}: invalid name, use letters, numbers, - and _`, { code: 'invalid_name' });
      return createAgent(name);
    },
    startAgent(name, task) {
      requireAgent(name);
      return sessions.start(name, task);
    },
    sendToAgent(name, text) {
      requireAgent(name);
      const session = sessions.get(name);
      if (!session) throw new RequestError(404, `${name}: the agent was not started from the dashboard`);
      session.send(text);
    },
    conversation(name, last) {
      requireAgent(name);
      const events = sessions.get(name)?.events ?? [];
      return events
        .filter((event) => event.type === 'user' || event.type === 'assistant_text')
        .map((event) => ({ role: event.type === 'user' ? 'user' : 'agent', text: event.text }))
        .slice(-last);
    },
    async openPr(name) {
      requireAgent(name);
      const result = await runSlow('pr', name);
      return { message: result.message, url: result.url };
    },
    async cleanAgent(name) {
      requireAgent(name);
      if (sessions.get(name)?.isActive) throw new RequestError(409, `${name}: stop the agent before cleaning it up`, { code: 'running' });
      return runSlow('clean', name, { force: false });
    },
  };

  async function runAction(action, name, body) {
    if (action === 'start') {
      const session = sessions.start(name, textField(body, 'task'));
      return { state: session.state };
    }

    // These two do not need a conversation: the agent may never have been started from here
    if (action === 'pr') {
      const result = await runSlow('pr', name);
      return { message: result.message, url: result.url ?? null };
    }
    if (action === 'clean') {
      if (sessions.get(name)?.isActive) {
        throw new RequestError(409, `${name}: stop the agent before cleaning it up`, { code: 'running' });
      }
      const force = body.force === true;
      // Deleting unmerged work: the page asks the person to type the name, and the server checks it too
      if (force && body.confirmName !== name) {
        throw new RequestError(400, 'Type the name of the agent to confirm', { code: 'confirm_name' });
      }
      const result = await runSlow('clean', name, { force, logs: body.logs === true });
      return { message: result.message };
    }

    const session = sessions.get(name);
    if (!session) throw new RequestError(404, `${name}: the agent was not started from the dashboard`);
    return runSessionAction(session, action, body);
  }

  async function runSessionAction(session, action, body) {
    switch (action) {
      case 'message':
        session.send(textField(body, 'text'));
        return { state: session.state };
      case 'permission': {
        const decision = body.decision;
        if (!['allow', 'allow_always', 'deny'].includes(decision)) throw new RequestError(400, '"decision" must be "allow", "allow_always" or "deny"');
        const message = typeof body.message === 'string' ? body.message.slice(0, 500) : undefined;
        if (!session.resolvePermission(textField(body, 'permissionId'), decision, message)) {
          throw new RequestError(409, 'That request was already answered or no longer exists');
        }
        return { state: session.state };
      }
      case 'interrupt':
        await session.interrupt();
        return { state: session.state };
      case 'stop':
        session.stop();
        return { state: session.state };
      default:
        throw new RequestError(404, 'Not found');
    }
  }

  // The master agent is a conversation like the others, started by its first message
  async function runMasterAction(action, body) {
    if (action === 'start') return { state: master.start(textField(body, 'task')).state };
    const session = master.get();
    if (!session) throw new RequestError(404, 'The master agent was not started yet');
    return runSessionAction(session, action, body);
  }

  if (initialConfig) activate(initialConfig);

  // ---------- routes ----------

  const AGENT_ROUTE = /^\/api\/agents\/([^/]+)\/([a-z]+)$/;
  const GET_ROUTES = new Set(['review', 'log', 'chat']);
  const POST_ROUTES = new Set(['start', 'message', 'permission', 'interrupt', 'stop', 'pr', 'clean']);

  // ---------- first-run setup ----------

  async function handleSetup(req, res, pathname, searchParams) {
    if (pathname === '/api/setup' && req.method === 'GET') {
      return sendJson(res, 200, { needed: !config, defaults: setup.DEFAULTS });
    }
    if (config) return sendError(res, 409, 'Already set up. Edit the .env file by hand to change settings.');

    if (pathname === '/api/setup/checks' && req.method === 'GET') {
      const checks = await setupTools.runChecks({
        provider: searchParams.get('provider') ?? setup.DEFAULTS.provider,
        gitlabHost: searchParams.get('gitlabHost') || undefined,
        claudeBin: searchParams.get('claudeBin') || undefined,
      });
      return sendJson(res, 200, { checks });
    }

    if (req.method === 'POST' && (pathname === '/api/setup/test' || pathname === '/api/setup/save')) {
      if (!allowedOrigins.has(req.headers.origin)) return sendError(res, 403, 'Origin not allowed');
      const settings = setup.validateSettings(await readJson(req));
      const access = { repo: settings.REPO_URL, base: settings.BRANCH_BASE };

      // The Claude Code file, when one was chosen, has to start before anything is saved
      const claude = settings.CLAUDE_BIN ? await setupTools.testClaude(settings.CLAUDE_BIN) : null;

      if (pathname === '/api/setup/test') {
        if (claude && !claude.ok) return sendJson(res, 200, claude);
        const repo = await setupTools.testRepo(access);
        return sendJson(res, 200, claude && repo.ok ? { ...repo, message: `${claude.message} · ${repo.message}`, parts: [claude, repo] } : repo);
      }

      // Saving checks the access again itself: it does not take the browser's word for it
      if (saving) return sendError(res, 409, 'The setup is already being saved');
      saving = true;
      try {
        if (claude && !claude.ok) return sendJson(res, 422, { error: claude.message, code: claude.code, params: claude.params });
        const result = await setupTools.testRepo(access);
        if (!result.ok) return sendJson(res, 422, { error: result.message, code: result.code, params: result.params });
        setupTools.writeEnvFile(settings);
        activate(setupTools.loadConfig());
      } finally {
        saving = false;
      }
      return sendJson(res, 200, { ok: true });
    }

    return sendError(res, 404, 'Not found');
  }

  async function handle(req, res) {
    if (!allowedHosts.has(req.headers.host)) return sendError(res, 403, 'Host not allowed');
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return sendError(res, 405, 'Method not allowed');

    const { pathname, searchParams } = new URL(req.url, `http://${HOST}:${port}`);

    if (!pathname.startsWith('/api/')) {
      if (req.method === 'POST') return sendError(res, 405, 'Method not allowed');
      return sendStatic(res, pathname);
    }

    if (!hasValidCookie(req)) return sendError(res, 401, 'Open the dashboard page first');

    if (pathname === '/api/setup' || pathname.startsWith('/api/setup/')) return handleSetup(req, res, pathname, searchParams);
    // Until the setup is saved there are no agents to talk about
    if (!config) return sendJson(res, 409, { error: 'Setup required', setup: true });

    if (pathname === '/api/agents') {
      if (req.method === 'POST') {
        if (!allowedOrigins.has(req.headers.origin)) return sendError(res, 403, 'Origin not allowed');
        const name = textField(await readJson(req), 'name');
        if (!orchestrator.isValidName(name)) throw new RequestError(400, `${name}: invalid name, use letters, numbers, - and _`, { code: 'invalid_name' });
        return sendJson(res, 200, await createAgent(name));
      }
      return sendJson(res, 200, {
        agents: await listAgents(),
        reviewName: config.provider.reviewName,
        branchPrefix: config.workPrefix,
        master: master.get() ? { state: master.get().state } : null,
      });
    }

    const route = pathname.match(AGENT_ROUTE);
    if (!route) return sendError(res, 404, 'Not found');
    const name = decodeURIComponent(route[1]);
    const action = route[2];

    if (name === MASTER_NAME) {
      if (req.method === 'POST') {
        if (!['start', 'message', 'permission', 'interrupt', 'stop'].includes(action)) return sendError(res, 404, 'Not found');
        if (!allowedOrigins.has(req.headers.origin)) return sendError(res, 403, 'Origin not allowed');
        return sendJson(res, 200, await runMasterAction(action, await readJson(req)));
      }
      if (action !== 'chat') return sendError(res, 404, 'Not found');
      if (!master.get()) return sendError(res, 404, 'The master agent was not started yet');
      return streamChat(req, res, master.get());
    }

    // Validate the name and check the agent exists before touching any file
    if (!orchestrator.isValidName(name) || !orchestrator.listAgentNames().includes(name)) {
      return sendError(res, 404, 'Agent not found');
    }

    if (req.method === 'POST') {
      if (!POST_ROUTES.has(action)) return sendError(res, 404, 'Not found');
      if (!allowedOrigins.has(req.headers.origin)) return sendError(res, 403, 'Origin not allowed');
      return sendJson(res, 200, await runAction(action, name, await readJson(req)));
    }

    if (!GET_ROUTES.has(action)) return sendError(res, 404, 'Not found');
    if (action === 'review') return sendJson(res, 200, agentReview(name));
    if (action === 'log') return streamLog(req, res, name);

    const session = sessions.get(name);
    if (!session) return sendError(res, 404, `${name}: the agent was not started from the dashboard`);
    return streamChat(req, res, session);
  }

  function describeError(error) {
    if (error instanceof RequestError) return { status: error.status, message: error.message, extra: error.extra };
    if (error instanceof orchestrator.OrchestratorError) return { status: 400, message: error.message, extra: error.code ? { code: error.code, ...(error.params && { params: error.params }) } : {} };
    if (error instanceof SessionError) return { status: 409, message: error.message, extra: {} };
    return null;
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      const known = describeError(error);
      if (known && !res.headersSent) return sendError(res, known.status, known.message, known.extra);
      console.error(error);
      if (!res.headersSent) sendError(res, 500, 'Internal error');
      else res.end();
    });
  });

  return {
    server,
    get sessions() {
      return sessions;
    },
    get master() {
      return master;
    },
    // Ends every running agent, so no Claude process is left behind
    stopAll() {
      sessions?.stopAll();
      master?.stop();
      actions.stopRunningActions();
    },
    // Stops every agent and the server
    close() {
      sessions?.stopAll();
      master?.stop();
      actions.stopRunningActions();
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
