// Everything that exists once the dashboard is configured: the conversations of the agents, the
// main agent, and the actions on them (create, start, message, answer a permission, open the
// PR, clean up). The HTTP layer only decides who may call these and how the answer travels.
import { nameAgent } from '../agents/agent-name.js';
import { parseAttachments } from '../agents/attachments.js';
import { createSessionManager } from '../agents/agent-session.js';
import { createMaster } from '../agents/master.js';
import { createMasterStore } from '../agents/master-store.js';
import * as orchestrator from '../core/orchestrator.js';
import { createAgentList } from './agent-list.js';
import { RequestError, textField } from './http.js';

const PERMISSION_DECISIONS = ['allow', 'allow_always', 'deny'];

// What a person sends: text, attachments, or both
function messageInput(body, field) {
  const files = parseAttachments(body.attachments);
  const text = files && !String(body[field] ?? '').trim() ? '' : textField(body, field);
  return [text, files];
}

// stateFolder: where the main agent's conversation is kept (none: only in memory)
export function createWorkspace({ config, queryFn, runSlowAction, stateFolder = null }) {
  const sessions = createSessionManager({ config, queryFn });
  const agentList = createAgentList({ config, sessions });
  const busy = new Map(); // agent name -> the slow action running for it (create, pr, clean)

  // Creating, opening a PR and cleaning run git and gh for a while, so they run in their own
  // process (see actions-runner.js). One at a time per agent.
  async function runSlow(action, name, options) {
    if (busy.has(name)) {
      throw new RequestError(409, `${name}: ${busy.get(name)} is already running`, { code: 'busy', params: { name, action: busy.get(name) } });
    }
    busy.set(name, action);
    try {
      const result = await runSlowAction(action, name, options);
      if (result.status === 'ok') return result;
      const status = result.code === 'exists' || result.code === 'not_merged' ? 409 : 422;
      throw new RequestError(status, result.message, { code: result.code, params: result.params, details: result.details });
    } finally {
      busy.delete(name);
      agentList.forgetReview(name);
    }
  }

  function requireValidName(name) {
    if (!orchestrator.isValidName(name)) {
      throw new RequestError(400, `${name}: invalid name, use letters, numbers, - and _`, { code: 'invalid_name', params: { name } });
    }
  }

  function requireAgent(name) {
    if (!orchestrator.isValidName(name) || !orchestrator.listAgentNames().includes(name)) {
      throw new RequestError(404, `${name}: there is no such agent`, { code: 'agentMissing', params: { name } });
    }
  }

  function requireStopped(name) {
    if (sessions.get(name)?.isActive) {
      throw new RequestError(409, `${name}: stop the agent before cleaning it up`, { code: 'running', params: { name } });
    }
  }

  async function createAgent(name) {
    requireValidName(name);
    if (orchestrator.listAgentNames().includes(name)) {
      throw new RequestError(409, `${name}: the agent already exists`, { code: 'exists', params: { name } });
    }
    const result = await runSlow('create', name);
    return { name, message: result.message };
  }

  // A new agent from its first message: it gets a name, its own clone, and starts on the task
  async function createFromTask(body) {
    const [task, files] = messageInput(body, 'task');
    const name = await nameAgent(task || files.names.join(' '), { taken: orchestrator.listAgentNames(), queryFn, claudeBin: config.claudeBin });
    await createAgent(name);
    sessions.start(name, task, files);
    return { name };
  }

  // What the main agent can do: the same operations the page offers, with the same checks
  const masterOperations = {
    async listAgents() {
      const agents = await agentList.list();
      return agents.map((agent) => ({ ...agent, review: agentList.lastReview(agent.name) }));
    },
    createAgent,
    startAgent(name, task) {
      requireAgent(name);
      return sessions.start(name, task);
    },
    sendToAgent(name, text) {
      requireAgent(name);
      const session = sessions.get(name);
      if (!session) throw new RequestError(404, `${name}: the agent was not started from the dashboard`, { code: 'notStarted', params: { name } });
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
      requireStopped(name);
      return runSlow('clean', name, { force: false });
    },
  };

  const master = createMaster({
    config,
    queryFn,
    claudeBin: config.claudeBin,
    ops: masterOperations,
    store: stateFolder ? createMasterStore(`${stateFolder}/main-agent.json`) : null,
  });

  // What every conversation (an agent's or the main agent's) can be asked to do
  async function runSessionAction(session, action, body) {
    switch (action) {
      case 'message':
        session.send(...messageInput(body, 'text'));
        return { state: session.state };
      case 'permission': {
        const decision = body.decision;
        if (!PERMISSION_DECISIONS.includes(decision)) {
          throw new RequestError(400, '"decision" must be "allow", "allow_always" or "deny"', { code: 'badDecision' });
        }
        const message = typeof body.message === 'string' ? body.message.slice(0, 500) : undefined;
        if (!session.resolvePermission(textField(body, 'permissionId'), decision, message)) {
          throw new RequestError(409, 'That request was already answered or no longer exists', { code: 'permissionGone' });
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

  return {
    config,
    sessions,
    master,
    agentList,
    createAgent,
    createFromTask,
    requireAgent,

    async runAction(action, name, body) {
      if (action === 'start') {
        const session = sessions.start(name, ...messageInput(body, 'task'));
        return { state: session.state };
      }

      if (action === 'reset') {
        sessions.remove(name);
        return { state: 'idle' };
      }

      // These two do not need a conversation: the agent may never have been started from here
      if (action === 'pr') {
        const result = await runSlow('pr', name);
        return { message: result.message, url: result.url ?? null };
      }
      if (action === 'clean') {
        requireStopped(name);
        const force = body.force === true;
        // Deleting unmerged work: the page asks the person to type the name, and the server checks it too
        if (force && body.confirmName !== name) {
          throw new RequestError(400, 'Type the name of the agent to confirm', { code: 'confirm_name' });
        }
        const result = await runSlow('clean', name, { force, logs: body.logs === true });
        return { message: result.message };
      }

      const session = sessions.get(name);
      if (!session) throw new RequestError(404, `${name}: the agent was not started from the dashboard`, { code: 'notStarted', params: { name } });
      return runSessionAction(session, action, body);
    },

    // The main agent is a conversation like the others: the first message starts it, the next ones
    // go on with it, and one sent after it stopped (or the server restarted) takes it up again
    async runMasterAction(action, body) {
      if (action === 'start' || action === 'message') {
        return { state: master.send(...messageInput(body, action === 'start' ? 'task' : 'text')).state };
      }
      if (action === 'reset') {
        master.reset();
        return { state: 'idle' };
      }
      const session = master.get();
      if (!session) throw new RequestError(404, 'The main agent was not started yet', { code: 'masterNotStarted' });
      return runSessionAction(session, action, body);
    },

    // Ends every running agent, so no Claude process is left behind
    stopAll() {
      sessions.stopAll();
      master.stop();
    },
  };
}
