import { el } from '/dom.js';

const KEY_STEPS = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function createChoice({ options, value }) {
  const root = el('div', 'choice');
  root.setAttribute('role', 'radiogroup');
  let current = value ?? options[0].value;

  const buttons = options.map((option) => {
    const button = el('button', 'choice-option');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    if (option.icon) {
      const icon = el('span', `choice-icon ${option.icon}`);
      icon.setAttribute('aria-hidden', 'true');
      button.append(icon);
    }
    button.append(el('span', '', option.label));
    return button;
  });

  function render() {
    buttons.forEach((button, index) => {
      const checked = options[index].value === current;
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
    });
  }

  function choose(next, announce) {
    if (next === current) return;
    current = next;
    render();
    if (announce) root.dispatchEvent(new Event('change', { bubbles: true }));
  }

  buttons.forEach((button, index) => {
    button.addEventListener('click', () => choose(options[index].value, true));
    button.addEventListener('keydown', (event) => {
      const step = KEY_STEPS[event.key];
      if (!step) return;
      event.preventDefault();
      const target = (index + step + options.length) % options.length;
      choose(options[target].value, true);
      buttons[target].focus();
    });
  });

  Object.defineProperty(root, 'value', {
    get: () => current,
    set: (next) => choose(next, false),
  });

  render();
  root.append(...buttons);
  return root;
}
