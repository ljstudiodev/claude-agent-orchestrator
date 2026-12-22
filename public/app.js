import { createAgentActions } from '/agent-actions.js';
import { renderSetup } from '/setup.js';
import { mountLanguageSelect, onLanguageChange } from '/i18n.js';
import { agentUrl, getJson, postJson } from '/api.js';
import { DRAFT, MASTER, closeTab, closedAgents, entries, findEntry, openDraft, reopenTab, setMaster, state, syncClosedTabs } from '/state.js';
import { showDialog } from '/dialog.js';
import { el } from '/dom.js';
import { notify } from '/notify.js';
import { createGitPanel } from '/git-panel.js';
import { openChatStream } from '/chat.js';
import { createPanel } from '/panel.js';
import { labelTabs, renderSummary, renderTabs, showOffline } from '/tabs.js';
import '/scroll.js';
import { TEXT } from '/text.js';
import { toggleMenu } from '/menu.js';

const REFRESH_MS = 4000;
const SETUP_ATTEMPTS = 3;
const SETUP_RETRY_MS = 600;
const RECONNECT_MS = 3000;

const panelEl = document.getElementById('panel');
const tabbarEl = document.getElementById('tabbar');
const footerEl = document.getElementById('footer');

const newAgentButton = document.getElementById('new-agent');
const themeButton = document.getElementById('theme');
let configuring = false;
let refreshTimer = null;

mountLanguageSelect(document.getElementById('language'), () => TEXT.page.language);
themeButton.title = themeButton.ariaLabel = TEXT.actions.theme;
newAgentButton.title = newAgentButton.ariaLabel = TEXT.actions.newAgent;

const agentActions = createAgentActions({
  postJson,
  agentUrl,
  info: () => ({ branchPrefix: state.branchPrefix, reviewName: state.reviewName }),
  notify,
  onChanged: () => {
    state.reviewCache = {};
    return refresh();
  },
});
newAgentButton.setAttribute('aria-haspopup', 'menu');
newAgentButton.setAttribute('aria-expanded', 'false');
newAgentButton.addEventListener('click', () => {
  const create = {
    label: TEXT.draft.tab,
    onSelect: () => {
      openDraft();
      select(DRAFT);
    },
  };
  const closed = closedAgents().map((agent) => ({
    label: agent.name,
    dot: agent.state,
    onSelect: () => {
      reopenTab(agent.name);
      select(agent.name);
    },
  }));
  toggleMenu(newAgentButton, closed.length ? [create, null, { heading: TEXT.closing.heading }, ...closed] : [create], TEXT.actions.newAgent);
});

const draftActions = {
  onCreated: async (name, draft) => {
    if (state.draft !== draft) return refresh();
    const watching = state.active === DRAFT;
    await refresh();
    state.draft = null;
    if (watching) select(name);
    else renderTabs(select, closeAgentTab);
  },
};

const gitPanel = createGitPanel({ agentActions });
const panel = createPanel({ gitPanel, refresh, draftActions });

function applyLanguage() {
  themeButton.title = themeButton.ariaLabel = TEXT.actions.theme;
  newAgentButton.title = newAgentButton.ariaLabel = TEXT.actions.newAgent;
  labelTabs();
  if (configuring) {
    document.getElementById('footer-state').textContent = TEXT.footer.setup;
    return;
  }
  renderSummary();
  renderTabs(select, closeAgentTab);
  panel.rebuild();
  gitPanel.relabel();
}

onLanguageChange(applyLanguage);

function select(name) {
  if (name === state.active && state.view) return;
  const { draft } = state;
  if (draft && state.active === DRAFT && !draft.busy && !draft.text.trim() && !draft.files.length) state.draft = null;
  state.active = name;
  history.replaceState(null, '', `#${encodeURIComponent(name)}`);
  renderTabs(select, closeAgentTab);
  panel.openPanel();
}

function refreshOpenPanel(agent) {
  if (agent.draft) return gitPanel.show(null);
  gitPanel.show(agent.master ? null : agent);
  const { view, chatSource } = state;
  if (view.mode === 'chat' && view.chat && agent.chat && !chatSource) openChatStream();
}

function hideTab(name) {
  const index = entries().findIndex((entry) => entry.name === name);
  if (name === DRAFT) state.draft = null;
  else closeTab(name);
  if (state.active === name) select(entries()[index - 1].name);
  else renderTabs(select, closeAgentTab);
}

function closeAgentTab(name) {
  const agent = findEntry(name);
  if (!agent) return;
  if (!['working', 'needs_permission'].includes(agent.chat?.state)) return hideTab(name);
  showDialog({
    title: TEXT.closing.title,
    body: [el('p', '', TEXT.closing.text)],
    confirmLabel: TEXT.closing.submit,
    busyLabel: TEXT.closing.busy,
    danger: true,
    onConfirm: async () => {
      await postJson(agentUrl(name, 'stop'), {});
      hideTab(name);
    },
  });
}

async function refresh() {
  try {
    const data = await getJson('/api/agents');
    state.agents = data.agents;
    setMaster(data.master);
    syncClosedTabs();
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

  tabbarEl.hidden = false;
  if (!findEntry(state.active)) state.active = MASTER;
  renderSummary();
  renderTabs(select, closeAgentTab);

  if (!state.view || state.view.name !== state.active) panel.openPanel();
  else refreshOpenPanel(findEntry(state.active));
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
