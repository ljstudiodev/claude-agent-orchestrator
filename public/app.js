// Dashboard: one tab per agent, clone state and live log.
// The log content comes from the agent (it can be any text), so everything is inserted with
// textContent, never as HTML.

const REFRESH_MS = 4000;
const REVIEW_REFRESH_MS = 30000;
const MAX_LINES = 2000;

// Every piece of text shown in the interface lives here, so a translation
// (e.g. pt-BR) later only needs another object like this one.
const TEXT = {
  state: { working: 'working', waiting: 'waiting for you', idle: 'idle' },
  summary: {
    agent: 'agent',
    agents: 'agents',
    working: 'working',
    waiting: 'waiting for you',
    offline: 'cannot reach the server',
  },
  empty: {
    title: 'No agents yet',
    hint: 'Create a task from the terminal and it shows up here by itself:',
    command: 'node index.js create my-task',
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
  ago: {
    never: 'never',
    now: 'just now',
    seconds: (n) => `${n} s ago`,
    minutes: (n) => `${n} min ago`,
    hours: (n) => `${n} h ago`,
    days: (n) => `${n} d ago`,
  },
};

const tabsEl = document.getElementById('tabs');
const panelEl = document.getElementById('panel');
const summaryEl = document.getElementById('summary');

let agents = [];
let reviewName = 'PR';
let active = decodeURIComponent(location.hash.slice(1)) || null;
let stream = null; // { source, name }
let view = null; // elements of the open panel
let followLive = true;
let reviewCache = {}; // name -> { at, value }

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
}

function renderEmpty() {
  closeStream();
  view = null;
  const box = el('div', 'empty');
  box.append(el('h2', '', TEXT.empty.title), el('p', '', TEXT.empty.hint), el('code', '', TEXT.empty.command));
  panelEl.replaceChildren(box);
}

function openPanel() {
  closeStream();
  const agent = agents.find((a) => a.name === active);
  if (!agent) return;

  const title = el('h2', '', agent.name);
  const chips = el('div', 'chips');
  const head = el('div', 'agent-head');
  head.append(title, chips);

  const live = el('span', 'live', TEXT.log.connecting);
  const follow = el('button', 'follow', TEXT.log.follow);
  follow.type = 'button';
  follow.hidden = true;
  const bar = el('div', 'log-bar');
  bar.append(live, follow);

  const log = el('div', 'log');
  log.tabIndex = 0;
  log.setAttribute('aria-label', `${TEXT.log.ariaLabel} ${agent.name}`);
  const card = el('div', 'log-card');
  card.append(bar, log);

  panelEl.replaceChildren(head, card);
  view = { chips, live, follow, log, name: agent.name };

  log.addEventListener('scroll', () => {
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    followLive = atBottom;
    follow.hidden = atBottom;
  });
  follow.addEventListener('click', () => {
    followLive = true;
    follow.hidden = true;
    log.scrollTop = log.scrollHeight;
  });

  followLive = true;
  renderChips(agent);
  loadReview(agent.name);
  openStream(agent.name);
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
  if (!view) return;
  const lines = text.split('\n').filter((line) => line !== '');
  if (!lines.length) return;

  view.log.querySelector('.log-empty')?.remove();
  view.log.append(...lines.map(buildLine));
  while (view.log.childElementCount > MAX_LINES) view.log.firstElementChild.remove();
  if (followLive) view.log.scrollTop = view.log.scrollHeight;
}

function showEmptyLog() {
  if (view && !view.log.childElementCount) view.log.append(el('div', 'log-empty', TEXT.log.nothingYet));
}

function openStream(name) {
  const source = new EventSource(`/api/agents/${encodeURIComponent(name)}/log`);
  stream = { source, name };

  source.addEventListener('open', () => {
    if (!view) return;
    view.live.className = 'live on';
    view.live.textContent = TEXT.log.live;
  });
  source.addEventListener('error', () => {
    if (!view) return;
    view.live.className = 'live off';
    view.live.textContent = TEXT.log.reconnecting;
  });
  // On reconnect the server sends the whole log again: clear first so nothing is duplicated
  source.addEventListener('init', (event) => {
    if (!view) return;
    view.log.replaceChildren();
    appendLog(JSON.parse(event.data));
    showEmptyLog();
    view.log.scrollTop = view.log.scrollHeight;
  });
  source.addEventListener('append', (event) => appendLog(JSON.parse(event.data)));
  source.addEventListener('reset', () => view?.log.replaceChildren());
}

// ---------- periodic refresh ----------

async function refresh() {
  try {
    const data = await getJson('/api/agents');
    agents = data.agents;
    reviewName = data.reviewName;
  } catch {
    summaryEl.textContent = TEXT.summary.offline;
    return;
  }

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
    renderChips(agents.find((a) => a.name === active));
    loadReview(active);
  }
}

refresh();
setInterval(refresh, REFRESH_MS);
