export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function chip(className, label, value) {
  const node = el('span', `chip ${className}`);
  if (value !== undefined) node.append(el('b', '', String(value)), ` ${label}`);
  else node.textContent = label;
  return node;
}
