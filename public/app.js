// Dashboard: one tab per agent, clone state and live log.
// The log content comes from the agent (it can be any text), so everything is inserted with
// textContent, never as HTML.

import { createAgentActions } from '/agent-actions.js';
import { renderSetup } from '/setup.js';
import { localize, mountLanguageSelect } from '/i18n.js';

const REFRESH_MS = 4000;
const REVIEW_REFRESH_MS = 30000;
const MAX_LINES = 2000;

// Every piece of text shown in the interface lives here in English; locale-pt.js and locale-es.js
// hold the translations, laid over it by localize().
const TEXT = localize('app', {
  state: { working: 'working', waiting: 'waiting for you', idle: 'idle' },
  page: { agents: 'Agents', language: 'Language' },
  summary: {
    agent: 'agent',
    agents: 'agents',
    working: 'working',
    waiting: 'waiting for you',
    offline: 'cannot reach the server',
    setup: 'first-time setup',
  },
  empty: {
    title: 'No agents yet',
    hint: 'Each agent works on one task, in its own copy of the repository.',
    create: 'New agent',
  },
  footer: { setup: 'First-time setup' },
  actions: {
    newAgent: '+ New agent',
    openPr: (reviewName) => `Open ${reviewName}`,
    clean: 'Clean up',
    cleanRunning: 'Stop the agent first',
    dismiss: 'Dismiss',
  },
  chips: {
    wrongBranchNote: 'not the expected branch',
    uncommittedOne: 'file with uncommitted changes',
    uncommittedMany: 'files with uncommitted changes',
    aheadOne: 'commit ahead',
    aheadMany: 'commits ahead',
    invalidClone: 'folder is not a valid clone',
    reviewUnavailable: 'unavailable',
    noReview: 'no',
    activity: 'activity',
    review: { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' },
  },
  log: {
    connecting: 'connecting…',
    live: 'live',
    reconnecting: 'reconnecting…',
    follow: 'Follow live ↓',
    ariaLabel: 'Log of',
    nothingYet: 'The agent has not logged anything yet.',
  },
  modes: { chat: 'Conversation', log: 'Hook log' },
  chat: {
    connecting: 'connecting…',
    states: {
      idle: 'not started',
      working: 'working…',
      needs_permission: 'needs your permission',
      waiting: 'waiting for you',
      stopped: 'stopped',
      error: 'failed',
    },
    taskLabel: 'What should this agent do?',
    taskPlaceholder: 'Describe the task. The agent works in its own clone and asks before committing.',
    start: 'Start agent',
    again: 'Start again',
    messageLabel: 'Message to the agent',
    messagePlaceholder: 'Reply or give more instructions. Enter sends, Shift+Enter adds a line.',
    send: 'Send',
    interrupt: 'Interrupt',
    stop: 'Stop',
    allow: 'Allow',
    deny: 'Deny',
    allowed: 'Allowed',
    denied: 'Denied',
    wantsTo: 'wants to use',
    details: 'details',
    output: 'output',
    session: (model, auth) => `${model || 'unknown model'} · ${auth === 'none' ? 'signed-in account' : auth}`,
    turns: (n) => `${n} ${n === 1 ? 'turn' : 'turns'}`,
    done: 'Response finished',
    failed: 'Response failed',
    requestFailed: 'The request failed',
  },
  ago: {
    never: 'never',
    now: 'just now',
    seconds: (n) => `${n} s ago`,
    minutes: (n) => `${n} min ago`,
    hours: (n) => `${n} h ago`,
    days: (n) => `${n} d ago`,
  },
});

const tabsEl = document.getElementById('tabs');
const panelEl = document.getElementById('panel');
const summaryEl = document.getElementById('summary');
const tabbarEl = document.getElementById('tabbar');
const footerEl = document.getElementById('footer');

// The few texts that live in the page itself rather than being built here
const languageEl = document.getElementById('language');
mountLanguageSelect(languageEl);
languageEl.setAttribute('aria-label', TEXT.page.language);
tabsEl.setAttribute('aria-label', TEXT.page.agents);
document.getElementById('new-agent').textContent = TEXT.actions.newAgent;

let agents = [];
let reviewName = 'PR';
let branchPrefix = 'feature';
let active = decodeURIComponent(location.hash.slice(1)) || null;
let stream = null; // { source, name } of the hook log
let chatSource = null; // EventSource of the conversation
let view = null; // elements of the open panel
let followLive = true;
let reviewCache = {}; // name -> { at, value }

// ---------- page scroll ----------
// Only the content area scrolls (the header stays put). "Following" means the reader is at the bottom, so new
// lines keep it there; scrolling up stops that until they come back down.

const scroller = document.getElementById('panel');
const nearBottom = (px) => scroller.clientHeight + scroller.scrollTop >= scroller.scrollHeight - px;
const scrollToBottom = () => { scroller.scrollTop = scroller.scrollHeight; };

// The content area has a scrollbar and the header does not: tell the CSS how wide it is, so the right
// edges of the header, the content and the footer line up (it changes as the scrollbar comes and goes).
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--scrollbar', `${scroller.offsetWidth - scroller.clientWidth}px`);
}).observe(scroller);

