import { pt } from '/locale-pt.js';
import { es } from '/locale-es.js';
import { createSelect } from '/select.js';

export const LANGUAGES = [
  { code: 'en', label: 'English', html: 'en', icon: 'flag-us' },
  { code: 'pt', label: 'Português', html: 'pt-BR', icon: 'flag-br' },
  { code: 'es', label: 'Español', html: 'es', icon: 'flag-es' },
];

const TRANSLATIONS = { pt, es };
const STORAGE_KEY = 'regent.language';

function readSaved() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function currentLanguage() {
  const known = (code) => LANGUAGES.some((l) => l.code === code);
  const saved = readSaved();
  if (known(saved)) return saved;
  const fromBrowser = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return known(fromBrowser) ? fromBrowser : 'en';
}

function saveLanguage(code) {
  try {
    localStorage.setItem(STORAGE_KEY, code);
    return true;
  } catch {
    return false;
  }
}


const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function merge(base, over) {
  if (!isPlain(base) || !isPlain(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const key of Object.keys(over)) out[key] = merge(base[key], over[key]);
  return out;
}

const sections = new Map();
const listeners = new Set();
let language = currentLanguage();

function assignInPlace(target, source) {
  for (const key of Object.keys(source)) {
    if (isPlain(source[key]) && isPlain(target[key])) assignInPlace(target[key], source[key]);
    else target[key] = source[key];
  }
}

export function localize(section, base) {
  const live = merge(base, TRANSLATIONS[language]?.[section]);
  sections.set(section, { base, live });
  return live;
}

export function onLanguageChange(listener) {
  listeners.add(listener);
}

function htmlLanguage(code) {
  return LANGUAGES.find((l) => l.code === code).html;
}

export function setLanguage(code) {
  if (code === language) return;
  language = code;
  saveLanguage(code);
  for (const [section, { base, live }] of sections) {
    assignInPlace(live, merge(base, TRANSLATIONS[code]?.[section]));
  }
  document.documentElement.lang = htmlLanguage(code);
  listeners.forEach((listener) => listener(code));
}

export function mountLanguageSelect(host, getLabel) {
  const current = language;
  const select = createSelect({
    options: LANGUAGES.map((l) => ({ value: l.code, label: l.label, lang: l.html, icon: l.icon })),
    value: current,
    ariaLabel: getLabel(),
    small: true,
  });
  host.append(select);
  document.documentElement.lang = htmlLanguage(current);
  select.addEventListener('change', () => setLanguage(select.value));
  onLanguageChange((code) => {
    select.value = code;
    select.setLabel(getLabel());
  });
}
