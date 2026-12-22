export const MASTER = 'master';
export const DRAFT = '+new';

const DOT_STATES = { working: 'working', needs_permission: 'waiting', waiting: 'waiting' };

export const state = {
  master: { name: MASTER, master: true, chat: null, state: 'idle' },
  agents: [],
  draft: null,
  reviewName: 'PR',
  branchPrefix: 'feature',
  active: decodeURIComponent(location.hash.slice(1)) || MASTER,
  view: null,
  logSource: null,
  chatSource: null,
  followLive: true,
  reviewCache: {},
};

const CLOSED_KEY = 'regent.closedTabs';

function readClosed() {
  try {
    const names = JSON.parse(localStorage.getItem(CLOSED_KEY));
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}

const closed = new Set(readClosed());
const saveClosed = () => localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed]));

export const closedAgents = () => state.agents.filter((agent) => closed.has(agent.name));

export function closeTab(name) {
  closed.add(name);
  saveClosed();
}

export function reopenTab(name) {
  if (closed.delete(name)) saveClosed();
}

export function syncClosedTabs() {
  for (const name of [...closed]) {
    const agent = state.agents.find((entry) => entry.name === name);
    if (!agent || ['working', 'needs_permission'].includes(agent.chat?.state)) reopenTab(name);
  }
}

export function openDraft() {
  state.draft ??= { name: DRAFT, draft: true, chat: null, state: 'idle', text: '', busy: false, error: '', phrase: Math.random(), files: [] };
}

export const entries = () => [
  state.master,
  ...state.agents.filter((agent) => !closed.has(agent.name)),
  ...(state.draft ? [state.draft] : []),
];
export const findEntry = (name) => entries().find((entry) => entry.name === name);

export function setMaster(info) {
  state.master = { ...state.master, chat: info ?? null, state: DOT_STATES[info?.state] ?? 'idle' };
}

export function closeStreams() {
  state.logSource?.close();
  state.logSource = null;
  state.chatSource?.close();
  state.chatSource = null;
}
