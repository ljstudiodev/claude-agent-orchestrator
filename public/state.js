export const state = {
  agents: [],
  reviewName: 'PR',
  branchPrefix: 'feature',
  active: decodeURIComponent(location.hash.slice(1)) || null,
  view: null,
  logSource: null,
  chatSource: null,
  followLive: true,
  reviewCache: {},
};

export function closeStreams() {
  state.logSource?.close();
  state.logSource = null;
  state.chatSource?.close();
  state.chatSource = null;
}
