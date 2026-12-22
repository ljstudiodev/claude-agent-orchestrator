import { localize } from '/i18n.js';
import { problemText } from '/problems.js';

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const TEXT = localize('dialog', { cancel: 'Cancel', showDetails: 'Show what git said' });

let counter = 0;

export function showDialog({
  title,
  body = [],
  confirmLabel,
  busyLabel = '…',
  busyNote = '',
  cancelLabel = TEXT.cancel,
  danger = false,
  confirmDisabled = false,
  onConfirm,
}) {
  const id = `dialog-${++counter}`;
  const dialog = h('dialog', 'dialog');
  dialog.setAttribute('aria-labelledby', `${id}-title`);

  const form = h('form', 'dialog-form');
  const heading = h('h3', '', title);
  heading.id = `${id}-title`;

  const content = h('div', 'dialog-body');
  content.append(...body);

  const note = h('p', 'dialog-note', busyNote);
  note.hidden = true;
  const message = h('div', 'dialog-message');
  message.setAttribute('role', 'alert');
  message.hidden = true;
  const detailsBox = h('details', 'dialog-details');
  detailsBox.hidden = true;
  const detailsText = h('pre');
  detailsBox.append(h('summary', '', TEXT.showDetails), detailsText);

  const cancel = h('button', 'btn', cancelLabel);
  cancel.type = 'button';
  const confirm = h('button', `btn ${danger ? 'danger-solid' : 'primary'}`, confirmLabel);
  confirm.type = 'submit';
  confirm.disabled = confirmDisabled;
  const buttons = h('div', 'dialog-buttons');
  buttons.append(cancel, confirm);

  form.append(heading, content, note, message, detailsBox, buttons);
  dialog.append(form);

  let busy = false;
  let enabled = !confirmDisabled;

  const controller = {
    close() {
      if (dialog.open) dialog.close();
    },
    setConfirmEnabled(value) {
      enabled = value;
      if (!busy) confirm.disabled = !enabled;
    },
    submit() {
      form.requestSubmit();
    },
  };

  cancel.addEventListener('click', () => controller.close());
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && !busy) controller.close();
  });
  dialog.addEventListener('close', () => dialog.remove());

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !enabled) return;

    busy = true;
    message.hidden = true;
    detailsBox.hidden = true;
    note.hidden = !busyNote;
    cancel.disabled = true;
    confirm.disabled = true;
    confirm.textContent = busyLabel;
    dialog.setAttribute('aria-busy', 'true');

    try {
      await onConfirm(controller);
      busy = false;
      controller.close();
    } catch (error) {
      busy = false;
      message.textContent = problemText(error);
      message.hidden = false;
      if (error.details) {
        detailsText.textContent = error.details;
        detailsBox.hidden = false;
      }
    } finally {
      busy = false;
      note.hidden = true;
      cancel.disabled = false;
      confirm.disabled = !enabled;
      confirm.textContent = confirmLabel;
      dialog.removeAttribute('aria-busy');
    }
  });

  document.body.append(dialog);
  dialog.showModal();
  return controller;
}
