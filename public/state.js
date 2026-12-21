export const MASTER = 'master';

const DOT_STATES = { working: 'working', needs_permission: 'waiting', waiting: 'waiting' };

export const state = {
  master: { name: MASTER, master: true, chat: null, state: 'idle' },
  agents: [],
  reviewName: 'PR',
  branchPrefix: 'feature',
  active: decodeURIComponent(location.hash.slice(1)) || MASTER,
  view: null,
  logSource: null,
  chatSource: null,
  followLive: true,
  reviewCache: {},
};

export const entries = () => [state.master, ...state.agents];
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
