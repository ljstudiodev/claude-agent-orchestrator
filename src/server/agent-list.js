// What the page shows for each agent: its folder and branch, the state of its dot, and the state
// of its pull request.
import * as orchestrator from '../core/orchestrator.js';

const REVIEW_CACHE_MS = 30000;
const WORKING_WINDOW_MS = 5 * 60 * 1000; // with no signal for this long, it stops counting as "working"

// "working": the last signal was a prompt or a tool, and it is recent.
// "waiting": the agent finished its response and is waiting for you.
function deriveLogState({ lastEvent, lastActivity }) {
  if (!lastEvent) return 'idle';
  if (lastEvent === 'STOP') return 'waiting';
  const recent = Date.now() - new Date(lastActivity).getTime() < WORKING_WINDOW_MS;
  return recent ? 'working' : 'idle';
}

// An agent run from the dashboard reports its own state; one run from the terminal is read from its log
export function chatToDotState(chatState) {
  if (chatState === 'working') return 'working';
  if (chatState === 'needs_permission' || chatState === 'waiting') return 'waiting';
  return 'idle';
}

export function createAgentList({ config, sessions }) {
  // The PR/MR state comes from a call to gh/glab (network), so it is cached for a while
  const reviewCache = new Map();

  return {
    async list() {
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
    },

    review(name) {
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
    },

    // The review as last seen, without asking again
    lastReview: (name) => reviewCache.get(name)?.value ?? null,

    // The PR/MR state may have just changed
    forgetReview: (name) => reviewCache.delete(name),
  };
}