scroller.addEventListener(
  'scroll',
  () => {
    if (view?.chat) view.chat.following = nearBottom(60);
    if (view?.log) {
      followLive = nearBottom(40);
      view.follow.hidden = followLive;
    }
  },
  { passive: true },
);

// ---------- utilities ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function chip(className, label, value) {
  const node = el('span', `chip ${className}`);
  if (value !== undefined) node.append(el('b', '', String(value)), ` ${label}`);
  else node.textContent = label;
  return node;
}

function ago(iso) {
  if (!iso) return TEXT.ago.never;
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 5) return TEXT.ago.now;
  if (seconds < 60) return TEXT.ago.seconds(seconds);
  if (seconds < 3600) return TEXT.ago.minutes(Math.floor(seconds / 60));
  if (seconds < 86400) return TEXT.ago.hours(Math.floor(seconds / 3600));
  return TEXT.ago.days(Math.floor(seconds / 86400));
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status}`);
  return response.json();
}

// Actions are POSTs: the browser adds the Origin header and the session cookie by itself
async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // "code" says what kind of failure it was; "details" is what git printed
    throw Object.assign(new Error(data.error || `${response.status}`), { code: data.code, details: data.details });
  }
  return data;
}

const agentUrl = (name, action) => `/api/agents/${encodeURIComponent(name)}/${action}`;

// ---------- notices ----------

const toastsEl = document.getElementById('toasts');

function notify(kind, text, link) {
  const toast = el('div', `toast ${kind}`);
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toast.append(el('span', '', text));
  // Only an https address that the server found in what gh/glab printed
  if (link && /^https:\/\//.test(link.href)) {
    const a = el('a', '', link.label);
    a.href = link.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    toast.append(a);
  }
  const close = el('button', 'toast-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', TEXT.actions.dismiss);
  close.addEventListener('click', () => toast.remove());
  toast.append(close);
  toastsEl.append(toast);
  setTimeout(() => toast.remove(), link ? 20000 : 6000);
}

// ---------- create, pull request and clean up ----------

const agentActions = createAgentActions({
  postJson,
  agentUrl,
  info: () => ({ branchPrefix, reviewName }),
  notify,
  onCreated: async (name) => {
    await refresh();
    select(name);
  },
  onChanged: () => {
    reviewCache = {};
    return refresh();
  },
});

document.getElementById('new-agent').addEventListener('click', () => agentActions.newAgentDialog());

// ---------- tabs ----------

function createTab(name) {
  const tab = el('button', 'tab');
  tab.type = 'button';
  tab.setAttribute('role', 'tab');
  tab.id = `tab-${name}`;
  tab.dataset.name = name;
  tab.append(el('span', 'dot'), name);
  tab.addEventListener('click', () => select(name));
  tab.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = agents.findIndex((a) => a.name === name);
    const next = agents[(index + step + agents.length) % agents.length];
    select(next.name);
    document.getElementById(`tab-${next.name}`)?.focus();
  });
  return tab;
}

// Updates the tabs in place: only creates the missing ones and removes the ones that are gone.
// Rebuilding everything on each refresh would drop keyboard focus and swallow clicks.
function renderTabs() {
  const existing = new Map([...tabsEl.children].map((tab) => [tab.dataset.name, tab]));
  const ordered = agents.map((agent) => {
    const tab = existing.get(agent.name) ?? createTab(agent.name);
    tab.setAttribute('aria-selected', String(agent.name === active));
    tab.setAttribute('aria-label', `${agent.name}, ${TEXT.state[agent.state]}`);
    tab.title = TEXT.state[agent.state];
    tab.querySelector('.dot').className = `dot ${agent.state}`;
    return tab;
  });

  const sameOrder = ordered.length === tabsEl.children.length && ordered.every((tab, i) => tab === tabsEl.children[i]);
  if (!sameOrder) tabsEl.replaceChildren(...ordered);
}

function renderSummary() {
  const working = agents.filter((a) => a.state === 'working').length;
  const waiting = agents.filter((a) => a.state === 'waiting').length;
  const parts = [`${agents.length} ${agents.length === 1 ? TEXT.summary.agent : TEXT.summary.agents}`];
  if (working) parts.push(`${working} ${TEXT.summary.working}`);
  if (waiting) parts.push(`${waiting} ${TEXT.summary.waiting}`);
  summaryEl.textContent = agents.length ? parts.join(' · ') : '';
}

function select(name) {
  if (name === active && view) return;
  active = name;
  history.replaceState(null, '', `#${encodeURIComponent(name)}`);
  renderTabs();
  openPanel();
}

