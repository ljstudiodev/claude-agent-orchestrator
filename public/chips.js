import { chip } from '/dom.js';
import { getJson } from '/api.js';
import { state } from '/state.js';
import { TEXT } from '/text.js';

const REVIEW_REFRESH_MS = 30000;

export function ago(iso) {
  if (!iso) return TEXT.ago.never;
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 5) return TEXT.ago.now;
  if (seconds < 60) return TEXT.ago.seconds(seconds);
  if (seconds < 3600) return TEXT.ago.minutes(Math.floor(seconds / 60));
  if (seconds < 86400) return TEXT.ago.hours(Math.floor(seconds / 3600));
  return TEXT.ago.days(Math.floor(seconds / 86400));
}

export function reviewChip(review) {
  if (review.error) {
    const failed = chip('danger', `${review.name}: ${TEXT.chips.reviewUnavailable}`);
    failed.title = review.error;
    return failed;
  }
  if (!review.state) return chip('', `${TEXT.chips.noReview} ${review.name}`);
  return chip(review.state.toLowerCase(), `${review.name} ${TEXT.chips.review[review.state] ?? review.state}`);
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
}
