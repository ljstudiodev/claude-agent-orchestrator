import { postJson } from '/api.js';
import { el } from '/dom.js';
import { createChoice } from '/choice.js';
import { onLanguageChange } from '/i18n.js';
import { describe } from '/messages.js';
import { createAccessTest } from '/repo-access.js';
import { createChecksCard } from '/checks-card.js';
import { cardTitle, field, textInput } from '/setup-fields.js';
import { TEXT, messageTable } from '/setup-text.js';

const FORM_ID = 'setup-form';
const RELOAD_DELAY_MS = 600;

const say = (item) => describe(item, { messages: messageTable() });

function createInputs(restore, defaults) {
  return {
    provider: createChoice({
      options: Object.entries(TEXT.providers).map(([value, label]) => ({ value, label, icon: `icon-${value}` })),
      value: restore?.provider ?? defaults.provider,
    }),
    gitlabHost: textInput('gitlabHost', restore?.gitlabHost),
    repo: textInput('repo', restore?.repo, TEXT.form.repoPlaceholder),
    base: textInput('base', restore?.base ?? defaults.base),
    prefix: textInput('prefix', restore?.prefix ?? defaults.prefix),
    claudeBin: textInput('claudeBin', restore?.claudeBin, TEXT.form.claudeBinPlaceholder),
  };
}

function createSaveButton(actions) {
  const save = el('button', 'btn small primary', TEXT.form.save);
  save.type = 'submit';
  save.setAttribute('form', FORM_ID);

  const tip = el('span', 'tip tip-up', TEXT.form.writes);
  tip.id = 'save-tip';
  tip.setAttribute('role', 'tooltip');
  save.setAttribute('aria-describedby', tip.id);

  const host = el('span', 'tip-host');
  host.append(save, tip);
  actions.replaceChildren(host);
  return save;
}

function createResult(restore) {
  const node = el('div', 'result');
  node.setAttribute('role', 'status');
  let last = null;

  function show(compose, kind) {
    last = { compose, kind };
    node.className = `result ${kind ?? ''}`;
    node.textContent = compose();
    node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  if (restore) show(restore.compose, restore.kind);
  return { node, show, snapshot: () => last };
}

function describeOutcome(outcome) {
  return outcome.parts ? outcome.parts.map(say).join(' · ') : say(outcome);
}

function buildSetup({ root, actions, defaults }, restore) {
  const inputs = createInputs(restore, defaults);
  const { provider, gitlabHost, repo, base, prefix, claudeBin } = inputs;

  const readInputs = () => ({
    provider: provider.value,
    gitlabHost: gitlabHost.value,
    claudeBin: claudeBin.value,
  });
  const checks = createChecksCard({ readInputs, initial: restore?.checks });

  const access = createAccessTest(restore?.access);
  const save = createSaveButton(actions);
  const result = createResult(restore?.result);

  const hostField = field('f-host', TEXT.form.gitlabHost, gitlabHost, { help: TEXT.form.gitlabHostHint });
  hostField.hidden = provider.value !== 'gitlab';

  const branches = el('div', 'field-pair');
  branches.append(
    field('f-base', TEXT.form.base, base, { help: TEXT.form.baseHint }),
    field('f-prefix', TEXT.form.prefix, prefix, { help: TEXT.form.prefixHint }),
  );

  const advanced = el('details', 'advanced');
  advanced.open = restore?.advancedOpen ?? false;
  advanced.append(el('summary', '', TEXT.form.advanced), field('f-claude', TEXT.form.claudeBin, claudeBin, { help: TEXT.form.claudeBinHint }));

  const form = el('form', 'setup-card');
  form.id = FORM_ID;
  form.noValidate = true;
  form.append(
    cardTitle(2, TEXT.form.title),
    field('f-provider', TEXT.form.provider, provider),
    hostField,
    field('f-repo', TEXT.form.repo, repo, { help: TEXT.form.repoHint, action: access.host }),
    branches,
    advanced,
    result.node,
  );

  const page = el('div', 'setup');
  const head = el('div', 'setup-head');
  head.append(el('h2', '', TEXT.title), el('p', 'setup-intro', TEXT.intro));
  page.append(head, checks.card, form);
  root.replaceChildren(page);

  const values = () => ({
    repo: repo.value,
    base: base.value,
    prefix: prefix.value,
    provider: provider.value,
    gitlabHost: provider.value === 'gitlab' ? gitlabHost.value : '',
    claudeBin: claudeBin.value,
  });

  const setBusy = (busy) => {
    access.button.disabled = busy;
    save.disabled = busy;
  };

  async function send(action) {
    setBusy(true);
    try {
      return await postJson(`/api/setup/${action}`, values());
    } finally {
      setBusy(false);
    }
  }

  provider.addEventListener('change', () => {
    hostField.hidden = provider.value !== 'gitlab';
    checks.load({ providerOnly: true });
  });
  gitlabHost.addEventListener('change', () => checks.load({ providerOnly: true }));
  claudeBin.addEventListener('change', () => checks.load());

  let accessRun = 0;
  const resetAccess = () => {
    accessRun++;
    access.reset();
  };
  [repo, base, claudeBin].forEach((input) => input.addEventListener('input', resetAccess));

  access.button.addEventListener('click', async () => {
    const run = ++accessRun;
    access.set('testing');
    try {
      const outcome = await send('test');
      if (run === accessRun) access.set(outcome.ok ? 'ok' : 'fail', () => describeOutcome(outcome));
    } catch (error) {
      if (run !== accessRun) return;
      access.set(error.code ? 'invalid' : 'fail', () => (error.code ? say(error) : `${TEXT.form.requestFailed}: ${error.message}`));
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      result.show(() => TEXT.form.saving);
      await send('save');
      result.show(() => TEXT.form.saved, 'ok');
      setBusy(true);
      setTimeout(() => location.reload(), RELOAD_DELAY_MS);
    } catch (error) {
      result.show(() => say(error), 'error');
    }
  });

  if (!restore) repo.focus();

  return () => ({
    repo: repo.value,
    base: base.value,
    prefix: prefix.value,
    provider: provider.value,
    gitlabHost: gitlabHost.value,
    claudeBin: claudeBin.value,
    advancedOpen: advanced.open,
    checks: checks.snapshot(),
    result: result.snapshot(),
    access: access.snapshot(),
  });
}

export function renderSetup(environment) {
  let readState = buildSetup(environment);
  onLanguageChange(() => {
    readState = buildSetup(environment, readState());
  });
}
