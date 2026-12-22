// Files sent along with a message. They are checked here and handed to Claude as content blocks:
// nothing is written to disk, so an attachment never lands in an agent's folder or in a commit.
import { SessionError } from './agent-session.js';

export const MAX_FILES = 5;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 15 * 1024 * 1024;
const MAX_TEXT_BYTES = 200 * 1024;

const starts = (buffer, bytes, at = 0) => bytes.every((byte, i) => buffer[at + i] === byte);
const ascii = (text) => [...Buffer.from(text)];

// The kind is read from the content, never from what the page says it is
function sniff(buffer) {
  if (starts(buffer, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (starts(buffer, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(buffer, ascii('GIF8'))) return 'image/gif';
  if (starts(buffer, ascii('RIFF')) && starts(buffer, ascii('WEBP'), 8)) return 'image/webp';
  if (starts(buffer, ascii('%PDF'))) return 'application/pdf';
  return null;
}

function asText(buffer) {
  if (buffer.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

function toBlock(name, buffer) {
  const type = sniff(buffer);
  if (type) {
    const source = { type: 'base64', media_type: type, data: buffer.toString('base64') };
    return type === 'application/pdf' ? { type: 'document', source, title: name } : { type: 'image', source };
  }
  const text = asText(buffer);
  if (!text) throw new SessionError(`${name}: only images, PDF and text files can be attached`, 'fileType', { name });
  if (buffer.length > MAX_TEXT_BYTES) throw new SessionError(`${name}: the file is too big`, 'fileTooBig', { name });
  return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: text }, title: name };
}

// list: [{ name, data (base64) }] as the page sends it. Returns null when there is nothing attached.
export function parseAttachments(list) {
  if (!Array.isArray(list) || !list.length) return null;
  if (list.length > MAX_FILES) throw new SessionError(`Attach at most ${MAX_FILES} files`, 'tooManyFiles', { max: MAX_FILES });

  let total = 0;
  const names = [];
  const blocks = list.map((entry) => {
    const name = String(entry?.name ?? '').replace(/[\r\n]/g, ' ').slice(0, 120) || 'file';
    const buffer = Buffer.from(String(entry?.data ?? ''), 'base64');
    total += buffer.length;
    if (!buffer.length) throw new SessionError(`${name}: only images, PDF and text files can be attached`, 'fileType', { name });
    if (buffer.length > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) throw new SessionError(`${name}: the file is too big`, 'fileTooBig', { name });
    names.push(name);
    return toBlock(name, buffer);
  });
  return { names, blocks };
}
