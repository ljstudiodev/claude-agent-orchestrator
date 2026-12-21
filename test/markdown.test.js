// The answers of an agent are shown as formatted text. The reader of that text is pure, so what
// it understands (and what it refuses, like unsafe links) is tested without a browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBlocks, parseInline } from '../public/markdown-parse.js';

const plain = (nodes) => nodes.map((node) => node.v ?? plain(node.c ?? [])).join('');

test('inline formatting: bold, italics, code and strikethrough', () => {
  const nodes = parseInline('a **bold** and *soft* and `code` and ~~gone~~');
  assert.deepEqual(nodes.map((node) => node.t), ['text', 'strong', 'text', 'em', 'text', 'code', 'text', 'del']);
  assert.equal(nodes[5].v, 'code');
});

test('code spans keep their symbols as they are', () => {
  const [code] = parseInline('`a **b** <c>`');
  assert.deepEqual(code, { t: 'code', v: 'a **b** <c>' });
});

test('snake_case words and a lone asterisk are not turned into italics', () => {
  assert.equal(parseInline('use my_file_name here').length, 1);
  assert.equal(parseInline('2 * 3 = 6').length, 1);
});

test('only web and mail links become links; anything else is just its text', () => {
  const [safe] = parseInline('[docs](https://example.com/a)');
  assert.deepEqual([safe.t, safe.href], ['link', 'https://example.com/a']);
  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', '//evil.test']) {
    const nodes = parseInline(`[click](${href})`);
    assert.deepEqual(nodes, [{ t: 'text', v: 'click' }], href);
  }
});

test('a bare address becomes a link without taking the punctuation after it', () => {
  const nodes = parseInline('see https://example.com/page, then go');
  const link = nodes.find((node) => node.t === 'link');
  assert.equal(link.href, 'https://example.com/page');
});

test('html in the text stays text', () => {
  assert.equal(plain(parseInline('<img src=x onerror=alert(1)>')), '<img src=x onerror=alert(1)>');
  const [paragraph] = parseBlocks('<script>alert(1)</script>');
  assert.equal(plain(paragraph.c), '<script>alert(1)</script>');
});

test('headings, rules and paragraphs; a line break inside a paragraph is kept', () => {
  const blocks = parseBlocks('# Title\n\nfirst line\nsecond line\n\n---\n\n### Small');
  assert.deepEqual(blocks.map((block) => block.type), ['heading', 'paragraph', 'rule', 'heading']);
  assert.equal(blocks[0].level, 1);
  assert.ok(blocks[1].c.some((node) => node.t === 'br'));
});

test('fenced code keeps its language and every line, even when it is never closed', () => {
  const [closed] = parseBlocks('```diff\n- old\n+ new\n```');
  assert.deepEqual([closed.type, closed.lang, closed.text], ['code', 'diff', '- old\n+ new']);

  const blocks = parseBlocks('before\n\n```js\nconst a = 1;\n\nconst b = 2;');
  assert.equal(blocks[1].text, 'const a = 1;\n\nconst b = 2;');
});

test('a fence does not swallow the text after it', () => {
  const blocks = parseBlocks('```\nx\n```\nafter');
  assert.deepEqual(blocks.map((block) => block.type), ['code', 'paragraph']);
});

test('bullet and numbered lists, with one nested level', () => {
  const [list] = parseBlocks('- one\n- two\n  - inner\n- three');
  assert.equal(list.type, 'list');
  assert.equal(list.ordered, false);
  assert.equal(list.items.length, 3);
  assert.equal(list.items[1].children.items.length, 1);
  assert.equal(plain(list.items[1].children.items[0].c), 'inner');

  const [numbered] = parseBlocks('1. first\n2. second');
  assert.equal(numbered.ordered, true);
});

test('a list can start right after a paragraph line', () => {
  const blocks = parseBlocks('Steps:\n- a\n- b');
  assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'list']);
});

test('quotes hold blocks of their own', () => {
  const [quote] = parseBlocks('> note\n> - item');
  assert.equal(quote.type, 'quote');
  assert.deepEqual(quote.blocks.map((block) => block.type), ['paragraph', 'list']);
});

test('tables: header, alignment and rows', () => {
  const [table] = parseBlocks('| Name | Qty |\n| :-- | --: |\n| a | 1 |\n| b | 2 |');
  assert.equal(table.type, 'table');
  assert.deepEqual(table.align, ['left', 'right']);
  assert.equal(table.rows.length, 2);
  assert.equal(plain(table.head[1]), 'Qty');
  assert.equal(plain(table.rows[1][0]), 'b');
});

test('a line with a pipe that is not a table stays a paragraph', () => {
  assert.equal(parseBlocks('a | b')[0].type, 'paragraph');
});

test('empty and odd input does not throw', () => {
  assert.deepEqual(parseBlocks(''), []);
  assert.deepEqual(parseBlocks(undefined), []);
  assert.doesNotThrow(() => parseBlocks('**\n`\n[\n](\n|\n>\n-\n1.'));
});

test('the proposed commit message from an agent reads as a paragraph, a code block and bold', () => {
  const blocks = parseBlocks('Done.\n\n**File:** `README.md`\n\n```diff\n # Title\n+<!-- note -->\n```');
  assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'paragraph', 'code']);
  assert.equal(blocks[1].c[0].t, 'strong');
  assert.equal(blocks[1].c[2].t, 'code');
});
