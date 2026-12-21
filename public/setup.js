// First-run setup screen: what the machine has, and the repository to work on.
// Nothing here asks for a password or a token: it only checks that the sign-ins are done
// and says how to do them when they are not. Text from the server goes in with textContent.

import { localize } from '/i18n.js';
import { createSelect } from '/select.js';

const TEXT = localize('setup', {
  title: 'Welcome',
  intro: 'Two quick steps and you can start working with agents. Nothing is sent anywhere except to your own repository.',
  checks: {
    title: 'What this computer needs',
    loading: 'Checking…',
    recheck: 'Check again',
    optional: 'optional',
    failed: 'Could not run the checks',
    icons: { ok: '✓', warn: '!', fail: '✗' },
    states: { ok: 'ready', warn: 'optional step missing', fail: 'needs attention' },
    copy: 'Copy',
    copied: 'Copied',
    afterFix: 'Ran a command? Press "Check again".',
  },
  form: {
    title: 'Your repository',
    provider: 'Where the repository lives',
    gitlabHost: 'GitLab address',
    gitlabHostHint: 'Only for a company-hosted GitLab, for example gitlab.yourcompany.com. Leave empty for gitlab.com.',
    repo: 'Repository address',
    repoPlaceholder: 'https://github.com/you/project.git',
    repoHint: 'The repository the agents will work on. Do not put a password or token in it: sign in with gh or glab instead.',
    base: 'Base branch',
    baseHint: 'Agents start from it, and pull requests go to it.',
    advanced: 'Advanced',
    claudeBin: 'Claude Code to use',
    claudeBinPlaceholder: 'Leave empty to use the one that comes with the project',
    claudeBinHint: 'The dashboard and "node index.js open" both use the Claude Code that comes with this project. Fill this in only to use a specific one: the folder that has claude.exe, or the full path to it.',
    prefix: 'Work branch prefix',
    prefixHint: 'Each task gets its own branch, for example feature/my-task.',
    test: 'Test access',
    save: 'Save and continue',
    testing: 'Testing…',
    saving: 'Saving…',
    saved: 'Saved. Opening the dashboard…',
    requestFailed: 'The request failed',
    writes: 'This creates a .env file in the project folder. It never contains passwords or tokens.',
  },
  providers: { github: 'GitHub', gitlab: 'GitLab' },
});

// A step title: the number in a small amber badge, then the words
function cardTitle(number, text) {
  const title = document.createElement('h3');
  const badge = document.createElement('span');
  badge.className = 'step-badge';
  badge.textContent = String(number);
  badge.setAttribute('aria-hidden', 'true'); // decorative: the heading order already tells the step
  title.append(badge, text);
  return title;
}

