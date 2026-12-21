const FENCE = /^\s{0,3}(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_ROW = /^\s*\|?.*\|.*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;
const BARE_URL = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/i;

function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function alignments(line) {
  return splitRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    return right ? 'right' : left ? 'left' : null;
  });
}

function closing(text, from, marker) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
    } else if (text.startsWith(marker, i) && i > from) {
      return i;
    }
  }
  return -1;
}

export function parseInline(text) {
  const nodes = [];
  let buffer = '';
  const flush = () => {
    if (buffer) nodes.push({ t: 'text', v: buffer });
    buffer = '';
  };

  for (let i = 0; i < text.length; i++) {
    const rest = text.slice(i);
    const char = text[i];

    if (char === '\\' && /[\\`*_{}[\]()#+\-.!|~>]/.test(text[i + 1] ?? '')) {
      buffer += text[i + 1];
      i++;
      continue;
    }

    if (char === '`') {
      const ticks = /^`+/.exec(rest)[0];
      const end = text.indexOf(ticks, i + ticks.length);
      if (end > i + ticks.length - 1 && end !== -1) {
        flush();
        nodes.push({ t: 'code', v: text.slice(i + ticks.length, end).replace(/^ (.*[^ ].*) $/, '$1') });
        i = end + ticks.length - 1;
        continue;
      }
    }

    if (rest.startsWith('**') || rest.startsWith('__')) {
      const marker = rest.slice(0, 2);
      const end = closing(text, i + 2, marker);
      if (end > i + 2 && !/^\s/.test(text[i + 2])) {
        flush();
        nodes.push({ t: 'strong', c: parseInline(text.slice(i + 2, end)) });
        i = end + 1;
        continue;
      }
    }

    if (rest.startsWith('~~')) {
      const end = closing(text, i + 2, '~~');
      if (end > i + 2) {
        flush();
        nodes.push({ t: 'del', c: parseInline(text.slice(i + 2, end)) });
        i = end + 1;
        continue;
      }
    }

    if ((char === '*' || char === '_') && !/\s/.test(text[i + 1] ?? ' ')) {
      const intraword = char === '_' && /\w/.test(text[i - 1] ?? ' ');
      const end = intraword ? -1 : closing(text, i + 1, char);
      const afterEnd = text[end + 1] ?? ' ';
      if (end > i + 1 && !/\s/.test(text[end - 1]) && !(char === '_' && /\w/.test(afterEnd))) {
        flush();
        nodes.push({ t: 'em', c: parseInline(text.slice(i + 1, end)) });
        i = end;
        continue;
      }
    }

    if (char === '[') {
      const match = /^\[([^\]]+)\]\(\s*((?:[^\s()]|\([^\s()]*\))+)(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (match) {
        flush();
        nodes.push(SAFE_LINK.test(match[2]) ? { t: 'link', href: match[2], c: parseInline(match[1]) } : { t: 'text', v: match[1] });
        i += match[0].length - 1;
        continue;
      }
    }

    if (char === 'h' && /(^|[\s(])$/.test(text.slice(Math.max(0, i - 1), i))) {
      const url = BARE_URL.exec(rest);
      if (url) {
        flush();
        nodes.push({ t: 'link', href: url[0], c: [{ t: 'text', v: url[0] }] });
        i += url[0].length - 1;
        continue;
      }
    }

    if (char === '\n') {
      flush();
      nodes.push({ t: 'br' });
      continue;
    }

    buffer += char;
  }
  flush();
  return nodes;
}

function buildList(entries) {
  const root = { ordered: /^\d/.test(entries[0].marker), items: [] };
  const stack = [{ indent: entries[0].indent, list: root }];
  for (const entry of entries) {
    while (stack.length > 1 && entry.indent < stack.at(-1).indent) stack.pop();
    let level = stack.at(-1);
    if (entry.indent > level.indent) {
      const parentItem = level.list.items.at(-1);
      if (parentItem) {
        parentItem.children = { ordered: /^\d/.test(entry.marker), items: [] };
        level = { indent: entry.indent, list: parentItem.children };
        stack.push(level);
      }
    }
    level.list.items.push({ c: parseInline(entry.text), children: null });
  }
  return root;
}

export function parseBlocks(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  const startsBlock = (line, next) =>
    FENCE.test(line) || HEADING.test(line) || RULE.test(line) || LIST_ITEM.test(line) || QUOTE.test(line) || (TABLE_ROW.test(line) && next !== undefined && TABLE_RULE.test(next));

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(fence[1]) && lines[i].trim().replace(/[`~]/g, '') === '')) body.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', lang: fence[2].toLowerCase(), text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, c: parseInline(heading[2]) });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }

    if (TABLE_ROW.test(line) && lines[i + 1] !== undefined && TABLE_RULE.test(lines[i + 1]) && line.includes('|')) {
      const head = splitRow(line).map(parseInline);
      const align = alignments(lines[i + 1]);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(splitRow(lines[i++]).map(parseInline));
      blocks.push({ type: 'table', head, align, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(QUOTE.exec(lines[i++])[1]);
      blocks.push({ type: 'quote', blocks: parseBlocks(inner.join('\n')) });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const entries = [];
      while (i < lines.length) {
        const match = LIST_ITEM.exec(lines[i]);
        if (match) {
          entries.push({ indent: match[1].replace(/\t/g, '    ').length, marker: match[2], text: match[3] });
          i++;
        } else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && entries.length) {
          entries.at(-1).text += `\n${lines[i].trim()}`;
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ...buildList(entries) });
      continue;
    }

    const paragraph = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) paragraph.push(lines[i++]);
    blocks.push({ type: 'paragraph', c: parseInline(paragraph.map((part) => part.trim()).join('\n')) });
  }

  return blocks;
}
