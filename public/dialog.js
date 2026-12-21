// A modal dialog on top of the browser's own <dialog>: focus stays inside it, Esc closes it,
// and it cannot be closed while its action is running. Text goes in with textContent only.

import { localize } from '/i18n.js';

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const TEXT = localize('dialog', { cancel: 'Cancel', showDetails: 'Show what git said' });

let counter = 0;

/**
 * @param {object} options
 * @param {string} options.title
 * @param {Node[]} [options.body]            what goes between the title and the buttons
 * @param {string} options.confirmLabel
 * @param {string} [options.busyLabel]       the confirm button while the action runs
 * @param {string} [options.busyNote]        a line shown while the action runs (e.g. "this can take a while")
 * @param {string} [options.cancelLabel]
 * @param {boolean} [options.danger]         the confirm button looks dangerous
 * @param {boolean} [options.confirmDisabled]
 * @param {(controller) => Promise<void>} options.onConfirm  throw an Error to show it inside the dialog;
 *        an error may carry .details (what git printed), shown folded
 * @returns {{close(): void, setConfirmEnabled(enabled: boolean): void, submit(): void}}
 */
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

  // Cancel comes first in the page order, so it is the first thing focused in a dangerous dialog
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
  // Esc, and a click on the backdrop, must not interrupt a clone or a push halfway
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
      message.textContent = error.message;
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
