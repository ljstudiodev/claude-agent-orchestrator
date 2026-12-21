import { el } from '/dom.js';
import { TEXT } from '/text.js';

const toasts = document.getElementById('toasts');
const LINK_MS = 20000;
const PLAIN_MS = 6000;

export function notify(kind, text, link) {
  const toast = el('div', `toast ${kind}`);
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toast.append(el('span', '', text));

  if (link && /^https:\/\//.test(link.href)) {
    const anchor = el('a', '', link.label);
    anchor.href = link.href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    toast.append(anchor);
  }

  const close = el('button', 'toast-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', TEXT.actions.dismiss);
  close.addEventListener('click', () => toast.remove());
  toast.append(close);

  toasts.append(toast);
  setTimeout(() => toast.remove(), link ? LINK_MS : PLAIN_MS);
}
