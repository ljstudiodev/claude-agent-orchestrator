import { el } from '/dom.js';

let current = null;

function close({ refocus = false } = {}) {
  if (!current) return;
  const { menu, anchor, onOutside, onResize } = current;
  current = null;
  menu.remove();
  anchor.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('resize', onResize);
  if (refocus) anchor.focus();
}

function place(menu, anchor) {
  const rect = anchor.getBoundingClientRect();
  const left = Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${rect.bottom + 4}px`;
}

function createItem({ label, dot, onSelect }) {
  const item = el('button', 'menu-item');
  item.type = 'button';
  item.setAttribute('role', 'menuitem');
  item.tabIndex = -1;
  item.append(el('span', dot ? `dot ${dot}` : 'menu-plus'), el('span', 'menu-label', label));
  item.addEventListener('pointermove', () => item.focus({ preventScroll: true }));
  item.addEventListener('click', () => {
    close();
    onSelect();
  });
  return item;
}

export function toggleMenu(anchor, entries, label) {
  if (current?.anchor === anchor) return close({ refocus: true });
  close();

  const menu = el('div', 'select-menu menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  for (const entry of entries) {
    if (!entry) menu.append(el('div', 'menu-divider'));
    else if (entry.heading) menu.append(el('div', 'menu-heading', entry.heading));
    else menu.append(createItem(entry));
  }

  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll('.menu-item')];
    const index = items.indexOf(document.activeElement);
    const moves = { ArrowDown: (index + 1) % items.length, ArrowUp: (index - 1 + items.length) % items.length, Home: 0, End: items.length - 1 };
    if (event.key in moves) {
      event.preventDefault();
      items[moves[event.key]].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close({ refocus: true });
    } else if (event.key === 'Tab') {
      close();
    }
  });

  const onOutside = (event) => {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) close();
  };
  const onResize = () => close();

  document.body.append(menu);
  anchor.setAttribute('aria-expanded', 'true');
  place(menu, anchor);
  current = { menu, anchor, onOutside, onResize };
  document.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('resize', onResize);
  menu.querySelector('.menu-item').focus({ preventScroll: true });
}
