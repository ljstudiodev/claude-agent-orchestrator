import { el } from '/dom.js';
import { createAttachments, fileNames } from '/attachments.js';
import { postJson } from '/api.js';
import { problemText } from '/problems.js';
import { state } from '/state.js';
import { hero } from '/hero.js';
import { TEXT } from '/text.js';

function intro(composer, error) {
  const box = hero(state.draft.phrase, composer);
  if (error) composer.before(el('div', 'note danger', error));
  return box;
}

function pending(task, names) {
  const message = el('div', 'msg user');
  const bubble = el('div', 'bubble', task);
  if (names.length) bubble.append(fileNames(names));
  message.append(bubble);
  return [message, el('div', 'note', TEXT.draft.creating)];
}

export function buildDraftView(body, { onCreated }) {
  const list = el('div', 'chat');
  const composer = el('form', 'composer');
  const input = el('textarea');
  input.rows = 4;
  input.placeholder = TEXT.draft.placeholder;
  input.setAttribute('aria-label', TEXT.chat.taskLabel);
  input.value = state.draft.text;
  const attach = createAttachments(input, state.draft.files);
  composer.append(attach.box);

  const card = el('div', 'log-card');
  card.append(list);
  body.replaceChildren(card);

  const show = () => {
    const { busy, text, error } = state.draft;
    list.replaceChildren(...(busy ? pending(text, attach.names()) : [intro(composer, error)]));
    input.disabled = busy;
  };

  async function create() {
    const { draft } = state;
    const task = input.value.trim();
    if ((!task && !attach.count) || draft.busy) return;
    Object.assign(draft, { busy: true, text: task, error: '' });
    show();
    try {
      const attachments = await attach.payload();
      const { name } = await postJson('/api/agents', { task, attachments });
      await onCreated(name, draft);
    } catch (error) {
      Object.assign(draft, { busy: false, error: `${TEXT.chat.requestFailed}: ${problemText(error)}` });
      if (state.draft === draft) state.view?.redraw?.();
    }
  }

  input.addEventListener('input', () => {
    state.draft.text = input.value;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });
  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    create();
  });

  state.view.redraw = () => {
    input.value = state.draft.text;
    show();
  };
  show();
  if (!state.draft.busy) input.focus({ preventScroll: true });
}