// ---------- agent panel ----------

function closeStream() {
  stream?.source.close();
  stream = null;
  chatSource?.close();
  chatSource = null;
}

function renderEmpty() {
  closeStream();
  view = null;
  const box = el('div', 'empty');
  const create = el('button', 'btn primary', TEXT.empty.create);
  create.type = 'button';
  create.addEventListener('click', () => agentActions.newAgentDialog());
  box.append(el('div', 'empty-mark'), el('h2', '', TEXT.empty.title), el('p', '', TEXT.empty.hint), create);
  panelEl.replaceChildren(box);
}

function openPanel() {
  closeStream();
  const agent = agents.find((a) => a.name === active);
  if (!agent) return;

  const title = el('h2', '', agent.name);
  const chips = el('div', 'chips');
  const prButton = el('button', 'btn small', TEXT.actions.openPr(reviewName));
  const cleanButton = el('button', 'btn small danger', TEXT.actions.clean);
  prButton.type = cleanButton.type = 'button';
  prButton.addEventListener('click', () => agentActions.openPrDialog(agent));
  cleanButton.addEventListener('click', () => agentActions.cleanDialog(agent));
  const buttons = el('div', 'agent-actions');
  buttons.append(prButton, cleanButton);

  const head = el('div', 'agent-head');
  head.append(title, chips, buttons);

  // Two ways to look at an agent: the conversation (started from here) and the hook log (also
  // written by agents run from the terminal)
  const modes = el('div', 'modes');
  const modeButtons = {};
  for (const mode of ['chat', 'log']) {
    const button = el('button', 'mode', TEXT.modes[mode]);
    button.type = 'button';
    button.addEventListener('click', () => setMode(mode));
    modeButtons[mode] = button;
    modes.append(button);
  }

  const body = el('div', 'mode-body');
  panelEl.replaceChildren(head, modes, body);
  view = { chips, name: agent.name, body, modeButtons, mode: null, cleanButton };

  renderChips(agent);
  renderActionButtons(agent);
  loadReview(agent.name);
  setMode(agent.chat || !agent.lastActivity ? 'chat' : 'log');
}

