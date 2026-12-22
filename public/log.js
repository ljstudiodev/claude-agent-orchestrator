import { el } from '/dom.js';
import { agentUrl } from '/api.js';
import { state } from '/state.js';
import { scrollToBottom } from '/scroll.js';
import { TEXT } from '/text.js';

const MAX_LINES = 2000;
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
  const { log } = state.view ?? {};
  if (!log) return;

  const lines = text.split('\n').filter((line) => line !== '');
  if (!lines.length) return;

  log.querySelector('.log-empty')?.remove();
  log.append(...lines.map(buildLine));
  while (log.childElementCount > MAX_LINES) log.firstElementChild.remove();
  if (state.followLive) scrollToBottom();
}

function showEmptyLog() {
  const { log } = state.view ?? {};
  if (log && !log.childElementCount) log.append(el('div', 'log-empty', TEXT.log.nothingYet));
}

function setLiveStatus(status, label) {
  const { live } = state.view ?? {};
  if (!live) return;
  live.className = `live ${status}`;
  live.textContent = label;
}

function openLogStream(name) {
  const source = new EventSource(agentUrl(name, 'log'));
  state.logSource = source;

  source.addEventListener('open', () => setLiveStatus('on', TEXT.log.live));
  source.addEventListener('error', () => setLiveStatus('off', TEXT.log.reconnecting));
  source.addEventListener('init', (event) => {
    const { log } = state.view ?? {};
    if (!log) return;
    log.replaceChildren();
    appendLog(JSON.parse(event.data));
    showEmptyLog();
    scrollToBottom();
  });
  source.addEventListener('append', (event) => appendLog(JSON.parse(event.data)));
  source.addEventListener('reset', () => state.view?.log?.replaceChildren());
}

export function buildLogView() {
  const { view } = state;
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
    state.followLive = true;
    follow.hidden = true;
    scrollToBottom();
  });

  state.followLive = true;
  openLogStream(view.name);
}
