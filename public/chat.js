import { el } from '/dom.js';
import { hero } from '/hero.js';
import { createAttachments, fileNames } from '/attachments.js';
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

function bubble(role, text, attachments) {
  const message = el('div', `msg ${role}`);
  const body = el('div', 'bubble');
  if (role === 'assistant') body.append(renderMarkdown(text));
  else body.textContent = text;
  if (attachments) body.append(fileNames(attachments));
  message.append(body);
  return message;
}

function currentToolGroup(chat) {
  const last = chat.list.lastElementChild;
  if (last?.classList.contains('tool-group')) return chat.group;

  const node = el('div', 'tool-group');
  const header = el('button', 'tool-group-header');
  header.type = 'button';
  header.setAttribute('aria-expanded', 'false');
  header.hidden = true;
  const count = el('span', 'tool-group-count');
  const latest = el('span', 'detail');
  header.append(count, latest);
  const body = el('div', 'tool-group-body');
  header.addEventListener('click', () => {
    const open = node.classList.toggle('open');
    header.setAttribute('aria-expanded', String(open));
  });
  node.append(header, body);
  chat.group = { node, header, count, latest, body, size: 0 };
  addItem(chat, node);
  return chat.group;
}

function addToolUse(chat, event) {
  const group = currentToolGroup(chat);
  const row = el('div', 'tool-row');
  row.append(el('span', 'tool-name', event.tool), el('span', 'detail', event.summary));
  const item = el('div', 'tool-item');
  item.append(row);
  group.body.append(item);
  chat.toolItems.set(event.toolUseId, item);

  group.size++;
  group.count.textContent = TEXT.chat.tools(group.size);
  group.latest.textContent = `${event.tool} ${event.summary}`;
  group.header.hidden = group.size < 2;
  group.node.classList.toggle('many', group.size > 1);
  if (chat.following) scrollToBottom();
}

function addToolResult(chat, event) {
  if (!event.text) return;
  const box = el('details', `tool-result${event.isError ? ' error' : ''}`);
  const label = `${chat.toolNames.get(event.toolUseId) ?? 'tool'} ${TEXT.chat.output}`;
  box.append(el('summary', '', label), el('pre', '', event.text));
  const item = chat.toolItems.get(event.toolUseId);
  if (!item) return addItem(chat, box);
  item.append(box);
  if (event.isError) item.closest('.tool-group').classList.add('has-error');
  if (chat.following) scrollToBottom();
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
  const title = el('div', 'permission-header');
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

  const body = el('div', 'permission-body');
  body.append(summary, more);
  const footer = el('div', 'permission-footer');
  footer.append(buttons);

  card.append(title, body, footer);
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

function addCost(chat, costUsd) {
  if (typeof costUsd !== 'number') return;
  if (costUsd < chat.cost.last) chat.cost.base += chat.cost.last;
  chat.cost.last = costUsd;
  showCost(chat);
}

function showContext(chat, tokens) {
  chat.context.hidden = !tokens;
  if (tokens) chat.context.textContent = TEXT.chat.context(tokens < 1000 ? String(tokens) : `${Math.round(tokens / 1000)}k`);
}

function resetCost(chat) {
  showContext(chat);
  chat.cost = { base: 0, last: 0 };
  showCost(chat);
}

function showCost(chat) {
  chat.spent.hidden = !(chat.cost.base + chat.cost.last);
  chat.spent.textContent = TEXT.chat.spent(`$${(chat.cost.base + chat.cost.last).toFixed(2)}`);
}

function renderEvent(chat, event) {
  switch (event.type) {
    case 'user':
      return addItem(chat, bubble('user', event.text, event.attachments));
    case 'assistant_text':
      return addItem(chat, bubble('assistant', event.text));
    case 'tool_use': {
      chat.toolNames.set(event.toolUseId, event.tool);
      return addToolUse(chat, event);
    }
    case 'tool_result':
      return addToolResult(chat, event);
    case 'permission':
      return addItem(chat, buildPermissionCard(chat, event));
    case 'permission_resolved':
      return markPermission(chat, event.permissionId, event.status, event.always);
    case 'session':
      return addItem(chat, el('div', 'note', TEXT.chat.session(event.model, event.auth)));
    case 'result':
      addCost(chat, event.costUsd);
      showContext(chat, event.contextTokens);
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
  const busy = chatState === 'working' || chatState === 'needs_permission';
  chat.interrupt.hidden = chat.stop.hidden = !busy;
  chat.status.hidden = !busy && chatState !== 'error';
  chat.reset.hidden = !(chat.hasHistory && chatState !== 'working' && chatState !== 'needs_permission');
  chat.interrupt.disabled = chatState !== 'working';
  chat.info.hidden = !chat.hasHistory;
  chat.bar.hidden = !chat.hasHistory && !busy;

  const master = state.view?.master;
  chat.label.textContent = master ? TEXT.master.label : active ? TEXT.chat.messageLabel : TEXT.chat.taskLabel;
  chat.input.placeholder = master ? (chat.fresh ? TEXT.master.freshPlaceholder : TEXT.master.placeholder) : active ? TEXT.chat.messagePlaceholder : TEXT.chat.taskPlaceholder;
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
    setFresh(chat, false);
    chat.list.replaceChildren();
    chat.cards.clear();
    chat.toolNames.clear();
    chat.toolItems.clear();
    resetCost(chat);
    for (const event of data.events) renderEvent(chat, event);
    chat.hasHistory = data.events.length > 0;
    if (state.view.master && !chat.hasHistory) setFresh(chat, true);
    applyState(chat, data.state);
    scrollToBottom();
  });
  source.addEventListener('event', (message) => {
    if (!isCurrent()) return;
    const first = !chat.hasHistory;
    if (chat.fresh) setFresh(chat, false);
    chat.hasHistory = true;
    if (first) applyState(chat, chat.state);
    renderEvent(chat, JSON.parse(message.data));
  });
  source.addEventListener('state', (message) => {
    if (isCurrent()) applyState(chat, JSON.parse(message.data));
  });
}

