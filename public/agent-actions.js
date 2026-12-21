import { showDialog } from '/dialog.js';
import { localize } from '/i18n.js';

const TEXT = localize('agentActions', {
  create: {
    title: 'New agent',
    intro: 'An agent works on one task, in its own copy of the repository and on its own branch.',
    label: 'Name of the task',
    placeholder: 'fix-login-bug',
    hint: 'Letters, numbers, - and _',
    willCreate: (folder, branch) => `Creates the folder ${folder} and the branch ${branch}.`,
    submit: 'Create agent',
    busy: 'Cloning…',
    busyNote: 'Cloning the repository. This can take a while for a big one.',
  },
  pr: {
    title: (reviewName) => `Open a ${reviewName}`,
    text: (branch, reviewName) => `This pushes the branch ${branch} to the remote repository and opens a ${reviewName} for it. Anyone with access to the repository will be able to see it.`,
    hint: 'The agent must have committed its work first. Ask it in the conversation if it has not.',
    submit: (reviewName) => `Push and open ${reviewName}`,
    busy: 'Opening…',
    busyNote: 'Pushing the branch and opening it.',
    opened: (reviewName) => `${reviewName} opened.`,
    link: (reviewName) => `View the ${reviewName}`,
  },
  clean: {
    title: 'Clean up',
    text: (folder, branch, reviewName) => `Deletes the folder ${folder} and the branch ${branch} on the remote. This only goes ahead if the ${reviewName} was merged.`,
    logs: 'Also delete the log file',
    submit: 'Clean up',
    busy: 'Cleaning…',
    done: (name) => `${name} was cleaned up.`,
  },
  force: {
    title: 'Delete work that was not merged?',
    text: (folder, branch, reviewName) => `The ${reviewName} was not merged. Deleting now removes ${folder} and the branch ${branch} on the remote for good, and whatever is only there is lost.`,
    label: (name) => `Type ${name} to confirm`,
    submit: 'Delete anyway',
    busy: 'Deleting…',
  },
});

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function sentence(parts, className) {
  const p = h('p', className);
  p.append(...parts);
  return p;
}

function labelled(id, label, control) {
  const wrap = h('div', 'field');
  const labelEl = h('label', '', label);
  labelEl.htmlFor = id;
  control.id = id;
  wrap.append(labelEl, control);
  return wrap;
}

function textInput(placeholder) {
  const input = h('input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.autocapitalize = 'off';
  if (placeholder) input.placeholder = placeholder;
  return input;
}

const NAME = /^[a-z0-9][a-z0-9_-]*$/i;

export function createAgentActions(context) {
  const { postJson, agentUrl, info, onCreated, onChanged, notify } = context;

  function newAgentDialog() {
    const { branchPrefix } = info();
    const input = textInput(TEXT.create.placeholder);
    const preview = h('p', 'dialog-note');
    const hint = h('div', 'hint', TEXT.create.hint);
    const field = labelled('new-agent-name', TEXT.create.label, input);
    field.append(hint);

    const update = () => {
      const name = input.value.trim();
      const valid = NAME.test(name);
      preview.replaceChildren(...(valid ? [TEXT.create.willCreate(`agents/${name}`, `${branchPrefix}/${name}`)] : []));
      controller.setConfirmEnabled(valid);
      hint.classList.toggle('error', name !== '' && !valid);
    };

    const controller = showDialog({
      title: TEXT.create.title,
      body: [h('p', '', TEXT.create.intro), field, preview],
      confirmLabel: TEXT.create.submit,
      busyLabel: TEXT.create.busy,
      busyNote: TEXT.create.busyNote,
      confirmDisabled: true,
      onConfirm: async () => {
        const name = input.value.trim();
        await postJson('/api/agents', { name });
        await onCreated(name);
      },
    });
    input.addEventListener('input', update);
    input.focus();
  }

  function openPrDialog(agent) {
    const { reviewName } = info();
    showDialog({
      title: TEXT.pr.title(reviewName),
      body: [sentence([TEXT.pr.text(agent.expectedBranch, reviewName)]), h('p', 'hint', TEXT.pr.hint)],
      confirmLabel: TEXT.pr.submit(reviewName),
      busyLabel: TEXT.pr.busy,
      busyNote: TEXT.pr.busyNote,
      onConfirm: async () => {
        const result = await postJson(agentUrl(agent.name, 'pr'), {});
        notify('success', TEXT.pr.opened(reviewName), result.url ? { href: result.url, label: TEXT.pr.link(reviewName) } : undefined);
        await onChanged(agent.name);
      },
    });
  }

  function forceCleanDialog(agent, logs) {
    const { reviewName } = info();
    const folder = `agents/${agent.name}`;
    const input = textInput(agent.name);
    const field = labelled('force-clean-name', TEXT.force.label(agent.name), input);

    const controller = showDialog({
      title: TEXT.force.title,
      body: [sentence([TEXT.force.text(folder, agent.expectedBranch, reviewName)]), field],
      confirmLabel: TEXT.force.submit,
      busyLabel: TEXT.force.busy,
      danger: true,
      confirmDisabled: true,
      onConfirm: async () => {
        await postJson(agentUrl(agent.name, 'clean'), { force: true, confirmName: input.value, logs });
        notify('success', TEXT.clean.done(agent.name));
        await onChanged(agent.name);
      },
    });
    input.addEventListener('input', () => controller.setConfirmEnabled(input.value === agent.name));
    input.focus();
  }

  function cleanDialog(agent) {
    const { reviewName } = info();
    const logs = h('input');
    logs.type = 'checkbox';
    logs.id = 'clean-logs';
    const logsLabel = h('label', 'checkbox', TEXT.clean.logs);
    logsLabel.htmlFor = logs.id;
    const logsRow = h('div', 'checkbox-row');
    logsRow.append(logs, logsLabel);

    showDialog({
      title: TEXT.clean.title,
      body: [sentence([TEXT.clean.text(`agents/${agent.name}`, agent.expectedBranch, reviewName)]), logsRow],
      confirmLabel: TEXT.clean.submit,
      busyLabel: TEXT.clean.busy,
      danger: true,
      onConfirm: async (controller) => {
        try {
          await postJson(agentUrl(agent.name, 'clean'), { logs: logs.checked });
        } catch (error) {
          if (error.code === 'not_merged') {
            controller.close();
            forceCleanDialog(agent, logs.checked);
            return;
          }
          throw error;
        }
        notify('success', TEXT.clean.done(agent.name));
        await onChanged(agent.name);
      },
    });
  }

  return { newAgentDialog, openPrDialog, cleanDialog };
}
