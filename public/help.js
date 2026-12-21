import { el } from '/dom.js';

let openHelp = null;
let nextId = 0;

function closeOpen() {
  if (!openHelp) return;
  openHelp.tip.hidden = true;
  openHelp.button.setAttribute('aria-expanded', 'false');
  openHelp = null;
}

document.addEventListener('pointerdown', (event) => {
  if (openHelp && !openHelp.root.contains(event.target)) closeOpen();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !openHelp) return;
  const { button } = openHelp;
  closeOpen();
  button.focus();
});

export function createHelp(text, label) {
  const root = el('span', 'help');
  const button = el('button', 'help-button', '?');
  const tip = el('div', 'tip help-tip', text);
  tip.id = `help-tip-${nextId++}`;
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;

  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-describedby', tip.id);
  button.addEventListener('click', () => {
    const wasOpen = openHelp?.button === button;
    closeOpen();
    if (wasOpen) return;
    tip.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    openHelp = { root, button, tip };
  });

  root.append(button, tip);
  return root;
}