// A conversation that is still running holds the folder: it has to be stopped before cleaning up
function renderActionButtons(agent) {
  const running = ACTIVE_STATES.has(agent.chat?.state);
  view.cleanButton.disabled = running;
  view.cleanButton.title = running ? TEXT.actions.cleanRunning : '';
}

function setMode(mode) {
  if (!view) return;
  stream?.source.close();
  stream = null;
  chatSource?.close();
  chatSource = null;

  view.mode = mode;
  for (const [key, button] of Object.entries(view.modeButtons)) button.setAttribute('aria-pressed', String(key === mode));
  view.body.replaceChildren();
  delete view.log;
  delete view.chat;

  if (mode === 'log') buildLogView();
  else buildChatView();
}

function buildLogView() {
  const live = el('span', 'live', TEXT.log.connecting);
  const follow = el('button', 'follow', TEXT.log.follow);
  follow.type = 'button';
  follow.hidden = true;
  const bar = el('div', 'log-bar');
  bar.append(live, follow);

  const log = el('div', 'log');
  log.tabIndex = 0;
  log.setAttribute('aria-label', `${TEXT.log.ariaLabel} ${view.name}`);
  const card = el('div', 'log-card');
  card.append(bar, log);
  view.body.replaceChildren(card);
  Object.assign(view, { live, follow, log });

  follow.addEventListener('click', () => {
    followLive = true;
    follow.hidden = true;
    scrollToBottom();
  });

  followLive = true;
  openStream(view.name);
}

// ---------- conversation ----------

const ACTIVE_STATES = new Set(['working', 'needs_permission', 'waiting']);

function buildChatView() {
  const status = el('span', 'chat-status', '');
  const interrupt = el('button', 'btn', TEXT.chat.interrupt);
  const stop = el('button', 'btn danger', TEXT.chat.stop);
  interrupt.type = stop.type = 'button';
  const actions = el('div', 'chat-actions');
  actions.append(interrupt, stop);
  const bar = el('div', 'log-bar');
  bar.append(status, actions);

  const list = el('div', 'chat');
  list.tabIndex = 0;
  list.setAttribute('aria-label', `${TEXT.log.ariaLabel} ${view.name}`);
  list.setAttribute('aria-live', 'polite');

  const composer = el('form', 'composer');
  const input = el('textarea');
  input.rows = 3;
  const label = el('label', 'sr-only');
  const submit = el('button', 'btn primary');
  submit.type = 'submit';
  composer.append(label, input, submit);

  const card = el('div', 'log-card');
  card.append(bar, list, composer);
  view.body.replaceChildren(card);

  const chat = {
    state: null,
    list,
    status,
    input,
    label,
    submit,
    interrupt,
    stop,
    following: true,
    cards: new Map(), // permissionId -> element
    toolNames: new Map(), // toolUseId -> tool name
  };
  view.chat = chat;

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });
  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    submitComposer(chat);
  });
  interrupt.addEventListener('click', () => act('interrupt', {}));
  stop.addEventListener('click', () => act('stop', {}));

  applyChatState(chat, agents.find((a) => a.name === view.name)?.chat?.state ?? 'idle');
  if (agents.find((a) => a.name === view.name)?.chat) openChatStream();
}

function openChatStream() {
  chatSource?.close();
  const name = view.name;
  const chat = view.chat;
  const source = new EventSource(agentUrl(name, 'chat'));
  chatSource = source;

  // On reconnect the server sends everything again: start from an empty list
  source.addEventListener('init', (message) => {
    if (view?.chat !== chat) return;
    const data = JSON.parse(message.data);
    chat.list.replaceChildren();
    chat.cards.clear();
    chat.toolNames.clear();
    for (const event of data.events) renderChatEvent(chat, event);
    applyChatState(chat, data.state);
    scrollToBottom();
  });
  source.addEventListener('event', (message) => {
    if (view?.chat === chat) renderChatEvent(chat, JSON.parse(message.data));
  });
  source.addEventListener('state', (message) => {
    if (view?.chat === chat) applyChatState(chat, JSON.parse(message.data));
  });
}

