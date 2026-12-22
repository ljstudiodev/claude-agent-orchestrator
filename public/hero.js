import { el } from '/dom.js';
import { TEXT } from '/text.js';

export function hero(phrase, composer) {
  const box = el('div', 'empty draft');
  const title = TEXT.draft.titles[Math.floor(phrase * TEXT.draft.titles.length)];
  box.append(el('div', 'empty-mark'), el('h2', title.text.length > 55 ? 'long' : '', title.text));
  if (title.by) box.append(el('p', 'quote-author', title.by));
  box.append(composer);
  return box;
}
