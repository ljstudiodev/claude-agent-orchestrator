import { el } from '/dom.js';
import { parseBlocks } from '/markdown-parse.js';

function inline(nodes, parent) {
  for (const node of nodes) {
    switch (node.t) {
      case 'text':
        parent.append(node.v);
        break;
      case 'br':
        parent.append(document.createElement('br'));
        break;
      case 'code':
        parent.append(el('code', 'md-code', node.v));
        break;
      case 'strong':
      case 'em':
      case 'del': {
        const child = document.createElement(node.t === 'del' ? 'del' : node.t);
        inline(node.c, child);
        parent.append(child);
        break;
      }
      case 'link': {
        const link = el('a');
        link.href = node.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        inline(node.c, link);
        parent.append(link);
        break;
      }
      default:
        break;
    }
  }
  return parent;
}

function diffLine(text) {
  const kind = text.startsWith('+') && !text.startsWith('+++') ? 'add' : text.startsWith('-') && !text.startsWith('---') ? 'del' : text.startsWith('@@') ? 'hunk' : '';
  return el('span', `diff-line${kind ? ` ${kind}` : ''}`, `${text}\n`);
}

function codeBlock(block) {
  const pre = el('pre', 'md-pre');
  const code = el('code');
  if (block.lang === 'diff' || block.lang === 'patch') {
    for (const text of block.text.split('\n')) code.append(diffLine(text));
  } else {
    code.textContent = block.text;
  }
  if (block.lang) pre.dataset.lang = block.lang;
  pre.append(code);
  return pre;
}

function list(block) {
  const node = document.createElement(block.ordered ? 'ol' : 'ul');
  for (const item of block.items) {
    const li = el('li');
    inline(item.c, li);
    if (item.children) li.append(list(item.children));
    node.append(li);
  }
  return node;
}

function table(block) {
  const wrap = el('div', 'md-table');
  const node = el('table');
  const head = el('thead');
  const headRow = el('tr');
  block.head.forEach((cell, index) => {
    const th = inline(cell, el('th'));
    if (block.align[index]) th.style.textAlign = block.align[index];
    headRow.append(th);
  });
  head.append(headRow);
  const body = el('tbody');
  for (const row of block.rows) {
    const tr = el('tr');
    block.head.forEach((_, index) => {
      const td = inline(row[index] ?? [], el('td'));
      if (block.align[index]) td.style.textAlign = block.align[index];
      tr.append(td);
    });
    body.append(tr);
  }
  node.append(head, body);
  wrap.append(node);
  return wrap;
}

function render(blocks, parent) {
  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
        parent.append(inline(block.c, el('p')));
        break;
      case 'heading':
        parent.append(inline(block.c, el(`h${Math.min(block.level + 2, 6)}`, 'md-heading')));
        break;
      case 'code':
        parent.append(codeBlock(block));
        break;
      case 'list':
        parent.append(list(block));
        break;
      case 'table':
        parent.append(table(block));
        break;
      case 'quote':
        parent.append(render(block.blocks, el('blockquote')));
        break;
      case 'rule':
        parent.append(el('hr'));
        break;
      default:
        break;
    }
  }
  return parent;
}

export function renderMarkdown(source, className = 'md') {
  return render(parseBlocks(source), el('div', className));
}
