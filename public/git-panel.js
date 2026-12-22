import { el } from '/dom.js';
import { getJson } from '/api.js';
import { ago, loadReview, reviewChip } from '/chips.js';
import { state } from '/state.js';
import { TEXT } from '/text.js';

const STORAGE_KEY = 'regent.gitPanel';
const DOCKED = '(min-width: 1540px)';

const panel = document.getElementById('git');
const toggle = document.getElementById('git-toggle');

export function createGitPanel({ agentActions }) {
  let agent = null;
  let data = null;
  let failed = false;
  let painted = '';
  const opened = new Set();
  const diffs = new Map();

  const saved = localStorage.getItem(STORAGE_KEY);
  let open = saved ? saved === '1' : matchMedia(DOCKED).matches;

  const running = () => ['working', 'needs_permission', 'waiting'].includes(agent.chat?.state);
  const agentPath = (rest) => `/api/agents/${encodeURIComponent(agent.name)}/${rest}`;

  function setOpen(next) {
    open = next;
    localStorage.setItem(STORAGE_KEY, open ? '1' : '0');
    paint(true);
    if (open) load();
  }

  function paintToggle() {
    toggle.hidden = !agent;
    toggle.setAttribute('aria-expanded', String(Boolean(agent) && open));
    toggle.title = TEXT.git.toggle;
    const count = el('span', 'git-count', String(agent?.dirty ?? 0));
    count.hidden = !agent?.dirty;
    toggle.replaceChildren(el('span', 'git-icon'), el('span', '', 'Git'), count);
  }

  function section(title, total, ...children) {
    const box = el('section', 'git-section');
    const head = el('h3', '', title);
    if (total !== null) head.append(el('span', 'git-total', String(total)));
    box.append(head, ...children);
    return box;
  }

  function diffView(result) {
    if (!result) return el('p', 'git-empty', TEXT.git.loading);
    if (result.error) return el('p', 'git-empty', TEXT.git.failed);
    if (result.binary) return el('p', 'git-empty', TEXT.git.binary);
    const pre = el('pre', 'git-diff');
    for (const line of result.diff.replace(/\n$/, '').split('\n')) {
      if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(line)) continue;
      const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : '';
      pre.append(el('span', kind, line || ' '));
    }
    if (result.truncated) pre.append(el('span', 'hunk', TEXT.git.truncated));
    return pre;
  }

  async function loadDiff(key, query) {
    const owner = agent.name;
    let result;
    try {
      result = await getJson(agentPath(`diff?${query}`));
    } catch {
      result = { error: true };
    }
    if (agent?.name !== owner) return;
    diffs.set(key, result);
    paint(true);
  }

  function entry(key, query, summary) {
    const item = el('div', 'git-item');
    const button = el('button', 'git-row');
    button.type = 'button';
    button.setAttribute('aria-expanded', String(opened.has(key)));
    button.append(...summary);
    button.addEventListener('click', () => {
      if (opened.delete(key)) return paint(true);
      opened.add(key);
      diffs.delete(key);
      paint(true);
      loadDiff(key, query);
    });
    item.append(button);
    if (opened.has(key)) item.append(diffView(diffs.get(key)));
    return item;
  }

  function fileRow(file) {
    const slash = file.path.lastIndexOf('/');
    const name = el('span', 'git-path');
    name.append(el('b', '', file.path.slice(slash + 1)), el('small', '', file.path.slice(0, Math.max(0, slash))));
    name.title = file.path;
    const stats = el('span', 'git-stats');
    if (file.added) stats.append(el('span', 'add', `+${file.added}`));
    if (file.removed) stats.append(el('span', 'del', `−${file.removed}`));
    const status = el('span', `git-status s-${file.status}`, file.status);
    status.title = TEXT.git.status[file.status] ?? file.status;
    return entry(`f:${file.path}`, `file=${encodeURIComponent(file.path)}`, [status, name, stats]);
  }

  function commitRow(commit) {
    const text = el('span', 'git-path');
    text.append(el('b', '', commit.subject), el('small', '', `${commit.author} · ${ago(commit.at)}`));
    text.title = commit.subject;
    return entry(`c:${commit.hash}`, `commit=${commit.hash}`, [el('span', 'git-node'), text, el('code', 'git-hash', commit.short)]);
  }

  function branchSection() {
    if (!data.branch) return section(TEXT.git.branch, null, el('p', 'git-warning', TEXT.chips.invalidClone));
    const card = el('div', 'git-card');
    card.append(el('code', 'git-branch', data.branch), el('span', 'git-base', TEXT.git.into(data.base)));
    const counts = el('div', 'git-counts');
    if (data.ahead !== null) counts.append(el('span', '', TEXT.git.ahead(data.ahead)));
    if (data.behind) counts.append(el('span', '', TEXT.git.behind(data.behind)));
    card.append(counts);
    if (data.branch !== data.expectedBranch) card.append(el('p', 'git-warning', TEXT.chips.wrongBranchNote));
    return section(TEXT.git.branch, null, card);
  }

  function reviewSection() {
    const card = el('div', 'git-card');
    const review = state.reviewCache[agent.name]?.value;
    const status = el('div', 'git-review');
    status.append(review ? reviewChip(review) : el('span', 'git-base', TEXT.git.loading));
    const pr = el('button', 'btn small primary', TEXT.actions.openPr(state.reviewName));
    const clean = el('button', 'btn small danger', TEXT.actions.clean);
    pr.type = clean.type = 'button';
    clean.disabled = running();
    clean.title = running() ? TEXT.actions.cleanRunning : '';
    const current = agent;
    pr.addEventListener('click', () => agentActions.openPrDialog(current));
    clean.addEventListener('click', () => agentActions.cleanDialog(current));
    const buttons = el('div', 'git-actions');
    buttons.append(pr, clean);
    card.append(status, buttons);
    return section(state.reviewName, null, card);
  }

  function content() {
    if (!data) return [el('p', 'git-empty', failed ? TEXT.git.failed : TEXT.git.loading)];
    const files = data.files.map(fileRow);
    if (!files.length) files.push(el('p', 'git-empty', TEXT.git.noChanges));
    if (data.moreFiles) files.push(el('p', 'git-empty', TEXT.git.more(data.moreFiles)));
    const commits = data.commits.map(commitRow);
    if (!commits.length) commits.push(el('p', 'git-empty', TEXT.git.noCommits));
    return [
      branchSection(),
      section(TEXT.git.changes, data.files.length + data.moreFiles, ...files),
      section(TEXT.git.commits, data.commits.length, ...commits),
      reviewSection(),
      el('p', 'git-foot', `${TEXT.chips.activity} ${ago(agent.lastActivity)}`),
    ];
  }

  function paint(force = false) {
    paintToggle();
    panel.hidden = !(agent && open);
    if (panel.hidden) return;

    const signature = JSON.stringify([agent.name, data, failed, state.reviewCache[agent.name]?.value, running()]);
    if (!force && signature === painted) return;
    painted = signature;

    const head = el('header', 'git-head');
    const close = el('button', 'git-close');
    close.type = 'button';
    close.title = TEXT.git.close;
    close.setAttribute('aria-label', TEXT.git.close);
    close.addEventListener('click', () => setOpen(false));
    head.append(el('h2', '', 'Git'), close);

    const body = el('div', 'git-body');
    body.append(...content());
    const scrolled = panel.querySelector('.git-body')?.scrollTop ?? 0;
    panel.setAttribute('aria-label', 'Git');
    panel.replaceChildren(head, body);
    body.scrollTop = scrolled;
  }

  async function load() {
    if (!agent || !open) return;
    const owner = agent.name;
    try {
      const [next] = await Promise.all([getJson(agentPath('git')), loadReview(owner)]);
      if (agent?.name !== owner) return;
      const changed = JSON.stringify(next) !== JSON.stringify(data);
      data = next;
      failed = false;
      if (changed) {
        for (const key of opened) {
          const [kind, id] = [key.slice(0, 1), key.slice(2)];
          loadDiff(key, kind === 'f' ? `file=${encodeURIComponent(id)}` : `commit=${id}`);
        }
      }
    } catch {
      if (agent?.name !== owner) return;
      failed = true;
    }
    paint();
  }

  toggle.addEventListener('click', () => setOpen(!open));

  return {
    show(next) {
      if (next?.name !== agent?.name) {
        data = null;
        failed = false;
        painted = '';
        opened.clear();
        diffs.clear();
        panel.replaceChildren();
      }
      agent = next;
      paint();
      load();
    },
    relabel() {
      paint(true);
    },
  };
}
