// The dashboard's HTTP side: it checks every request, and sends each one to the page, the setup,
// the live streams or an action. createDashboard() only builds the server; server.js listens and
// prints the banner.
import { createServer } from 'node:http';
import { SessionError } from '../agents/agent-session.js';
import { MASTER_NAME } from '../agents/master.js';
import { commitDiff, fileDiff, gitOverview } from '../core/git-view.js';
import * as orchestrator from '../core/orchestrator.js';
import * as actions from './actions.js';
import { HOST, MAX_UPLOAD_BYTES, RequestError, readJson, sendError, sendJson, textField } from './http.js';
import { createGuard } from './security.js';
import { REAL_SETUP_TOOLS, createSetupRoutes } from './setup-routes.js';
import { sendStatic } from './static-files.js';
import { streamChat, streamLog } from './streams.js';
import { createWorkspace } from './workspace.js';

const AGENT_ROUTE = /^\/api\/agents\/([^/]+)\/([a-z]+)$/;
const GET_ROUTES = new Set(['review', 'log', 'chat', 'git', 'diff']);
const UPLOAD_ROUTES = new Set(['start', 'message']);
const bodyLimit = (action) => (UPLOAD_ROUTES.has(action) ? MAX_UPLOAD_BYTES : undefined);
const POST_ROUTES = new Set(['start', 'message', 'permission', 'interrupt', 'stop', 'reset', 'pr', 'clean']);
const MASTER_POST_ROUTES = new Set(['start', 'message', 'permission', 'interrupt', 'stop', 'reset']);

// config is null on a first run (no .env yet): the dashboard then only offers the setup, and
// turns into the normal dashboard as soon as the setup is saved.
// stateFolder: where what must survive a restart is kept (none: nothing is saved)
export function createDashboard({
  config: initialConfig,
  port,
  queryFn,
  stateFolder = null,
  setupTools = REAL_SETUP_TOOLS,
  runSlowAction = actions.runSlowAction,
}) {
  let workspace = null;
  const guard = createGuard(port);

  const activate = (config) => {
    workspace = createWorkspace({ config, queryFn, runSlowAction, stateFolder });
  };
  if (initialConfig) activate(initialConfig);

  const handleSetup = createSetupRoutes({ setupTools, guard, isConfigured: () => workspace !== null, onSaved: activate });

  function requireOrigin(req) {
    if (!guard.allowsOrigin(req)) throw new RequestError(403, 'Origin not allowed');
  }

  async function handleMaster(req, res, action) {
    const { master } = workspace;
    if (req.method === 'POST') {
      if (!MASTER_POST_ROUTES.has(action)) return sendError(res, 404, 'Not found');
      requireOrigin(req);
      return sendJson(res, 200, await workspace.runMasterAction(action, await readJson(req, bodyLimit(action))));
    }
    if (action !== 'chat') return sendError(res, 404, 'Not found');
    if (!master.get()) return sendError(res, 404, 'The main agent was not started yet', { code: 'masterNotStarted' });
    return streamChat(req, res, master.get());
  }

  async function handleAgent(req, res, name, action, query) {
    // Validate the name and check the agent exists before touching any file
    if (!orchestrator.isValidName(name) || !orchestrator.listAgentNames().includes(name)) {
      return sendError(res, 404, 'Agent not found', { code: 'agentMissing', params: { name } });
    }

    if (req.method === 'POST') {
      if (!POST_ROUTES.has(action)) return sendError(res, 404, 'Not found');
      requireOrigin(req);
      return sendJson(res, 200, await workspace.runAction(action, name, await readJson(req, bodyLimit(action))));
    }

    if (!GET_ROUTES.has(action)) return sendError(res, 404, 'Not found');
    if (action === 'review') return sendJson(res, 200, workspace.agentList.review(name));
    if (action === 'log') return streamLog(req, res, name);
    if (action === 'git') return sendJson(res, 200, await gitOverview(workspace.config, name));
    if (action === 'diff') {
      const commit = query.get('commit');
      const diff = commit ? await commitDiff(workspace.config, name, commit) : await fileDiff(name, query.get('file'));
      return diff ? sendJson(res, 200, diff) : sendError(res, 404, 'That change is no longer there', { code: 'changeGone' });
    }

    const session = workspace.sessions.get(name);
    if (!session) return sendError(res, 404, `${name}: the agent was not started from the dashboard`, { code: 'notStarted', params: { name } });
    return streamChat(req, res, session);
  }

  async function handle(req, res) {
    if (!guard.allowsHost(req)) return sendError(res, 403, 'Host not allowed');
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return sendError(res, 405, 'Method not allowed');

    const { pathname, searchParams } = new URL(req.url, `http://${HOST}:${port}`);

    if (!pathname.startsWith('/api/')) {
      if (req.method === 'POST') return sendError(res, 405, 'Method not allowed');
      return sendStatic(res, pathname, guard.cookieHeader());
    }

    if (!guard.hasValidCookie(req)) return sendError(res, 401, 'Open the dashboard page first');

    if (pathname === '/api/setup' || pathname.startsWith('/api/setup/')) return handleSetup(req, res, pathname, searchParams);
    // Until the setup is saved there are no agents to talk about
    if (!workspace) return sendJson(res, 409, { error: 'Setup required', setup: true });

    if (pathname === '/api/agents') {
      if (req.method === 'POST') {
        requireOrigin(req);
        const body = await readJson(req, MAX_UPLOAD_BYTES);
        if (body.task !== undefined) return sendJson(res, 200, await workspace.createFromTask(body));
        return sendJson(res, 200, await workspace.createAgent(textField(body, 'name')));
      }
      const { config, master } = workspace;
      return sendJson(res, 200, {
        agents: await workspace.agentList.list(),
        reviewName: config.provider.reviewName,
        branchPrefix: config.workPrefix,
        master: master.get() ? { state: master.get().state } : null,
      });
    }

    const route = pathname.match(AGENT_ROUTE);
    if (!route) return sendError(res, 404, 'Not found');
    const name = decodeURIComponent(route[1]);

    if (name === MASTER_NAME) return handleMaster(req, res, route[2]);
    return handleAgent(req, res, name, route[2], searchParams);
  }

  // What each kind of known problem turns into: its status, the message, and the code the page can say in its language
  function describeError(error) {
    if (error instanceof RequestError) return { status: error.status, message: error.message, extra: error.extra };
    if (error instanceof orchestrator.OrchestratorError) return { status: 400, message: error.message, extra: codeOf(error) };
    if (error instanceof SessionError) return { status: 409, message: error.message, extra: codeOf(error) };
    return null;
  }

  function codeOf({ code, params }) {
    return code ? { code, ...(params && { params }) } : {};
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

  // Ends every running agent, so no Claude process is left behind
  const stopAll = () => {
    workspace?.stopAll();
    actions.stopRunningActions();
  };

  return {
    server,
    get sessions() {
      return workspace?.sessions ?? null;
    },
    get master() {
      return workspace?.master ?? null;
    },
    stopAll,
    // Stops every agent and the server
    close() {
      stopAll();
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
