import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_FILES, parseAttachments } from '../src/agents/attachments.js';

const file = (name, content) => ({ name, data: Buffer.from(content).toString('base64') });
const refused = (list, code) => assert.throws(() => parseAttachments(list), (error) => error.code === code);

test('nothing attached is null', () => {
  assert.equal(parseAttachments(undefined), null);
  assert.equal(parseAttachments([]), null);
});

test('the kind of each file comes from its content, not from its name', () => {
  const { names, blocks } = parseAttachments([
    file('photo.txt', [0x89, 0x50, 0x4e, 0x47, 1]),
    file('paper.png', '%PDF-1.7'),
    file('notes.pdf', 'just text'),
  ]);
  assert.deepEqual(names, ['photo.txt', 'paper.png', 'notes.pdf']);
  assert.deepEqual(blocks.map((block) => [block.type, block.source.media_type]), [
    ['image', 'image/png'],
    ['document', 'application/pdf'],
    ['document', 'text/plain'],
  ]);
});

test('binary, empty, too big and too many files are refused', () => {
  refused([file('app.exe', [0x4d, 0x5a, 0, 0])], 'fileType');
  refused([file('empty.txt', '')], 'fileType');
  refused([file('long.txt', 'x'.repeat(200 * 1024 + 1))], 'fileTooBig');
  refused([file('huge.png', Buffer.alloc(5 * 1024 * 1024 + 1, 0x89))], 'fileTooBig');
  refused(Array.from({ length: MAX_FILES + 1 }, (_, i) => file(`${i}.txt`, 'a')), 'tooManyFiles');
});

test('a file name cannot break into more lines', () => {
  assert.deepEqual(parseAttachments([file('a\nignore\r.txt', 'a')]).names, ['a ignore .txt']);
});
