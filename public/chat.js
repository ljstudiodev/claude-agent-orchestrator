import { el } from '/dom.js';
import { agentUrl, postJson } from '/api.js';
import { showDialog } from '/dialog.js';
import { renderMarkdown } from '/markdown.js';
import { problemText } from '/problems.js';
import { findEntry, state } from '/state.js';
import { scrollToBottom } from '/scroll.js';
import { TEXT } from '/text.js';

export const ACTIVE_STATES = new Set(['working', 'needs_permission', 'waiting']);

function addItem(chat, node) {
  chat.list.append(node);
  if (chat.following) scrollToBottom();
}

function showNote(chat, text, kind) {
  addItem(chat, el('div', `note ${kind}`, text));
}

function bubble(role, text) {
  const message = el('div', `msg ${role}`);
  const body = el('div', 'bubble');
  if (role === 'assistant') body.append(renderMarkdown(text));
  else body.textContent = text;
  message.append(body);
  return message;
}

function markPermission(chat, permissionId, status, always = false) {
  const card = chat.cards.get(permissionId);
  if (!card) return;
  card.classList.add(status);
  const result = el('div', `permission-result ${status}`, status === 'denied' ? TEXT.chat.denied : always ? TEXT.chat.alwaysAllowed : TEXT.chat.allowed);
  card.querySelector('.permission-buttons')?.replaceWith(result);
}

async function sendAction(action, body) {
  const { chat, name } = state.view ?? {};
  if (!chat) return;
  try {
    await postJson(agentUrl(name, action), body);
  } catch (error) {
    showNote(chat, `${TEXT.chat.requestFailed}: ${problemText(error)}`, 'danger');
  }
}

function buildPermissionCard(chat, event) {
  const card = el('div', 'permission');
  const title = el('div', 'permission-title');
  title.append(el('b', '', event.tool), ` ${TEXT.chat.wantsTo}`);
  const summary = el('code', 'permission-summary', event.summary);
  const more = el('details', 'permission-more');
  more.append(el('summary', '', TEXT.chat.details), el('pre', '', event.detail));

  const allow = el('button', 'btn primary', TEXT.chat.allow);
  const deny = el('button', 'btn', TEXT.chat.deny);
  allow.type = deny.type = 'button';
  allow.addEventListener('click', () => sendAction('permission', { permissionId: event.permissionId, decision: 'allow' }));
  deny.addEventListener('click', () => sendAction('permission', { permissionId: event.permissionId, decision: 'deny' }));
  const buttons = el('div', 'permission-buttons');
  buttons.append(allow);
  if (event.canAlwaysAllow) {
    const always = el('button', 'btn', TEXT.chat.alwaysAllow);
    always.type = 'button';
    always.title = TEXT.chat.alwaysAllowHint;
    always.addEventListener('click', () => sendAction('permission', { permissionId: event.permissionId, decision: 'allow_always' }));
    buttons.append(always);
  }
  buttons.append(deny);

  card.append(title, summary, more, buttons);
  chat.cards.set(event.permissionId, card);
  if (event.status !== 'pending') markPermission(chat, event.permissionId, event.status, event.always);
  return card;
}

function resultNote(event) {
  const parts = [event.isError ? TEXT.chat.failed : TEXT.chat.done];
  if (event.turns) parts.push(TEXT.chat.turns(event.turns));
  if (typeof event.costUsd === 'number') parts.push(`$${event.costUsd.toFixed(3)}`);
  return el('div', `note${event.isError ? ' danger' : ''}`, parts.join(' · '));
}

function renderEvent(chat, event) {
  switch (event.type) {
    case 'user':
      return addItem(chat, bubble('user', event.text));
    case 'assistant_text':
      return addItem(chat, bubble('assistant', event.text));
    case 'tool_use': {
      chat.toolNames.set(event.toolUseId, event.tool);
      const row = el('div', 'tool-row');
      row.append(el('span', 'tool-name', event.tool), el('span', 'detail', event.summary));
      return addItem(chat, row);
    }
    case 'tool_result': {
      if (!event.text) return undefined;
      const box = el('details', `tool-result${event.isError ? ' error' : ''}`);
      const label = `${chat.toolNames.get(event.toolUseId) ?? 'tool'} ${TEXT.chat.output}`;
      box.append(el('summary', '', label), el('pre', '', event.text));
      return addItem(chat, box);
    }
    case 'permission':
      return addItem(chat, buildPermissionCard(chat, event));
    case 'permission_resolved':
      return markPermission(chat, event.permissionId, event.status, event.always);
    case 'session':
      return addItem(chat, el('div', 'note', TEXT.chat.session(event.model, event.auth)));
    case 'result':
      return addItem(chat, resultNote(event));
    case 'error':
      return addItem(chat, el('div', 'note danger', event.message));
    default:
      return undefined;
  }
}

