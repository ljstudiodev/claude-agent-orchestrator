// The main agent (called "master" in the code): a conversation that manages the other agents for the person. It has no file
// or shell access of its own; its only tools are the operations below, which are the same ones
// the dashboard offers. What publishes or deletes something waits for the person's approval.
//
// No HTTP in here. The dashboard hands in the operations (`ops`), so this can be tested with
// plain functions and a fake query function.
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { AgentSession } from './agent-session.js';

export const MASTER_NAME = 'master';

const SERVER_NAME = 'regent';
const TOOL_PREFIX = `mcp__${SERVER_NAME}__`;
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i;
const LAST_MESSAGES_DEFAULT = 8;
const LAST_MESSAGES_MAX = 30;
const MESSAGE_CLIP = 1500;

const agentName = z.string().regex(NAME_PATTERN).max(60).describe('Agent name: letters, numbers, "-" and "_"');
const text = (value) => ({ content: [{ type: 'text', text: value }] });
const clip = (value, max = MESSAGE_CLIP) => (value.length > max ? `${value.slice(0, max)}…` : value);

function line(agent) {
  const parts = [`${agent.name}: ${agent.chat?.state ?? agent.state}`, `branch ${agent.branch}`];
  if (agent.review?.state) parts.push(`${agent.review.name} ${agent.review.state}`);
  return `- ${parts.join(', ')}`;
}

// Tools that need no approval run at once: reading, and creating or starting an agent (the agent
// itself still asks before it does anything risky, and it can be cleaned up). The others publish
// or delete something, or talk to a running agent, so they show a card the person has to approve.
export function masterTools(ops) {
  return [
    {
      name: 'list_agents',
      description: 'Lists every agent with its state and branch.',
      needsApproval: false,
      schema: {},
      label: () => 'List the agents',
      async run() {
        const agents = await ops.listAgents();
        return agents.length ? agents.map(line).join('\n') : 'There are no agents yet.';
      },
    },
    {
      name: 'read_agent_conversation',
      description: 'Reads the latest messages of an agent that was started from the dashboard, to see what it did or is asking.',
      needsApproval: false,
      schema: { name: agentName, last: z.number().int().min(1).max(LAST_MESSAGES_MAX).optional() },
      label: ({ name }) => `Read the conversation of ${name}`,
      async run({ name, last = LAST_MESSAGES_DEFAULT }) {
        const messages = ops.conversation(name, last);
        if (!messages.length) return `${name} has no conversation from the dashboard.`;
        return messages.map(({ role, text: body }) => `${role}: ${clip(body)}`).join('\n\n');
      },
    },
    {
      name: 'create_agent',
      description:
        'Creates an agent (its own clone and branch) and, when a task is given, starts it on that task. ' +
        'Use a short name taken from the task, like "fix-login" or "add-export".',
      needsApproval: false,
      schema: { name: agentName, task: z.string().min(1).max(20000).optional().describe('What the agent has to do. Leave out to only prepare it.') },
      label: ({ name, task }) => (task ? `Create the agent ${name} and start it` : `Create the agent ${name}`),
      async run({ name, task }) {
        const created = await ops.createAgent(name);
        if (!task) return created.message;
        ops.startAgent(name, task);
        return `${created.message}. It is working on the task now.`;
      },
    },
    {
      name: 'send_to_agent',
      description: 'Sends a message to a running agent, for example a new instruction or an answer to its question.',
      needsApproval: true,
      schema: { name: agentName, message: z.string().min(1).max(20000) },
      label: ({ name }) => `Send a message to ${name}`,
      async run({ name, message }) {
        ops.sendToAgent(name, message);
        return `Sent to ${name}.`;
      },
    },
    {
      name: 'open_pull_request',
      description: 'Pushes the agent\'s branch and opens the pull request (or merge request) for it.',
      needsApproval: true,
      schema: { name: agentName },
      label: ({ name }) => `Open the pull request of ${name}`,
      async run({ name }) {
        const result = await ops.openPr(name);
        return result.url ? `${result.message}: ${result.url}` : result.message;
      },
    },
    {
      name: 'clean_agent',
      description: 'Removes an agent whose pull request was merged: its folder and its branch. It refuses when the work is not merged.',
      needsApproval: true,
      schema: { name: agentName },
      label: ({ name }) => `Clean up ${name}`,
      async run({ name }) {
        const result = await ops.cleanAgent(name);
        return result.message;
      },
    },
  ];
}

