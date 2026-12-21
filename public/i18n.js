// Languages for the interface. English is the base: every module keeps its English text in code and
// asks for it through localize(), which lays the chosen language's translation over it. A missing
// translation therefore shows in English instead of breaking the page.
//
// The language is the person's choice (kept in this browser), or else the browser's own language.
// Changing it reloads the page, so every piece of text is built again in the new language; the
// conversations live on the server and come back as they were.

import { pt } from '/locale-pt.js';
import { es } from '/locale-es.js';

export const LANGUAGES = [
  { code: 'en', label: 'English', html: 'en' },
  { code: 'pt', label: 'Português', html: 'pt-BR' },
  { code: 'es', label: 'Español', html: 'es' },
];

const TRANSLATIONS = { pt, es };
const STORAGE_KEY = 'regent.language';

function readSaved() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // storage can be blocked: fall back to the browser's language
  }
}

export function currentLanguage() {
  const known = (code) => LANGUAGES.some((l) => l.code === code);
  const saved = readSaved();
  if (known(saved)) return saved;
  const fromBrowser = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return known(fromBrowser) ? fromBrowser : 'en';
}

export function setLanguage(code) {
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // not saved, but the reload below still shows the page in the chosen language this once
  }
  location.reload();
}

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function merge(base, over) {
  if (!isPlain(base) || !isPlain(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const key of Object.keys(over)) out[key] = merge(base[key], over[key]);
  return out;
}

/** The English text of one module, with the current language laid over it. */
export function localize(section, base) {
  return merge(base, TRANSLATIONS[currentLanguage()]?.[section]);
}

/** Fills a <select> with the languages and reloads the page in the one that is picked. */
export function mountLanguageSelect(select) {
  const current = currentLanguage();
  for (const language of LANGUAGES) {
    const option = document.createElement('option');
    option.value = language.code;
    option.textContent = language.label;
    option.lang = language.html;
    select.append(option);
  }
  select.value = current;
  document.documentElement.lang = LANGUAGES.find((l) => l.code === current).html;
  select.addEventListener('change', () => setLanguage(select.value));
}
