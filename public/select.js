let counter = 0;

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createSelect({ id, options, value, ariaLabel, small = false }) {
  const uid = `select-${++counter}`;
  const root = h('div', small ? 'select small' : 'select');
  const button = h('button', 'select-button');
  button.type = 'button';
  button.id = id || `${uid}-button`;
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
  const current = h('span', 'select-current');
  const currentIcon = h('span', 'select-icon');
  currentIcon.setAttribute('aria-hidden', 'true');
  currentIcon.hidden = true;
  const caret = h('span', 'select-caret');
  caret.setAttribute('aria-hidden', 'true');
  button.append(currentIcon, current, caret);
  root.append(button);

  const menu = h('div', small ? 'select-menu small' : 'select-menu');
  menu.setAttribute('role', 'listbox');
  menu.tabIndex = -1;
  menu.hidden = true;
  if (ariaLabel) menu.setAttribute('aria-label', ariaLabel);

  const items = options.map((option, index) => {
    const item = h('div', 'select-option');
    if (option.icon) {
      const icon = h('span', `select-icon ${option.icon}`);
      icon.setAttribute('aria-hidden', 'true');
      item.append(icon);
    }
    item.append(h('span', 'select-label', option.label));
    item.setAttribute('role', 'option');
    item.id = `${uid}-option-${index}`;
    if (option.lang) item.lang = option.lang;
    item.addEventListener('pointermove', () => setActive(index));
    item.addEventListener('click', () => choose(index));
    menu.append(item);
    return item;
  });

  let selected = Math.max(0, options.findIndex((o) => o.value === value));
  let active = selected;
  let typed = '';
  let typedTimer = null;

  function paint() {
    current.textContent = options[selected]?.label ?? '';
    const icon = options[selected]?.icon;
    currentIcon.hidden = !icon;
    currentIcon.className = icon ? `select-icon ${icon}` : 'select-icon';
    items.forEach((item, index) => item.setAttribute('aria-selected', String(index === selected)));
  }

  function setActive(index) {
    active = index;
    items.forEach((item, i) => item.classList.toggle('active', i === index));
    menu.setAttribute('aria-activedescendant', items[index].id);
    items[index].scrollIntoView({ block: 'nearest' });
  }

  function place() {
    const rect = button.getBoundingClientRect();
    menu.style.minWidth = `${rect.width}px`;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    let left = rect.left;
    if (left + width > window.innerWidth - 8) left = Math.max(8, rect.right - width);
    let top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8 && rect.top - height - 4 > 8) top = rect.top - height - 4;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function open() {
    if (!menu.hidden) return;
    document.body.append(menu);
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    place();
    setActive(selected);
    menu.focus({ preventScroll: true });
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', onScroll, true);
  }

  function close({ refocus = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', close);
    document.removeEventListener('scroll', onScroll, true);
    menu.remove();
    if (refocus) button.focus();
  }

  const onOutside = (event) => {
    if (!menu.contains(event.target) && !button.contains(event.target)) close();
  };
  const onScroll = (event) => {
    if (!menu.contains(event.target)) close();
  };

  function choose(index) {
    const changed = index !== selected;
    selected = index;
    paint();
    close({ refocus: true });
    if (changed) root.dispatchEvent(new Event('change', { bubbles: true }));
  }

  button.addEventListener('click', () => (menu.hidden ? open() : close({ refocus: true })));
  button.addEventListener('keydown', (event) => {
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      open();
    }
  });

  menu.addEventListener('keydown', (event) => {
    const last = items.length - 1;
    const moves = { ArrowDown: Math.min(active + 1, last), ArrowUp: Math.max(active - 1, 0), Home: 0, End: last };
    if (event.key in moves) {
      event.preventDefault();
      setActive(moves[event.key]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(active);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close({ refocus: true });
    } else if (event.key === 'Tab') {
      close();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      clearTimeout(typedTimer);
      typed += event.key.toLowerCase();
      typedTimer = setTimeout(() => (typed = ''), 700);
      const from = typed.length === 1 ? active + 1 : active;
      const order = [...items.keys()].map((_, i) => (from + i) % items.length);
      const match = order.find((i) => options[i].label.toLowerCase().startsWith(typed));
      if (match !== undefined) setActive(match);
    }
  });

  Object.defineProperty(root, 'value', {
    get: () => options[selected]?.value,
    set: (next) => {
      const index = options.findIndex((o) => o.value === next);
      if (index >= 0) {
        selected = index;
        paint();
      }
    },
  });
  root.labelTarget = button;
  root.setLabel = (text) => {
    button.setAttribute('aria-label', text);
    menu.setAttribute('aria-label', text);
  };

  paint();
  return root;
}