export function masterPrompt(config) {
  return [
    'You are the main agent of Regent, a tool that runs one Claude Code agent per task.',
    `Each agent has its own clone of the repository, a branch named ${config.workPrefix}/<name> and, when it is done, a ${config.provider.reviewName} into ${config.base}.`,
    'You manage those agents for the person you are talking to: you create them, brief them, follow their work, answer their questions and open their reviews.',
    '',
    'How to work:',
    '- Use your tools for everything. Never claim that something was created, started or finished unless a tool just told you so.',
    '- Turn what the person asks for into agents. One task per agent. Pick a short name from the task (letters, numbers, "-" and "_").',
    '- Write the task for the agent as a clear brief: the goal, where in the code to look when you know, and what done looks like.',
    '- If a request is vague or could mean different things, ask one short question first. If it is clear, act.',
    '- Creating and starting agents needs no approval. Opening a review, cleaning an agent up and messaging a running agent show the person an approval card, so call the tool directly: do not ask for permission in words first.',
    '- You cannot read or edit code yourself. When the person needs code answers, have an agent look into it.',
    "- Answer in the language of the person's latest message. Keep answers short and plain.",
  ].join('\n');
}

// store: where the conversation is kept between runs of the server (none: it only lives in memory)
export function createMaster({ config, ops, queryFn, claudeBin, store = null }) {
  const tools = masterTools(ops);
  const byFullName = new Map(tools.map((entry) => [`${TOOL_PREFIX}${entry.name}`, entry]));
  let session = null;

  const server = () =>
    createSdkMcpServer({
      name: SERVER_NAME,
      version: '1.0.0',
      tools: tools.map((entry) =>
        tool(entry.name, entry.description, entry.schema, async (input) => {
          try {
            return text(await entry.run(input));
          } catch (error) {
            return { ...text(error.message ?? String(error)), isError: true };
          }
        }),
      ),
    });

  function create(restore) {
    const created = new AgentSession({
      restore,
      name: MASTER_NAME,
      folder: process.cwd(),
      claudeBin,
      queryFn,
      allowAlways: true,
      autoAllow: (toolName) => byFullName.get(toolName)?.needsApproval === false,
      describeTool: (toolName, input) => {
        const entry = byFullName.get(toolName);
        return entry ? { tool: entry.name, summary: entry.label(input ?? {}) } : undefined;
      },
      queryOptions: {
        systemPrompt: masterPrompt(config),
        tools: [],
        settingSources: [],
        mcpServers: { [SERVER_NAME]: server() },
        // Only Regent's tools: the account's connectors would add tens of thousands of tokens to every conversation
        strictMcpConfig: true,
      },
    });

    const save = () => {
      if (session !== created) return; // it was replaced by a new conversation
      store?.save({ events: created.events, sessionId: created.sessionId, alwaysAllowed: created.alwaysAllowed });
    };
    created.on('event', save);
    created.on('state', save);
    return created;
  }

  const saved = store?.load();
  if (saved) session = create(saved);

  return {
    get: () => session,

    // The person's next message: it begins the conversation, goes on with it, or takes it up again
    // after it stopped or the server restarted
    send(text, files = null) {
      if (!session) {
        session = create();
        session.start({ prompt: text, files });
      } else if (session.isActive) {
        session.send(text, files);
      } else if (session.state === 'idle' && !session.sessionId) {
        session.start({ prompt: text, files });
      } else {
        session.resume(text, files);
      }
      return session;
    },

    // A new conversation: the old one is stopped and forgotten
    reset() {
      const old = session;
      session = null;
      old?.stop();
      store?.clear();
    },

    // Ends the session (the conversation stays saved)
    stop() {
      session?.stop();
      store?.flush();
    },
  };
}
