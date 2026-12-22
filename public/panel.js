import { el } from '/dom.js';
import { MASTER, closeStreams, findEntry, state } from '/state.js';
import { buildChatView } from '/chat.js';
import { buildLogView } from '/log.js';
import { buildDraftView } from '/draft.js';
import { TEXT } from '/text.js';

const panelEl = document.getElementById('panel');

export function createPanel({ gitPanel, refresh, draftActions }) {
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
    const body = el('div', 'mode-body');
    panelEl.replaceChildren(body);
    state.view = { name: MASTER, master: true, body, modeButtons: {}, mode: 'chat' };
    buildChatView(refresh);
  }

  function openDraftPanel() {
    const body = el('div', 'mode-body');
    panelEl.replaceChildren(body);
    state.view = { name: state.active, body, modeButtons: {}, mode: 'chat' };
    buildDraftView(body, draftActions);
  }

  function openPanel() {
    closeStreams();
    const agent = findEntry(state.active);
    if (!agent) return;
    gitPanel.show(agent.master || agent.draft ? null : agent);
    if (agent.master) return openMasterPanel();
    if (agent.draft) return openDraftPanel();

    const { modes, modeButtons } = buildModes();
    const body = el('div', 'mode-body');
    panelEl.replaceChildren(modes, body);
    state.view = { name: agent.name, body, modeButtons, mode: null };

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

  return { openPanel, rebuild };
}