export async function renderSetup({ root, el, getJson, postJson, defaults }) {
  const page = el('div', 'setup');
  const head = el('div', 'setup-head');
  head.append(el('h2', '', TEXT.title), el('p', 'setup-intro', TEXT.intro));
  page.append(head);

  // ---------- step 1: checks ----------

  const checksList = el('div', 'checks');
  checksList.setAttribute('aria-live', 'polite');
  const recheck = el('button', 'btn', TEXT.checks.recheck);
  recheck.type = 'button';
  const checksCard = el('section', 'setup-card');
  const checksHead = el('div', 'setup-card-head');
  checksHead.append(cardTitle(1, TEXT.checks.title), recheck);
  checksCard.append(checksHead, checksList, el('p', 'hint', TEXT.checks.afterFix));

  // ---------- step 2: form ----------

  const form = el('form', 'setup-card');
  form.noValidate = true;

  function field(id, label, control, hint) {
    const wrap = el('div', 'field');
    const labelEl = el('label', '', label);
    labelEl.htmlFor = id;
    (control.labelTarget ?? control).id = id; // a custom control says which of its parts the label belongs to
    wrap.append(labelEl, control);
    if (hint) wrap.append(el('div', 'hint', hint));
    return wrap;
  }
  function input(name, value, placeholder) {
    const control = el('input');
    control.type = 'text';
    control.name = name;
    control.value = value ?? '';
    control.autocomplete = 'off';
    control.spellcheck = false;
    if (placeholder) control.placeholder = placeholder;
    return control;
  }

  const provider = createSelect({
    options: Object.entries(TEXT.providers).map(([value, label]) => ({ value, label })),
    value: defaults.provider,
  });
  const gitlabHost = input('gitlabHost', '');
  const repo = input('repo', '', TEXT.form.repoPlaceholder);
  const base = input('base', defaults.base);
  const prefix = input('prefix', defaults.prefix);
  const claudeBin = input('claudeBin', '', TEXT.form.claudeBinPlaceholder);

  const claudeField = field('f-claude', TEXT.form.claudeBin, claudeBin, TEXT.form.claudeBinHint);
  const advanced = el('details', 'advanced');
  advanced.append(el('summary', '', TEXT.form.advanced), claudeField);
  const hostField = field('f-host', TEXT.form.gitlabHost, gitlabHost, TEXT.form.gitlabHostHint);
  hostField.hidden = provider.value !== 'gitlab';

  const result = el('div', 'result');
  result.setAttribute('role', 'status');
  const test = el('button', 'btn', TEXT.form.test);
  test.type = 'button';
  const save = el('button', 'btn primary', TEXT.form.save);
  save.type = 'submit';
  const buttons = el('div', 'setup-buttons');
  buttons.append(test, save);

  form.append(
    cardTitle(2, TEXT.form.title),
    field('f-provider', TEXT.form.provider, provider),
    hostField,
    field('f-repo', TEXT.form.repo, repo, TEXT.form.repoHint),
    field('f-base', TEXT.form.base, base, TEXT.form.baseHint),
    field('f-prefix', TEXT.form.prefix, prefix, TEXT.form.prefixHint),
    advanced,
    buttons,
    result,
    el('p', 'hint', TEXT.form.writes),
  );

  page.append(checksCard, form);
  root.replaceChildren(page);

  // ---------- behaviour ----------

  const values = () => ({
    repo: repo.value,
    base: base.value,
    prefix: prefix.value,
    provider: provider.value,
    gitlabHost: provider.value === 'gitlab' ? gitlabHost.value : '',
    claudeBin: claudeBin.value,
  });

  function showResult(message, kind) {
    result.className = `result ${kind ?? ''}`;
    result.textContent = message;
  }

  function checkRow(check) {
    const row = el('div', `check ${check.status}`);
    const icon = el('span', 'check-icon', TEXT.checks.icons[check.status] ?? '?');
    icon.setAttribute('role', 'img');
    icon.setAttribute('aria-label', TEXT.checks.states[check.status] ?? check.status);

    const body = el('div', 'check-body');
    const title = el('div', 'check-title', check.label);
    if (!check.required) title.append(' ', el('span', 'tag', TEXT.checks.optional));
    body.append(title, el('div', 'check-detail', check.detail));

    if (check.fix) {
      const fix = el('div', 'fix');
      fix.append(el('code', '', check.fix));
      const copy = el('button', 'btn small', TEXT.checks.copy);
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(check.fix);
          copy.textContent = TEXT.checks.copied;
          setTimeout(() => (copy.textContent = TEXT.checks.copy), 1500);
        } catch {
          // clipboard not available: the command is on screen to select
        }
      });
      fix.append(copy);
      body.append(fix);
    }
    row.append(icon, body);
    return row;
  }

  // Only the latest answer is shown, even if an older request finishes later
  let checkRun = 0;
  async function loadChecks() {
    const run = ++checkRun;
    checksList.replaceChildren(el('div', 'check-loading', TEXT.checks.loading));
    recheck.disabled = true;

    const query = new URLSearchParams({ provider: provider.value });
    if (provider.value === 'gitlab' && gitlabHost.value.trim()) query.set('gitlabHost', gitlabHost.value.trim());
    if (claudeBin.value.trim()) query.set('claudeBin', claudeBin.value.trim());
    try {
      const { checks } = await getJson(`/api/setup/checks?${query}`);
      if (run === checkRun) checksList.replaceChildren(...checks.map(checkRow));
    } catch (error) {
      if (run === checkRun) checksList.replaceChildren(el('div', 'check-loading', `${TEXT.checks.failed}: ${error.message}`));
    } finally {
      if (run === checkRun) recheck.disabled = false;
    }
  }

  recheck.addEventListener('click', loadChecks);
  claudeBin.addEventListener('change', loadChecks);
  provider.addEventListener('change', () => {
    hostField.hidden = provider.value !== 'gitlab';
    loadChecks();
  });
  gitlabHost.addEventListener('change', loadChecks);

  async function send(action, busyText) {
    test.disabled = save.disabled = true;
    showResult(busyText);
    try {
      return await postJson(`/api/setup/${action}`, values());
    } finally {
      test.disabled = save.disabled = false;
    }
  }

  test.addEventListener('click', async () => {
    try {
      const outcome = await send('test', TEXT.form.testing);
      showResult(outcome.message, outcome.ok ? 'ok' : 'error');
    } catch (error) {
      showResult(`${TEXT.form.requestFailed}: ${error.message}`, 'error');
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await send('save', TEXT.form.saving);
      showResult(TEXT.form.saved, 'ok');
      test.disabled = save.disabled = true;
      // The server is now the normal dashboard: load it
      setTimeout(() => location.reload(), 600);
    } catch (error) {
      showResult(error.message, 'error');
    }
  });

  loadChecks();
  repo.focus();
}