function applyChatState(chat, state) {
  chat.state = state;
  const active = ACTIVE_STATES.has(state);
  chat.status.className = `chat-status ${state}`;
  chat.status.textContent = TEXT.chat.states[state] ?? state;
  chat.interrupt.hidden = chat.stop.hidden = !active;
  chat.interrupt.disabled = state !== 'working';

  // Before the agent runs (or after it ended) the box takes the task; while it runs, messages
  chat.label.textContent = active ? TEXT.chat.messageLabel : TEXT.chat.taskLabel;
  chat.input.placeholder = active ? TEXT.chat.messagePlaceholder : TEXT.chat.taskPlaceholder;
  chat.input.setAttribute('aria-label', chat.label.textContent);
  chat.submit.textContent = active ? TEXT.chat.send : state === 'idle' ? TEXT.chat.start : TEXT.chat.again;
}

async function submitComposer(chat) {
  const text = chat.input.value.trim();
  if (!text) return;
  const name = view.name;
  const starting = !ACTIVE_STATES.has(chat.state);
  chat.submit.disabled = true;
  try {
    await postJson(agentUrl(name, starting ? 'start' : 'message'), starting ? { task: text } : { text });
    chat.input.value = '';
    // A new run is a new session on the server: follow it from the start
    if (starting && view?.chat === chat) openChatStream();
    refresh();
  } catch (error) {
    showChatNote(chat, `${TEXT.chat.requestFailed}: ${error.message}`, 'danger');
  } finally {
    chat.submit.disabled = false;
    chat.input.focus();
  }
}

async function act(action, body) {
  const chat = view?.chat;
  if (!chat) return;
  try {
    await postJson(agentUrl(view.name, action), body);
  } catch (error) {
    showChatNote(chat, `${TEXT.chat.requestFailed}: ${error.message}`, 'danger');
  }
}

function showChatNote(chat, text, kind) {
  addChatItem(chat, el('div', `note ${kind}`, text));
}

function addChatItem(chat, node) {
  chat.list.append(node);
  if (chat.following) scrollToBottom();
}

// Everything here comes from the agent or the model: textContent only, never HTML
function renderChatEvent(chat, event) {
  switch (event.type) {
    case 'user': {
      const bubble = el('div', 'msg user');
      bubble.append(el('div', 'bubble', event.text));
      return addChatItem(chat, bubble);
    }
    case 'assistant_text': {
      const bubble = el('div', 'msg assistant');
      bubble.append(el('div', 'bubble', event.text));
      return addChatItem(chat, bubble);
    }
    case 'tool_use': {
      chat.toolNames.set(event.toolUseId, event.tool);
      const row = el('div', 'tool-row');
      row.append(el('span', 'tool-name', event.tool), el('span', 'detail', event.summary));
      return addChatItem(chat, row);
    }
    case 'tool_result': {
      if (!event.text) return;
      const box = el('details', `tool-result${event.isError ? ' error' : ''}`);
      box.append(el('summary', '', `${chat.toolNames.get(event.toolUseId) ?? 'tool'} ${TEXT.chat.output}`), el('pre', '', event.text));
      return addChatItem(chat, box);
    }
    case 'permission':
      return addChatItem(chat, buildPermissionCard(chat, event));
    case 'permission_resolved':
      return markPermission(chat, event.permissionId, event.status);
    case 'session':
      return addChatItem(chat, el('div', 'note', TEXT.chat.session(event.model, event.auth)));
    case 'result': {
      const parts = [event.isError ? TEXT.chat.failed : TEXT.chat.done];
      if (event.turns) parts.push(TEXT.chat.turns(event.turns));
      if (typeof event.costUsd === 'number') parts.push(`$${event.costUsd.toFixed(3)}`);
      return addChatItem(chat, el('div', `note${event.isError ? ' danger' : ''}`, parts.join(' · ')));
    }
    case 'error':
      return addChatItem(chat, el('div', 'note danger', event.message));
    default:
  }
}

