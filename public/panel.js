import { el } from '/dom.js';
import { MASTER, closeStreams, findEntry, state } from '/state.js';
import { loadReview, renderChips } from '/chips.js';
import { ACTIVE_STATES, buildChatView } from '/chat.js';
import { buildLogView } from '/log.js';
import { TEXT } from '/text.js';

const panelEl = document.getElementById('panel');

export function createPanel({ agentActions, refresh }) {
  function renderActionButtons(agent) {
    if (agent.master) return;
    const running = ACTIVE_STATES.has(agent.chat?.state);
    state.view.cleanButton.disabled = running;
    state.view.cleanButton.title = running ? TEXT.actions.cleanRunning : '';
  }

  function setMode(mode) {
    const { view } = state;
    if (!view) return;
    closeStreams();

    view.mode = mode;
    for (const [key, button] of Object.entries(view.modeButtons)) {
      button.setAttribute('aria-pressed', String(key === mode));
    }
    view.body.replaceChildren();
    delete view.log;
    delete view.chat;

    if (mode === 'log') buildLogView();
    else buildChatView(refresh);
  }

  function buildHead(agent) {
    const prButton = el('button', 'btn small', TEXT.actions.openPr(state.reviewName));
    const cleanButton = el('button', 'btn small danger', TEXT.actions.clean);
    prButton.type = cleanButton.type = 'button';
    prButton.addEventListener('click', () => agentActions.openPrDialog(agent));
    cleanButton.addEventListener('click', () => agentActions.cleanDialog(agent));
    const buttons = el('div', 'agent-actions');
    buttons.append(prButton, cleanButton);

    const chips = el('div', 'chips');
    const head = el('div', 'agent-head');
    head.append(el('h2', '', agent.name), chips, buttons);
    return { head, chips, cleanButton };
  }

  function buildModes() {
    const modes = el('div', 'modes');
    const modeButtons = {};
    for (const mode of ['chat', 'log']) {
      const button = el('button', 'mode', TEXT.modes[mode]);
      button.type = 'button';
      button.addEventListener('click', () => setMode(mode));
      modeButtons[mode] = button;
      modes.append(button);
    }
    return { modes, modeButtons };
  }

  function openMasterPanel() {
    const head = el('div', 'agent-head');
    head.append(el('h2', '', TEXT.master.tab));
    const body = el('div', 'mode-body');
    panelEl.replaceChildren(head, body);
    state.view = { name: MASTER, master: true, body, modeButtons: {}, mode: 'chat' };
    buildChatView(refresh);
  }

  function openPanel() {
    closeStreams();
    const agent = findEntry(state.active);
    if (!agent) return;
    if (agent.master) return openMasterPanel();

    const { head, chips, cleanButton } = buildHead(agent);
    const { modes, modeButtons } = buildModes();
    const body = el('div', 'mode-body');
    panelEl.replaceChildren(head, modes, body);
    state.view = { chips, name: agent.name, body, modeButtons, mode: null, cleanButton };

    renderChips(agent);
    renderActionButtons(agent);
    loadReview(agent.name);
    setMode(agent.chat || !agent.lastActivity ? 'chat' : 'log');
  }

  function rebuild() {
    const { view } = state;
    if (!view) return;
    const { mode } = view;
    const draft = view.chat?.input.value ?? '';
    openPanel();
    if (state.view && mode !== state.view.mode) setMode(mode);
    if (draft && state.view?.chat) state.view.chat.input.value = draft;
  }

  return { openPanel, renderActionButtons, rebuild };
}
