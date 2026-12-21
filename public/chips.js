import { chip } from '/dom.js';
import { getJson } from '/api.js';
import { state } from '/state.js';
import { TEXT } from '/text.js';

const REVIEW_REFRESH_MS = 30000;

function ago(iso) {
  if (!iso) return TEXT.ago.never;
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 5) return TEXT.ago.now;
  if (seconds < 60) return TEXT.ago.seconds(seconds);
  if (seconds < 3600) return TEXT.ago.minutes(Math.floor(seconds / 60));
  if (seconds < 86400) return TEXT.ago.hours(Math.floor(seconds / 3600));
  return TEXT.ago.days(Math.floor(seconds / 86400));
}

function branchChips(agent) {
  if (!agent.branch) return [chip('danger', TEXT.chips.invalidClone)];

  const wrongBranch = agent.branch !== agent.expectedBranch;
  const branch = chip(`mono${wrongBranch ? ' warn' : ''}`, agent.branch);
  if (wrongBranch) branch.title = TEXT.chips.wrongBranchNote;

  const nodes = [branch];
  if (agent.dirty) {
    nodes.push(chip('warn', agent.dirty === 1 ? TEXT.chips.uncommittedOne : TEXT.chips.uncommittedMany, agent.dirty));
  }
  if (agent.ahead) {
    nodes.push(chip('', agent.ahead === 1 ? TEXT.chips.aheadOne : TEXT.chips.aheadMany, agent.ahead));
  }
  return nodes;
}

function reviewChip(review) {
  if (review.error) {
    const failed = chip('danger', `${review.name}: ${TEXT.chips.reviewUnavailable}`);
    failed.title = review.error;
    return failed;
  }
  if (!review.state) return chip('', `${TEXT.chips.noReview} ${review.name}`);
  return chip(review.state.toLowerCase(), `${review.name} ${TEXT.chips.review[review.state] ?? review.state}`);
}

export function renderChips(agent) {
  const { view } = state;
  if (!view || view.name !== agent.name) return;

  const nodes = [chip(`state ${agent.state}`, TEXT.state[agent.state]), ...branchChips(agent)];
  const review = state.reviewCache[agent.name]?.value;
  if (review) nodes.push(reviewChip(review));
  nodes.push(chip('', `${TEXT.chips.activity} ${ago(agent.lastActivity)}`));
  view.chips.replaceChildren(...nodes);
}

export async function loadReview(name) {
  const cached = state.reviewCache[name];
  if (cached && Date.now() - cached.at < REVIEW_REFRESH_MS) return;

  try {
    const value = await getJson(`/api/agents/${encodeURIComponent(name)}/review`);
    state.reviewCache[name] = { at: Date.now(), value };
  } catch {
    state.reviewCache[name] = {
      at: Date.now(),
      value: { name: state.reviewName, state: null, error: 'request failed' },
    };
  }

  const agent = state.agents.find((a) => a.name === name);
  if (agent) renderChips(agent);
}
