import { el } from '/dom.js';
import { problemText } from '/problems.js';
import { TEXT } from '/text.js';

const MAX_FILES = 5;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const THUMB = 56;

const hasFiles = (event) => event.dataTransfer?.types.includes('Files');

for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
}

const read = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(',')[1] ?? '' });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

async function thumbnail(file) {
  const bitmap = await createImageBitmap(file);
  const canvas = el('canvas', 'attach-thumb');
  canvas.width = canvas.height = THUMB;
  const side = Math.min(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, THUMB, THUMB);
  bitmap.close();
  return canvas;
}

export function fileNames(names) {
  const box = el('div', 'attach-list');
  for (const name of names) box.append(el('span', 'attach-chip', name));
  return box;
}

export function createAttachments(input, files = []) {
  const box = el('div', 'composer-box');
  const list = el('div', 'attach-list');
  const error = el('div', 'attach-error');
  const field = el('div', 'composer-field');
  const picker = el('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  const clip = el('button', 'attach-button');
  clip.type = 'button';
  clip.title = TEXT.chat.attach;
  clip.setAttribute('aria-label', TEXT.chat.attach);
  field.append(input, clip, picker);
  box.append(list, error, field);

  const complain = (code, params) => {
    error.textContent = code ? problemText({ code, params }) : '';
  };

  function chip(file) {
    const node = el('span', 'attach-chip');
    if (file.type.startsWith('image/')) {
      thumbnail(file).then((canvas) => node.prepend(canvas), () => {});
    }
    const remove = el('button', 'attach-remove');
    remove.type = 'button';
    remove.title = TEXT.chat.removeFile;
    remove.setAttribute('aria-label', `${TEXT.chat.removeFile}: ${file.name}`);
    remove.addEventListener('click', () => {
      files.splice(files.indexOf(file), 1);
      complain();
      paint();
      input.focus();
    });
    node.append(el('span', 'attach-name', file.name), remove);
    return node;
  }

  function paint() {
    list.replaceChildren(...files.map(chip));
  }

  function add(chosen) {
    complain();
    for (const file of chosen) {
      if (files.length >= MAX_FILES) return complain('tooManyFiles', { max: MAX_FILES });
      if (file.size > MAX_FILE_BYTES) {
        complain('fileTooBig', { name: file.name });
        continue;
      }
      files.push(file);
    }
    paint();
  }

  const addAndPaint = (chosen) => {
    add([...chosen]);
    paint();
  };

  clip.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    addAndPaint(picker.files);
    picker.value = '';
  });
  input.addEventListener('paste', (event) => {
    if (!event.clipboardData?.files.length) return;
    event.preventDefault();
    addAndPaint(event.clipboardData.files);
  });
  box.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    box.classList.add('dropping');
  });
  box.addEventListener('dragleave', (event) => {
    if (!box.contains(event.relatedTarget)) box.classList.remove('dropping');
  });
  box.addEventListener('drop', (event) => {
    box.classList.remove('dropping');
    if (!hasFiles(event)) return;
    event.preventDefault();
    addAndPaint(event.dataTransfer.files);
  });

  paint();
  return {
    box,
    get count() {
      return files.length;
    },
    names: () => files.map((file) => file.name),
    payload: () => Promise.all(files.map(read)),
    clear() {
      files.length = 0;
      complain();
      paint();
    },
  };
}