function applyState(chat, chatState) {
  chat.state = chatState;
  const active = ACTIVE_STATES.has(chatState);
  chat.status.className = `chat-status ${chatState}`;
  const shown = chatState === 'idle' && chat.hasHistory ? 'stopped' : chatState;
  chat.status.textContent = TEXT.chat.states[shown] ?? shown;
  chat.interrupt.hidden = chat.stop.hidden = !active;
  chat.reset.hidden = !(state.view?.master && chat.hasHistory && chatState !== 'working' && chatState !== 'needs_permission');
  chat.interrupt.disabled = chatState !== 'working';

  const master = state.view?.master;
  chat.label.textContent = master ? TEXT.master.label : active ? TEXT.chat.messageLabel : TEXT.chat.taskLabel;
  chat.input.placeholder = master ? TEXT.master.placeholder : active ? TEXT.chat.messagePlaceholder : TEXT.chat.taskPlaceholder;
  chat.input.setAttribute('aria-label', chat.label.textContent);
  chat.submit.textContent = master || active ? TEXT.chat.send : chatState === 'idle' ? TEXT.chat.start : TEXT.chat.again;
}

export function openChatStream() {
  state.chatSource?.close();
  const { chat, name } = state.view;
  const source = new EventSource(agentUrl(name, 'chat'));
  state.chatSource = source;
  const isCurrent = () => state.view?.chat === chat;

  source.addEventListener('init', (message) => {
    if (!isCurrent()) return;
    const data = JSON.parse(message.data);
    chat.list.replaceChildren();
    chat.cards.clear();
    chat.toolNames.clear();
    for (const event of data.events) renderEvent(chat, event);
    chat.hasHistory = data.events.length > 0;
    applyState(chat, data.state);
    scrollToBottom();
  });
  source.addEventListener('event', (message) => {
    if (!isCurrent()) return;
    chat.hasHistory = true;
    renderEvent(chat, JSON.parse(message.data));
  });
  source.addEventListener('state', (message) => {
    if (isCurrent()) applyState(chat, JSON.parse(message.data));
  });
}

async function submitComposer(chat, refresh) {
  const text = chat.input.value.trim();
  if (!text) return;

  const starting = !ACTIVE_STATES.has(chat.state);
  chat.submit.disabled = true;
  try {
    await postJson(agentUrl(state.view.name, starting ? 'start' : 'message'), starting ? { task: text } : { text });
    chat.input.value = '';
    if (starting && state.view?.chat === chat) openChatStream();
    refresh();
  } catch (error) {
    showNote(chat, `${TEXT.chat.requestFailed}: ${problemText(error)}`, 'danger');
  } finally {
    chat.submit.disabled = false;
    chat.input.focus();
  }
}

function confirmReset(chat, refresh) {
  showDialog({
    title: TEXT.master.resetTitle,
    body: [el('p', '', TEXT.master.resetText)],
    confirmLabel: TEXT.master.resetSubmit,
    busyLabel: TEXT.master.resetBusy,
    danger: true,
    onConfirm: async () => {
      await postJson(agentUrl(state.view.name, 'reset'), {});
      if (state.view?.chat !== chat) return;
      state.chatSource?.close();
      chat.list.replaceChildren(masterIntro());
      chat.cards.clear();
      chat.toolNames.clear();
      chat.hasHistory = false;
      applyState(chat, 'idle');
      refresh();
    },
  });
}

function masterIntro() {
  const box = el('div', 'empty');
  box.append(el('div', 'empty-mark'), el('h2', '', TEXT.master.title), el('p', '', TEXT.master.hint));
  return box;
}

function buildHeaderBar(status, reset, interrupt, stop) {
  const actions = el('div', 'chat-actions');
  actions.append(reset, interrupt, stop);
  const bar = el('div', 'log-bar');
  bar.append(status, actions);
  return bar;
}

function buildComposer() {
  const composer = el('form', 'composer');
  const input = el('textarea');
  input.rows = 3;
  const label = el('label', 'sr-only');
  const submit = el('button', 'btn primary');
  submit.type = 'submit';
  composer.append(label, input, submit);
  return { composer, input, label, submit };
}

export function buildChatView(refresh) {
  const { view } = state;
  const status = el('span', 'chat-status', '');
  const interrupt = el('button', 'btn', TEXT.chat.interrupt);
  const stop = el('button', 'btn danger', TEXT.chat.stop);
  const reset = el('button', 'btn', TEXT.master.reset);
  interrupt.type = stop.type = reset.type = 'button';
  reset.hidden = true;

  const list = el('div', 'chat');
  list.tabIndex = 0;
  list.setAttribute('aria-label', `${TEXT.log.ariaLabel} ${view.master ? TEXT.master.tab : view.name}`);
  list.setAttribute('aria-live', 'polite');

  const { composer, input, label, submit } = buildComposer();
  const card = el('div', 'log-card');
  card.append(buildHeaderBar(status, reset, interrupt, stop), list, composer);
  view.body.replaceChildren(card);

  const chat = {
    state: null,
    list,
    status,
    input,
    label,
    submit,
    reset,
    interrupt,
    stop,
    hasHistory: false,
    following: true,
    cards: new Map(),
    toolNames: new Map(),
  };
  view.chat = chat;

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });
  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    submitComposer(chat, refresh);
  });
  interrupt.addEventListener('click', () => sendAction('interrupt', {}));
  stop.addEventListener('click', () => sendAction('stop', {}));
  reset.addEventListener('click', () => confirmReset(chat, refresh));

  const agent = findEntry(view.name);
  applyState(chat, agent?.chat?.state ?? 'idle');
  if (agent?.chat) openChatStream();
  else if (view.master) list.append(masterIntro());
}
