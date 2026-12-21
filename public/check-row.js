import { el } from '/dom.js';
import { describe } from '/messages.js';
import { TEXT, messageTable } from '/setup-text.js';
import { createTerminal } from '/terminal.js';

const PENDING_COMMAND_MIN_HEIGHT = 80;
const PROVIDER_CLI = {
  github: { tool: 'gh', login: 'gh auth login' },
  gitlab: { tool: 'glab', login: 'glab auth login' },
};

function checkTitle(label, required) {
  const title = el('div', 'check-title', label);
  if (!required) title.append(' ', el('span', 'tag', TEXT.checks.optional));
  return title;
}

function statusIcon(label) {
  const icon = el('span', 'check-icon');
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', label);
  return icon;
}

export function checkRow(check) {
  const icon = statusIcon(TEXT.checks.states[check.status] ?? check.status);
  icon.textContent = TEXT.checks.icons[check.status] ?? '?';

  const body = el('div', 'check-body');
  const detail = describe(check, { messages: messageTable(), sources: TEXT.checks.sources });
  body.append(checkTitle(check.label, check.required), el('div', 'check-detail', detail));
  if (check.fix) body.append(createTerminal(check.fix));

  const row = el('div', `check ${check.status}`);
  row.append(icon, body);
  return row;
}

export function pendingProviderRow(provider, height) {
  const cli = PROVIDER_CLI[provider];
  const body = el('div', 'check-body');
  body.append(checkTitle(`${cli.tool} (${TEXT.providers[provider]} CLI)`, false), el('div', 'check-detail', TEXT.checks.loading));

  if (height > PENDING_COMMAND_MIN_HEIGHT) {
    const command = createTerminal(cli.login);
    command.classList.add('terminal-pending');
    command.querySelector('.terminal-copy').disabled = true;
    body.append(command);
  }

  const row = el('div', 'check loading');
  row.style.height = `${height}px`;
  row.setAttribute('aria-busy', 'true');
  row.append(statusIcon(TEXT.checks.loading), body);
  return row;
}

export const loadingRow = () => el('div', 'check-loading', TEXT.checks.loading);
