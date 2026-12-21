import { el } from '/dom.js';
import { closeStreams, state } from '/state.js';
import { loadReview, renderChips } from '/chips.js';
import { ACTIVE_STATES, buildChatView } from '/chat.js';
import { buildLogView } from '/log.js';
import { TEXT } from '/text.js';

const panelEl = document.getElementById('panel');

export function createPanel({ agentActions, refresh }) {
  function renderEmpty() {
    closeStreams();
    state.view = null;
    const create = el('button', 'btn primary', TEXT.empty.create);
    create.type = 'button';
    create.addEventListener('click', () => agentActions.newAgentDialog());

    const box = el('div', 'empty');
    box.append(el('div', 'empty-mark'), el('h2', '', TEXT.empty.title), el('p', '', TEXT.empty.hint), create);
    panelEl.replaceChildren(box);
  }

  function renderActionButtons(agent) {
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

  function openPanel() {
    closeStreams();
    const agent = state.agents.find((a) => a.name === state.active);
    if (!agent) return;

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
    if (!view) {
      renderEmpty();
      return;
    }
    const { mode } = view;
    const draft = view.chat?.input.value ?? '';
    openPanel();
    if (state.view && mode !== state.view.mode) setMode(mode);
    if (draft && state.view?.chat) state.view.chat.input.value = draft;
  }

  return { openPanel, renderEmpty, renderActionButtons, rebuild };
}
