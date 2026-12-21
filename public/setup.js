// First-run setup screen: what the machine has, and the repository to work on.
// Nothing here asks for a password or a token: it only checks that the sign-ins are done
// and says how to do them when they are not. Text from the server goes in with textContent.

const TEXT = {
  title: 'Welcome',
  intro: 'Two quick steps and you can start working with agents. Nothing is sent anywhere except to your own repository.',
  checks: {
    title: '1. What this computer needs',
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
    title: '2. Your repository',
    provider: 'Where the repository lives',
    gitlabHost: 'GitLab address',
    gitlabHostHint: 'Only for a company-hosted GitLab, for example gitlab.yourcompany.com. Leave empty for gitlab.com.',
    repo: 'Repository address',
    repoPlaceholder: 'https://github.com/you/project.git',
    repoHint: 'The repository the agents will work on. Do not put a password or token in it: sign in with gh or glab instead.',
    base: 'Base branch',
    baseHint: 'Agents start from it, and pull requests go to it.',
    claudeBin: 'Claude Code location',
    claudeBinPlaceholder: 'Optional: the folder that has claude.exe, or the full path to it',
    claudeBinHint: 'Leave empty to use the Claude Code that comes with this project. Set it to use a specific one, or so that "node index.js open" finds it when "claude" is not on your PATH.',
    claudeBinFound: (path) => `Found at ${path}. It was filled in for you.`,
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
};

export async function renderSetup({ root, el, getJson, postJson, defaults }) {
  const page = el('div', 'setup');
  page.append(el('h2', '', TEXT.title), el('p', 'setup-intro', TEXT.intro));

  // ---------- step 1: checks ----------

  const checksList = el('div', 'checks');
  checksList.setAttribute('aria-live', 'polite');
  const recheck = el('button', 'btn', TEXT.checks.recheck);
  recheck.type = 'button';
  const checksCard = el('section', 'setup-card');
  const checksHead = el('div', 'setup-card-head');
  checksHead.append(el('h3', '', TEXT.checks.title), recheck);
  checksCard.append(checksHead, checksList, el('p', 'hint', TEXT.checks.afterFix));

  // ---------- step 2: form ----------

  const form = el('form', 'setup-card');
  form.noValidate = true;

  function field(id, label, control, hint) {
    const wrap = el('div', 'field');
    const labelEl = el('label', '', label);
    labelEl.htmlFor = id;
    control.id = id;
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

  const provider = el('select');
  for (const [value, label] of Object.entries(TEXT.providers)) {
    const option = el('option', '', label);
    option.value = value;
    provider.append(option);
  }
  provider.value = defaults.provider;
  const gitlabHost = input('gitlabHost', '');
  const repo = input('repo', '', TEXT.form.repoPlaceholder);
  const base = input('base', defaults.base);
  const prefix = input('prefix', defaults.prefix);
  const claudeBin = input('claudeBin', '', TEXT.form.claudeBinPlaceholder);

  const claudeHint = el('div', 'hint', TEXT.form.claudeBinHint);
  const claudeField = field('f-claude', TEXT.form.claudeBin, claudeBin);
  claudeField.append(claudeHint);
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
    el('h3', '', TEXT.form.title),
    field('f-provider', TEXT.form.provider, provider),
    hostField,
    field('f-repo', TEXT.form.repo, repo, TEXT.form.repoHint),
    field('f-base', TEXT.form.base, base, TEXT.form.baseHint),
    field('f-prefix', TEXT.form.prefix, prefix, TEXT.form.prefixHint),
    claudeField,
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
      if (run === checkRun) {
        checksList.replaceChildren(...checks.map(checkRow));
        suggestClaude(checks);
      }
    } catch (error) {
      if (run === checkRun) checksList.replaceChildren(el('div', 'check-loading', `${TEXT.checks.failed}: ${error.message}`));
    } finally {
      if (run === checkRun) recheck.disabled = false;
    }
  }

  // Claude Code was found outside the PATH: offer its location, unless the person already typed one
  let claudeTouched = false;
  claudeBin.addEventListener('input', () => (claudeTouched = true));
  function suggestClaude(checks) {
    const suggested = checks.find((check) => check.id === 'claude')?.suggestPath;
    if (!suggested || claudeTouched || claudeBin.value.trim()) return;
    claudeBin.value = suggested;
    claudeHint.textContent = TEXT.form.claudeBinFound(suggested);
  }

  recheck.addEventListener('click', loadChecks);
  claudeBin.addEventListener('change', () => {
    claudeHint.textContent = TEXT.form.claudeBinHint;
    loadChecks();
  });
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
