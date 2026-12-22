import { el } from '/dom.js';
import { MASTER, entries, state } from '/state.js';
import { TEXT } from '/text.js';

const tabsEl = document.getElementById('tabs');
const summaryEl = document.getElementById('summary');
const ARROW_STEPS = { ArrowRight: 1, ArrowLeft: -1 };

function createCloseMark(name, close) {
  const mark = el('span', 'tab-close');
  mark.setAttribute('aria-hidden', 'true');
  mark.addEventListener('click', (event) => {
    event.stopPropagation();
    close(name);
  });
  return mark;
}

export function labelTabs() {
  tabsEl.setAttribute('aria-label', TEXT.page.agents);
}

labelTabs();

function createTab(name, select, close) {
  const tab = el('button', name === MASTER ? 'tab master' : 'tab');
  tab.type = 'button';
  tab.setAttribute('role', 'tab');
  tab.id = `tab-${name}`;
  tab.dataset.name = name;
  tab.append(el('span', 'dot'), el('span', 'tab-name'));
  if (name !== MASTER) tab.append(createCloseMark(name, close));
  tab.addEventListener('click', () => select(name));
  tab.addEventListener('keydown', (event) => {
    if (event.key === 'Delete' && name !== MASTER) return close(name);
    const step = ARROW_STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    const all = entries();
    const index = all.findIndex((entry) => entry.name === name);
    const next = all[(index + step + all.length) % all.length];
    select(next.name);
    document.getElementById(`tab-${next.name}`)?.focus();
  });
  return tab;
}

export function renderTabs(select, close) {
  const existing = new Map([...tabsEl.children].map((tab) => [tab.dataset.name, tab]));
  const ordered = entries().map((agent) => {
    const tab = existing.get(agent.name) ?? createTab(agent.name, select, close);
    const label = agent.master ? TEXT.master.tab : agent.draft ? TEXT.draft.tab : agent.name;
    tab.querySelector('.tab-name').textContent = label;
    tab.setAttribute('aria-selected', String(agent.name === state.active));
    tab.setAttribute('aria-label', `${label}, ${TEXT.state[agent.state]}`);
    tab.title = TEXT.state[agent.state];
    const mark = tab.querySelector('.tab-close');
    if (mark) mark.title = TEXT.closing.tab;
    tab.querySelector('.dot').className = `dot ${agent.state}`;
    return tab;
  });

  const sameOrder =
    ordered.length === tabsEl.children.length && ordered.every((tab, i) => tab === tabsEl.children[i]);
  if (!sameOrder) tabsEl.replaceChildren(...ordered);
}

export function renderSummary() {
  const { agents } = state;
  const working = agents.filter((a) => a.state === 'working').length;
  const waiting = agents.filter((a) => a.state === 'waiting').length;
  const parts = [`${agents.length} ${agents.length === 1 ? TEXT.summary.agent : TEXT.summary.agents}`];
  if (working) parts.push(`${working} ${TEXT.summary.working}`);
  if (waiting) parts.push(`${waiting} ${TEXT.summary.waiting}`);
  summaryEl.textContent = agents.length ? parts.join(' · ') : '';
}

export function showOffline() {
  summaryEl.textContent = TEXT.summary.offline;
}
