import { el } from '/dom.js';
import { splitCommand } from '/command.js';
import { TEXT } from '/setup-text.js';

const COPIED_MS = 1500;

function setCopyState(button, icon, copied) {
  const label = copied ? TEXT.checks.copied : TEXT.checks.copy;
  icon.className = `terminal-icon ${copied ? 'icon-check' : 'icon-copy'}`;
  button.title = label;
  button.setAttribute('aria-label', label);
}

function createCopyButton(command) {
  const button = el('button', 'terminal-copy');
  button.type = 'button';
  const icon = el('span', 'terminal-icon');
  icon.setAttribute('aria-hidden', 'true');
  button.append(icon);
  setCopyState(button, icon, false);

  button.addEventListener('click', async () => {
    const copied = await navigator.clipboard.writeText(command).then(() => true, () => false);
    if (!copied) return;
    setCopyState(button, icon, true);
    setTimeout(() => setCopyState(button, icon, false), COPIED_MS);
  });
  return button;
}

export function createTerminal(command) {
  const { name, args } = splitCommand(command);
  const code = el('code', 'terminal-code');
  code.append(el('span', 'terminal-prompt', '$'), el('span', 'terminal-command', name));
  if (args) code.append(' ', el('span', 'terminal-args', args));

  const box = el('div', 'terminal');
  box.append(code, createCopyButton(command));
  return box;
}