async function submitComposer(chat, refresh) {
  const text = chat.input.value.trim();
  if (!text && !chat.attach.count) return;

  const starting = !ACTIVE_STATES.has(chat.state);
  chat.submit.disabled = true;
  try {
    const attachments = await chat.attach.payload();
    await postJson(agentUrl(state.view.name, starting ? 'start' : 'message'), { [starting ? 'task' : 'text']: text, attachments });
    chat.input.value = '';
    chat.attach.clear();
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
  const { master } = state.view;
  showDialog({
    title: master ? TEXT.master.resetTitle : TEXT.chat.closeTitle,
    body: [el('p', '', master ? TEXT.master.resetText : TEXT.chat.closeText)],
    confirmLabel: master ? TEXT.master.resetSubmit : TEXT.chat.close,
    busyLabel: master ? TEXT.master.resetBusy : TEXT.chat.closeBusy,
    danger: true,
    onConfirm: async () => {
      await postJson(agentUrl(state.view.name, 'reset'), {});
      if (state.view?.chat !== chat) return;
      state.chatSource?.close();
      chat.list.replaceChildren();
      if (master) setFresh(chat, true);
      chat.cards.clear();
      chat.toolNames.clear();
      chat.toolItems.clear();
    chat.toolItems.clear();
      chat.hasHistory = false;
      resetCost(chat);
      applyState(chat, 'idle');
      refresh();
    },
  });
}

function setFresh(chat, fresh) {
  if (fresh) {
    chat.list.replaceChildren(hero(Math.random(), chat.composer));
    chat.input.placeholder = TEXT.master.freshPlaceholder;
  } else if (chat.fresh) {
    chat.foot.append(chat.composer);
    chat.list.replaceChildren();
  }
  chat.fresh = fresh;
  chat.foot.hidden = fresh;
  chat.input.rows = fresh ? 4 : 3;
}

function buildStatusLine(status, spent, context, reset, interrupt, stop) {
  const info = el('span', 'chat-info');
  info.append(spent, context);
  const actions = el('div', 'chat-actions');
  actions.append(interrupt, stop, reset);
  const bar = el('div', 'chat-line');
  bar.append(status, info, actions);
  return { bar, info };
}

function buildComposer() {
  const composer = el('form', 'composer');
  const input = el('textarea');
  input.rows = 3;
  const label = el('label', 'sr-only');
  const submit = el('button', 'btn primary');
  submit.type = 'submit';
  const attach = createAttachments(input);
  composer.append(label, attach.box, submit);
  return { composer, input, label, submit, attach };
}

export function buildChatView(refresh) {
  const { view } = state;
  const status = el('span', 'chat-status', '');
  const interrupt = el('button', 'btn small', TEXT.chat.interrupt);
  const stop = el('button', 'btn small danger', TEXT.chat.stop);
  const reset = el('button', 'chat-reset', view.master ? TEXT.master.reset : TEXT.chat.close);
  interrupt.type = stop.type = reset.type = 'button';
  reset.hidden = true;

  const list = el('div', 'chat');
  list.tabIndex = 0;
  list.setAttribute('aria-label', `${TEXT.log.ariaLabel} ${view.master ? TEXT.master.tab : view.name}`);
  list.setAttribute('aria-live', 'polite');

  const { composer, input, label, submit, attach } = buildComposer();
  const spent = el('b', 'chat-spent');
  spent.title = TEXT.chat.spentHint;
  const context = el('span', 'chat-context');
  context.title = TEXT.chat.contextHint;
  context.hidden = true;
  const { bar, info } = buildStatusLine(status, spent, context, reset, interrupt, stop);
  const card = el('div', 'log-card');
  const foot = el('div', 'chat-foot');
  foot.append(bar, composer);
  card.append(list, foot);
  view.body.replaceChildren(card);

  const chat = {
    state: null,
    list,
    status,
    spent,
    context,
    info,
    bar,
    cost: { base: 0, last: 0 },
    input,
    attach,
    composer,
    foot,
    fresh: false,
    label,
    submit,
    reset,
    interrupt,
    stop,
    hasHistory: false,
    following: true,
    cards: new Map(),
    toolNames: new Map(),
    toolItems: new Map(),
    group: null,
  };
  view.chat = chat;
  showCost(chat);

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
  else if (view.master) setFresh(chat, true);
}
