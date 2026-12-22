import { el } from '/dom.js';
import { createHelp } from '/help.js';
import { TEXT } from '/setup-text.js';

export function cardTitle(number, text) {
  const title = el('h3');
  const badge = el('span', 'step-badge', String(number));
  badge.setAttribute('aria-hidden', 'true');
  title.append(badge, text);
  return title;
}

export function textInput(name, value, placeholder) {
  const control = el('input');
  control.type = 'text';
  control.name = name;
  control.value = value ?? '';
  control.autocomplete = 'off';
  control.spellcheck = false;
  if (placeholder) control.placeholder = placeholder;
  return control;
}

function linkLabel(id, label, control) {
  const labelEl = el('label', '', label);
  if (control.getAttribute('role') === 'radiogroup') {
    labelEl.id = `${id}-label`;
    control.setAttribute('aria-labelledby', labelEl.id);
  } else {
    labelEl.htmlFor = id;
    (control.labelTarget ?? control).id = id;
  }
  return labelEl;
}

export function field(id, label, control, { help, action } = {}) {
  const heading = el('div', 'field-label');
  heading.append(linkLabel(id, label, control));
  if (help) heading.append(createHelp(help, TEXT.form.help));

  const wrap = el('div', 'field');
  wrap.append(heading);
  if (action) {
    const row = el('div', 'field-row');
    row.append(control, action);
    wrap.append(row);
  } else {
    wrap.append(control);
  }
  return wrap;
}
