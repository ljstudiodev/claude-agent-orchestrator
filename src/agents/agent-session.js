// Runs Claude Code agents through the Agent SDK and keeps their conversations.
//
// AgentSession  = one running conversation (one agent, one folder). It turns the SDK's
//                 message stream into simple "events" a UI can render, accepts follow-up
//                 prompts, and holds tool-permission requests until a person answers them.
// createSessionManager = one AgentSession per agent name, started from a task description.
//
// No HTTP and no terminal code in here, so it can be tested with a fake query function.
import { EventEmitter } from 'node:events';
import { isAbsolute, relative, resolve } from 'node:path';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import * as orchestrator from '../core/orchestrator.js';

const MAX_EVENTS = 2000; // oldest events are dropped from memory beyond this
const MAX_TEXT = 4000; // longest text kept for one tool result or permission detail

// Read-only tools that are allowed without asking, as long as they stay inside the agent's folder
const READ_ONLY_TOOLS = new Set(['Read', 'Grep', 'Glob']);

function clip(text, max = MAX_TEXT) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}… [${value.length - max} more characters]` : value;
}

// One line that says what a tool call is about
function summarizeInput(toolName, input = {}) {
  const main = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.description;
  if (main) return clip(String(main).replace(/\s+/g, ' ').trim(), 200);
  return clip(JSON.stringify(input), 200);
}

// Full input, pretty printed, for the "details" part of a permission card
function describeInput(input = {}) {
  return clip(JSON.stringify(input, null, 2));
}

// Text of a tool_result block: it is either a string or a list of {type:'text'} blocks
function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n');
  return '';
}

// An expected problem (agent not running, empty message...) with a message fit for the user
export class SessionError extends Error {
  // code + params let the page say it in the person's language; message is the English fallback
  constructor(message, code = null, params = null) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
    this.params = params;
  }
}

export class AgentSession extends EventEmitter {
  #options;
  #queryFn;
  #contextTokens;
  #queue = []; // user messages waiting to be sent to the SDK
  #wake = null; // resolves the input generator when something arrives
  #closed = false;
  #query = null;
  #abort = new AbortController();
  #pending = new Map(); // permission id -> { resolve, event }
  #nextEventId = 1;
  #nextPermissionId = 1;
  #autoAllow;
  #alwaysAllowed = new Set(); // tools the person allowed for the rest of this conversation

  /**
   * @param {object} options
   * @param {string} options.name         agent name
   * @param {string} options.folder       the agent's clone (the SDK runs here)
   * @param {string} [options.settings]   extra Claude Code settings as a JSON string (the log hooks)
   * @param {string} [options.claudeBin]  the Claude Code executable to run (see resolveClaude in orchestrator.js)
   * @param {'argv'|'initialize'} [options.settingsDelivery]  how the settings reach Claude Code; 'initialize' needs 2.1.327+
   * @param {Function} [options.queryFn]  replaces the SDK's query(), for tests
   * @param {object} [options.queryOptions]  more SDK options (system prompt, tools, MCP servers...)
   * @param {Function} [options.autoAllow]   (toolName, input) => true to run a tool without asking; the default allows reading inside the folder
   * @param {boolean} [options.allowAlways]  lets a person allow a tool for the rest of this conversation
   * @param {Function} [options.describeTool] (toolName, input) => { tool, summary } to word a permission card
   * @param {object} [options.restore]  { events, sessionId, alwaysAllowed } of a conversation saved before; the session starts idle with that history
   */
  constructor(options) {
    super();
    this.#options = options;
    this.#queryFn = options.queryFn ?? sdkQuery;
    this.#autoAllow = options.autoAllow ?? ((toolName, input) => READ_ONLY_TOOLS.has(toolName) && this.#isInsideFolder(input?.file_path ?? input?.path));
    this.name = options.name;
    this.folder = resolve(options.folder);
    this.state = 'idle'; // idle | working | needs_permission | waiting | stopped | error
    this.events = [];
    this.sessionId = null;
    if (options.restore) this.#restore(options.restore);
  }

  // Takes up a conversation saved earlier. A request that was waiting for an answer cannot be
  // answered anymore, so it shows as denied.
  #restore({ events = [], sessionId = null, alwaysAllowed = [] }) {
    this.events = events.map((event) => (event.status === 'pending' ? { ...event, status: 'denied' } : event));
    this.sessionId = sessionId;
    this.#nextEventId = Math.max(0, ...this.events.map((event) => event.id ?? 0)) + 1;
    const permissionNumbers = this.events.map((event) => Number(/^p(\d+)$/.exec(event.permissionId ?? '')?.[1] ?? 0));
    this.#nextPermissionId = Math.max(0, ...permissionNumbers) + 1;
    for (const tool of alwaysAllowed) this.#alwaysAllowed.add(tool);
  }

  // ---------- reading ----------

  snapshot() {
    return { state: this.state, events: this.events };
  }

  // The tools the person allowed for the rest of this conversation
  get alwaysAllowed() {
    return [...this.#alwaysAllowed];
  }

  get isActive() {
    return this.state !== 'idle' && this.state !== 'stopped' && this.state !== 'error';
  }

  // ---------- events ----------

  #record(event) {
    const full = { id: this.#nextEventId++, at: new Date().toISOString(), ...event };
    this.events.push(full);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    this.emit('event', full);
    return full;
  }

  #setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  // ---------- starting and talking ----------

  // prompt is what is sent to Claude; display is what the person sees as their first message
  start({ prompt, display = prompt, files = null }) {
    if (this.state !== 'idle') throw new SessionError(`${this.name}: the agent was already started`, 'alreadyStarted', { name: this.name });
    this.#setState('working');
    this.#recordUser(display, files);
    this.#push(prompt, files);
    this.#run();
  }

  send(text, files = null) {
    const message = String(text ?? '').trim();
    if (!message && !files) throw new SessionError('The message is empty.', 'emptyMessage');
    if (!this.isActive) throw new SessionError(`${this.name}: the agent is not running`, 'notRunning', { name: this.name });
    this.#recordUser(message, files);
    if (this.#pending.size === 0) this.#setState('working');
    this.#push(message, files);
  }

  // Takes the conversation up again after it stopped (or after a restart): same history, and Claude
  // goes on from where the SDK session was left.
  resume(text, files = null) {
    const message = String(text ?? '').trim();
    if (!message && !files) throw new SessionError('The message is empty.', 'emptyMessage');
    if (this.isActive) throw new SessionError(`${this.name}: the agent is already running`, 'alreadyRunning', { name: this.name });
    this.#closed = false;
    this.#abort = new AbortController();
    this.#queue = [];
    this.#wake = null;
    this.#query = null;
    this.#setState('working');
    this.#recordUser(message, files);
    this.#push(message, files);
    this.#run();
  }

  // The history keeps only the names of what was attached
  #recordUser(text, files) {
    this.#record({ type: 'user', text, ...(files && { attachments: files.names }) });
  }

  #push(text, files) {
    const content = files ? [...files.blocks, ...(text ? [{ type: 'text', text }] : [])] : text;
    this.#queue.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null });
    this.#wake?.();
  }

  // The SDK reads this as a stream of user messages and waits whenever it is empty
  async *#input() {
    while (true) {
      if (this.#queue.length) {
        yield this.#queue.shift();
        continue;
      }
      if (this.#closed) return;
      await new Promise((resolveWait) => {
        this.#wake = resolveWait;
      });
      this.#wake = null;
    }
  }

  async #run() {
    const { claudeBin, settings, settingsDelivery } = this.#options;
    const options = {
      ...this.#options.queryOptions,
      cwd: this.folder,
      abortController: this.#abort,
      canUseTool: (toolName, input, info) => this.#decide(toolName, input, info),
    };
    if (this.sessionId) options.resume = this.sessionId;
    if (settings) {
      options.settings = settings;
      if (settingsDelivery) options.settingsDelivery = settingsDelivery;
    }
    if (claudeBin) options.pathToClaudeCodeExecutable = claudeBin;

    try {
      this.#query = this.#queryFn({ prompt: this.#input(), options });
      for await (const message of this.#query) this.#handle(message);
      this.#setState('stopped');
    } catch (error) {
      if (this.#abort.signal.aborted) {
        this.#setState('stopped');
      } else {
        this.#record({ type: 'error', message: clip(error?.message ?? error, 1000) });
        this.#setState('error');
      }
    } finally {
      this.#denyAllPending('The agent stopped.');
    }
  }

  // Turns one SDK message into zero or more UI events
  #handle(message) {
    if (message.type === 'system' && message.subtype === 'init') {
      // The SDK sends an init for every turn; the person only needs to see it once
      const firstTime = this.sessionId === null;
      this.sessionId = message.session_id ?? null;
      if (firstTime) this.#record({ type: 'session', model: message.model, auth: message.apiKeySource, sessionId: this.sessionId });
      return;
    }

    if (message.type === 'assistant') {
      // What the last request sent to the model, which is what the next message carries along
      const usage = message.message?.usage;
      if (usage && !message.parent_tool_use_id) {
        this.#contextTokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
      }
      for (const block of message.message?.content ?? []) {
        if (block.type === 'text' && block.text?.trim()) {
          this.#record({ type: 'assistant_text', text: block.text });
        } else if (block.type === 'tool_use') {
          const described = this.#options.describeTool?.(block.name, block.input);
          this.#record({
            type: 'tool_use',
            toolUseId: block.id,
            tool: described?.tool ?? block.name,
            summary: described?.summary ?? summarizeInput(block.name, block.input),
          });
        }
      }
      return;
    }

    if (message.type === 'user') {
      // The user messages the SDK reports are tool results; our own prompts are recorded in send()
      const content = Array.isArray(message.message?.content) ? message.message.content : [];
      for (const block of content) {
        if (block.type === 'tool_result') {
          this.#record({
            type: 'tool_result',
            toolUseId: block.tool_use_id,
            isError: Boolean(block.is_error),
            text: clip(resultText(block.content)),
          });
        }
      }
      return;
    }

    if (message.type === 'result') {
      this.#record({
        type: 'result',
        subtype: message.subtype,
        isError: Boolean(message.is_error),
        turns: message.num_turns,
        costUsd: message.total_cost_usd,
        contextTokens: this.#contextTokens,
        durationMs: message.duration_ms,
      });
      if (this.#pending.size === 0) this.#setState('waiting');
    }
  }

  // ---------- tool permissions ----------

  #isInsideFolder(target) {
    if (!target) return true; // no path means "the working folder"
    const rel = relative(this.folder, resolve(this.folder, String(target)));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  }

  // Called by the SDK before it runs a tool that is not already allowed
  #decide(toolName, input, { signal } = {}) {
    if (this.#alwaysAllowed.has(toolName) || this.#autoAllow(toolName, input)) return Promise.resolve({ behavior: 'allow' });

    const described = this.#options.describeTool?.(toolName, input);

    const id = `p${this.#nextPermissionId++}`;
    const event = this.#record({
      type: 'permission',
      permissionId: id,
      tool: described?.tool ?? toolName,
      summary: described?.summary ?? summarizeInput(toolName, input),
      detail: describeInput(input),
      canAlwaysAllow: Boolean(this.#options.allowAlways),
      status: 'pending',
    });
    this.#setState('needs_permission');

    return new Promise((resolveDecision) => {
      const finish = (decision, message, always = false) => {
        if (!this.#pending.delete(id)) return;
        event.status = decision === 'allow' ? 'allowed' : 'denied';
        if (always) event.always = true;
        this.emit('event', { id: event.id, type: 'permission_resolved', permissionId: id, status: event.status, always });
        if (this.#pending.size === 0 && this.isActive) this.#setState('working');
        resolveDecision(decision === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message });
      };
      this.#pending.set(id, { finish, toolName });
      signal?.addEventListener('abort', () => finish('deny', 'The request was cancelled.'), { once: true });
    });
  }

  // decision: 'allow' | 'allow_always' | 'deny'. "Always" lasts until this conversation ends and also
  // answers the requests for the same tool that are waiting. Returns false if there is no such request.
  resolvePermission(permissionId, decision, message = 'The user denied this action.') {
    const entry = this.#pending.get(permissionId);
    if (!entry) return false;

    if (decision === 'allow_always' && this.#options.allowAlways) {
      this.#alwaysAllowed.add(entry.toolName);
      for (const waiting of [...this.#pending.values()]) {
        if (waiting.toolName === entry.toolName) waiting.finish('allow', undefined, true);
      }
      return true;
    }

    entry.finish(decision === 'allow' || decision === 'allow_always' ? 'allow' : 'deny', message);
    return true;
  }

  #denyAllPending(message) {
    for (const entry of [...this.#pending.values()]) entry.finish('deny', message);
  }

  // ---------- stopping ----------

  // Stops the current turn but keeps the session open for the next message
  async interrupt() {
    this.#denyAllPending('The user interrupted the agent.');
    await this.#query?.interrupt?.();
  }

  // Ends the session and the Claude process behind it
  stop() {
    this.#closed = true;
    this.#wake?.();
    this.#denyAllPending('The agent was stopped.');
    this.#abort.abort();
    try {
      this.#query?.close?.();
    } catch {
      // already closed
    }
    if (this.isActive) this.#setState('stopped');
  }
}

// ---------- one session per agent ----------

export function createSessionManager({ config, queryFn }) {
  const sessions = new Map();

  return {
    get: (name) => sessions.get(name) ?? null,

    // Starts an agent from a task description. The folder must already exist (node index.js create <task>).
    start(name, task, files = null) {
      orchestrator.requireAgentFolder(name);
      const existing = sessions.get(name);
      if (existing?.isActive) throw new SessionError(`${name}: the agent is already running`, 'alreadyRunning', { name });

      // Same log and hooks as the terminal flow, so the log keeps working for both
      const brief = task || 'Look at the attached files.';
      const logFile = orchestrator.startLog(name, brief);
      const session = new AgentSession({
        name,
        folder: orchestrator.agentFolder(name),
        settings: orchestrator.logSettings(logFile),
        claudeBin: config.claudeBin,
        // The bundled Claude Code is new enough to get the settings privately; one chosen with
        // CLAUDE_BIN may be older, so it keeps the command line. Always explicit: it silences the SDK's warning.
        settingsDelivery: config.claudeSource === 'bundled' ? 'initialize' : 'argv',
        queryFn,
      });
      sessions.set(name, session);
      session.start({ prompt: orchestrator.buildPrompt(config, name, brief), display: task, files });
      return session;
    },

    // Closes an agent's conversation: ends it and forgets its history. The folder is not touched.
    remove(name) {
      sessions.get(name)?.stop();
      sessions.delete(name);
    },

    // Ends every running agent (used when the server shuts down)
    stopAll() {
      for (const session of sessions.values()) session.stop();
    },
  };
}
