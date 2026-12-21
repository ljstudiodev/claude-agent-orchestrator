import { createAgentActions } from '/agent-actions.js';
import { renderSetup } from '/setup.js';
import { mountLanguageSelect, onLanguageChange } from '/i18n.js';
import { agentUrl, getJson, postJson } from '/api.js';
import { state } from '/state.js';
import { notify } from '/notify.js';
import { renderChips, loadReview } from '/chips.js';
import { openChatStream } from '/chat.js';
import { createPanel } from '/panel.js';
import { labelTabs, renderSummary, renderTabs, showOffline } from '/tabs.js';
import '/scroll.js';
import { TEXT } from '/text.js';

const REFRESH_MS = 4000;
const SETUP_ATTEMPTS = 3;
const SETUP_RETRY_MS = 600;
const RECONNECT_MS = 3000;

const panelEl = document.getElementById('panel');
const tabbarEl = document.getElementById('tabbar');
const footerEl = document.getElementById('footer');

const newAgentButton = document.getElementById('new-agent');
let configuring = false;
let refreshTimer = null;

mountLanguageSelect(document.getElementById('language'), () => TEXT.page.language);
newAgentButton.textContent = TEXT.actions.newAgent;

const agentActions = createAgentActions({
  postJson,
  agentUrl,
  info: () => ({ branchPrefix: state.branchPrefix, reviewName: state.reviewName }),
  notify,
  onCreated: async (name) => {
    await refresh();
    select(name);
  },
  onChanged: () => {
    state.reviewCache = {};
    return refresh();
  },
});
newAgentButton.addEventListener('click', () => agentActions.newAgentDialog());

const panel = createPanel({ agentActions, refresh });

function applyLanguage() {
  newAgentButton.textContent = TEXT.actions.newAgent;
  labelTabs();
  if (configuring) {
    document.getElementById('footer-state').textContent = TEXT.footer.setup;
    return;
  }
  renderSummary();
  renderTabs(select);
  panel.rebuild();
}

onLanguageChange(applyLanguage);

function select(name) {
  if (name === state.active && state.view) return;
  state.active = name;
  history.replaceState(null, '', `#${encodeURIComponent(name)}`);
  renderTabs(select);
  panel.openPanel();
}

function refreshOpenPanel(agent) {
  renderChips(agent);
  panel.renderActionButtons(agent);
  loadReview(agent.name);
  const { view, chatSource } = state;
  if (view.mode === 'chat' && view.chat && agent.chat && !chatSource) openChatStream();
}

async function refresh() {
  try {
    const data = await getJson('/api/agents');
    state.agents = data.agents;
    state.reviewName = data.reviewName;
    state.branchPrefix = data.branchPrefix ?? state.branchPrefix;
  } catch (error) {
    if (error.setup && !configuring) {
      clearInterval(refreshTimer);
      start();
      return;
    }
    showOffline();
    return;
  }

  const { agents } = state;
  tabbarEl.hidden = !agents.length;

  if (!agents.length) {
    renderSummary();
    renderTabs(select);
    if (state.active || !panelEl.querySelector('.empty')) panel.renderEmpty();
    state.active = null;
    return;
  }

  if (!agents.some((a) => a.name === state.active)) state.active = agents[0].name;
  renderSummary();
  renderTabs(select);

  if (!state.view || state.view.name !== state.active) panel.openPanel();
  else refreshOpenPanel(agents.find((a) => a.name === state.active));
}

function showSetupFooter() {
  document.getElementById('footer-state').textContent = TEXT.footer.setup;
  footerEl.hidden = false;
}

async function loadSetup() {
  for (let attempt = 0; attempt < SETUP_ATTEMPTS; attempt++) {
    try {
      return await getJson('/api/setup');
    } catch {
      await new Promise((resolve) => setTimeout(resolve, SETUP_RETRY_MS));
    }
  }
  return null;
}

async function start() {
  const setup = await loadSetup();
  if (!setup) {
    tabbarEl.hidden = true;
    showOffline();
    setTimeout(start, RECONNECT_MS);
    return;
  }
  if (setup.needed) {
    configuring = true;
    tabbarEl.hidden = true;
    showSetupFooter();
    renderSetup({
      root: panelEl,
      actions: document.getElementById('footer-actions'),
      defaults: setup.defaults,
    });
    return;
  }

  refresh();
  refreshTimer = setInterval(refresh, REFRESH_MS);
}

start();