function buildPermissionCard(chat, event) {
  const card = el('div', 'permission');
  const title = el('div', 'permission-title');
  title.append(el('b', '', event.tool), ` ${TEXT.chat.wantsTo}`);
  const summary = el('code', 'permission-summary', event.summary);
  const more = el('details', 'permission-more');
  more.append(el('summary', '', TEXT.chat.details), el('pre', '', event.detail));

  const allow = el('button', 'btn primary', TEXT.chat.allow);
  const deny = el('button', 'btn', TEXT.chat.deny);
  allow.type = deny.type = 'button';
  const buttons = el('div', 'permission-buttons');
  buttons.append(allow, deny);
  allow.addEventListener('click', () => answerPermission(event.permissionId, 'allow'));
  deny.addEventListener('click', () => answerPermission(event.permissionId, 'deny'));

  card.append(title, summary, more, buttons);
  chat.cards.set(event.permissionId, card);
  if (event.status !== 'pending') markPermission(chat, event.permissionId, event.status);
  return card;
}

async function answerPermission(permissionId, decision) {
  await act('permission', { permissionId, decision });
}

function markPermission(chat, permissionId, status) {
  const card = chat.cards.get(permissionId);
  if (!card) return;
  card.classList.add(status);
  const result = el('div', `permission-result ${status}`, status === 'allowed' ? TEXT.chat.allowed : TEXT.chat.denied);
  card.querySelector('.permission-buttons')?.replaceWith(result);
}

function renderChips(agent) {
  if (!view || view.name !== agent.name) return;
  const nodes = [chip(`state ${agent.state}`, TEXT.state[agent.state])];

  if (agent.branch) {
    const wrongBranch = agent.branch !== agent.expectedBranch;
    const branch = chip(`mono${wrongBranch ? ' warn' : ''}`, agent.branch);
    if (wrongBranch) branch.title = TEXT.chips.wrongBranchNote;
    nodes.push(branch);
    if (agent.dirty) {
      nodes.push(chip('warn', agent.dirty === 1 ? TEXT.chips.uncommittedOne : TEXT.chips.uncommittedMany, agent.dirty));
    }
    if (agent.ahead) nodes.push(chip('', agent.ahead === 1 ? TEXT.chips.aheadOne : TEXT.chips.aheadMany, agent.ahead));
  } else {
    nodes.push(chip('danger', TEXT.chips.invalidClone));
  }

  const review = reviewCache[agent.name]?.value;
  if (review) {
    if (review.error) {
      const failed = chip('danger', `${review.name}: ${TEXT.chips.reviewUnavailable}`);
      failed.title = review.error;
      nodes.push(failed);
    } else if (!review.state) {
      nodes.push(chip('', `${TEXT.chips.noReview} ${review.name}`));
    } else {
      nodes.push(chip(review.state.toLowerCase(), `${review.name} ${TEXT.chips.review[review.state] ?? review.state}`));
    }
  }

  nodes.push(chip('', `${TEXT.chips.activity} ${ago(agent.lastActivity)}`));
  view.chips.replaceChildren(...nodes);
}

async function loadReview(name) {
  const cached = reviewCache[name];
  if (cached && Date.now() - cached.at < REVIEW_REFRESH_MS) return;
  try {
    reviewCache[name] = { at: Date.now(), value: await getJson(`/api/agents/${encodeURIComponent(name)}/review`) };
  } catch {
    reviewCache[name] = { at: Date.now(), value: { name: reviewName, state: null, error: 'request failed' } };
  }
  const agent = agents.find((a) => a.name === name);
  if (agent) renderChips(agent);
}

// ---------- live log ----------

const LINE = /^\[(\d\d:\d\d:\d\d)\] (PROMPT|TOOL|STOP|EVENT)\s?(.*)$/;
const HEADER = /^===== (.*) =====$/;

