// A drop-down that looks like the rest of the interface instead of the system's own list.
//
// It is a button that opens a list (role "listbox"), so it works with the keyboard and with screen
// readers like a native select: Enter, Space or the arrows open it; the arrows, Home, End and typing
// move through the options; Enter or a click chooses; Escape or a click outside closes it. The list
// is added to <body> and placed with position: fixed, so no scrolling area can cut it off, and it
// opens upward when there is no room below.
//
// The result is a normal element: read and set `.value`, listen to the "change" event on it.

let counter = 0;

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * @param {object} options
 * @param {string} [options.id]          id of the button, so a <label for> can point at it
 * @param {{value: string, label: string, lang?: string}[]} options.options
 * @param {string} [options.value]
 * @param {string} [options.ariaLabel]   when there is no visible <label>
 * @param {boolean} [options.small]      a compact one, like a small button (the header)
 */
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
  const caret = h('span', 'select-caret');
  caret.setAttribute('aria-hidden', 'true');
  button.append(current, caret);
  root.append(button);

  const menu = h('div', small ? 'select-menu small' : 'select-menu');
  menu.setAttribute('role', 'listbox');
  menu.tabIndex = -1;
  menu.hidden = true;
  if (ariaLabel) menu.setAttribute('aria-label', ariaLabel);

  const items = options.map((option, index) => {
    const item = h('div', 'select-option', option.label);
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
    if (left + width > window.innerWidth - 8) left = Math.max(8, rect.right - width); // grows to the left near the edge
    let top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8 && rect.top - height - 4 > 8) top = rect.top - height - 4; // no room below: open upward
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
  // Scrolling the page moves the button away from the list: close it, except when the list itself scrolls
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
      // typing the start of an option jumps to it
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
  root.labelTarget = button; // what a <label for> should point at

  paint();
  return root;
}
