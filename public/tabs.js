import { el } from '/dom.js';
import { state } from '/state.js';
import { TEXT } from '/text.js';

const tabsEl = document.getElementById('tabs');
const summaryEl = document.getElementById('summary');
const ARROW_STEPS = { ArrowRight: 1, ArrowLeft: -1 };

export function labelTabs() {
  tabsEl.setAttribute('aria-label', TEXT.page.agents);
}

labelTabs();

function createTab(name, select) {
  const tab = el('button', 'tab');
  tab.type = 'button';
  tab.setAttribute('role', 'tab');
  tab.id = `tab-${name}`;
  tab.dataset.name = name;
  tab.append(el('span', 'dot'), name);
  tab.addEventListener('click', () => select(name));
  tab.addEventListener('keydown', (event) => {
    const step = ARROW_STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    const { agents } = state;
    const index = agents.findIndex((a) => a.name === name);
    const next = agents[(index + step + agents.length) % agents.length];
    select(next.name);
    document.getElementById(`tab-${next.name}`)?.focus();
  });
  return tab;
}

export function renderTabs(select) {
  const existing = new Map([...tabsEl.children].map((tab) => [tab.dataset.name, tab]));
  const ordered = state.agents.map((agent) => {
    const tab = existing.get(agent.name) ?? createTab(agent.name, select);
    tab.setAttribute('aria-selected', String(agent.name === state.active));
    tab.setAttribute('aria-label', `${agent.name}, ${TEXT.state[agent.state]}`);
    tab.title = TEXT.state[agent.state];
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