function buildLine(raw) {
  const header = raw.match(HEADER);
  if (header) return el('div', 'header-line', header[1]);

  const event = raw.match(LINE);
  if (!event) return el('div', 'plain', raw);

  const [, time, kind, rest] = event;
  const text = el('span', 'text');
  if (kind === 'TOOL') {
    const [tool, ...detail] = rest.split(' ');
    text.append(el('span', 'tool-name', tool), el('span', 'detail', detail.join(' ')));
  } else {
    text.textContent = rest;
  }

  const line = el('div', 'line');
  line.append(el('span', 'time', time), el('span', `kind ${kind}`, kind), text);
  return line;
}

function appendLog(text) {
  if (!view?.log) return;
  const lines = text.split('\n').filter((line) => line !== '');
  if (!lines.length) return;

  view.log.querySelector('.log-empty')?.remove();
  view.log.append(...lines.map(buildLine));
  while (view.log.childElementCount > MAX_LINES) view.log.firstElementChild.remove();
  if (followLive) scrollToBottom();
}

function showEmptyLog() {
  if (view?.log && !view.log.childElementCount) view.log.append(el('div', 'log-empty', TEXT.log.nothingYet));
}

function openStream(name) {
  const source = new EventSource(`/api/agents/${encodeURIComponent(name)}/log`);
  stream = { source, name };

  source.addEventListener('open', () => {
    if (!view?.live) return;
    view.live.className = 'live on';
    view.live.textContent = TEXT.log.live;
  });
  source.addEventListener('error', () => {
    if (!view?.live) return;
    view.live.className = 'live off';
    view.live.textContent = TEXT.log.reconnecting;
  });
  // On reconnect the server sends the whole log again: clear first so nothing is duplicated
  source.addEventListener('init', (event) => {
    if (!view?.log) return;
    view.log.replaceChildren();
    appendLog(JSON.parse(event.data));
    showEmptyLog();
    scrollToBottom();
  });
  source.addEventListener('append', (event) => appendLog(JSON.parse(event.data)));
  source.addEventListener('reset', () => view?.log?.replaceChildren());
}

// ---------- periodic refresh ----------

async function refresh() {
  try {
    const data = await getJson('/api/agents');
    agents = data.agents;
    reviewName = data.reviewName;
    branchPrefix = data.branchPrefix ?? branchPrefix;
  } catch {
    summaryEl.textContent = TEXT.summary.offline;
    return;
  }

  tabbarEl.hidden = !agents.length;
  if (!agents.length) {
    renderSummary();
    renderTabs();
    if (active || !panelEl.querySelector('.empty')) renderEmpty();
    active = null;
    return;
  }

  if (!agents.some((a) => a.name === active)) active = agents[0].name;
  renderSummary();
  renderTabs();

  if (!view || view.name !== active) openPanel();
  else {
    const agent = agents.find((a) => a.name === active);
    renderChips(agent);
    renderActionButtons(agent);
    loadReview(active);
    // An agent started elsewhere (another tab or window) appears here without a reload
    if (view.mode === 'chat' && view.chat && agent.chat && !chatSource) openChatStream();
  }
}

// A first run has nothing to show yet: the setup comes first, and the page reloads once it is saved
async function start() {
  let setup = { needed: false };
  try {
    setup = await getJson('/api/setup');
  } catch {
    // an older server without a setup: carry on as usual
  }

  if (setup.needed) {
    tabbarEl.hidden = true;
    // The footer exists only while configuring; once agents are being worked on it is gone
    document.getElementById('footer-state').textContent = TEXT.footer.setup;
    document.getElementById('footer-host').textContent = location.host;
    footerEl.hidden = false;
    summaryEl.textContent = TEXT.summary.setup;
    return renderSetup({ root: panelEl, el, getJson, postJson, defaults: setup.defaults });
  }

  refresh();
  setInterval(refresh, REFRESH_MS);
}

start();
