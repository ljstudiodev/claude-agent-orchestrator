// The dashboard page and its assets, served from public/.
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECURITY_HEADERS, sendError } from './http.js';

const PUBLIC_FOLDER = fileURLToPath(new URL('../../public/', import.meta.url));

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// Only these files are served from public/: no building a path from the URL
const PUBLIC_ASSETS = [
  'agent-actions.js',
  'agent.css',
  'api.js',
  'app.js',
  'attachments.js',
  'base.css',
  'branch.svg',
  'buttons.css',
  'chat.css',
  'chat.js',
  'check-row.js',
  'checks-card.js',
  'chips.js',
  'choice.css',
  'choice.js',
  'clip.svg',
  'command.js',
  'dialog.css',
  'dialog.js',
  'dom.js',
  'draft.js',
  'favicon.png',
  'flag-br.svg',
  'flag-es.svg',
  'flag-us.svg',
  'git-panel.js',
  'git.css',
  'help.css',
  'help.js',
  'hero.js',
  'i18n.js',
  'icon-check.svg',
  'icon-copy.svg',
  'icon-github.svg',
  'icon-gitlab.svg',
  'layout.css',
  'locale-es.js',
  'locale-pt.js',
  'log.js',
  'logo.png',
  'markdown-parse.js',
  'markdown.css',
  'markdown.js',
  'menu.js',
  'messages.js',
  'notify.js',
  'panel.js',
  'problems.js',
  'repo-access.js',
  'scroll.js',
  'select.css',
  'select.js',
  'setup-fields.js',
  'setup-text.js',
  'setup.css',
  'setup.js',
  'state.js',
  'tabs.js',
  'terminal.js',
  'text.js',
  'theme.js',
  'toasts.css',
  'tokens.css',
  'wordmark.png',
];

const STATIC_FILES = Object.fromEntries([['/', 'index.html'], ...PUBLIC_ASSETS.map((file) => [`/${file}`, file])]);

// cookieHeader: the session cookie, which goes out with the page itself and nothing else
export async function sendStatic(res, pathname, cookieHeader) {
  const file = STATIC_FILES[pathname];
  if (!file) return sendError(res, 404, 'Not found');
  try {
    const content = await readFile(join(PUBLIC_FOLDER, file));
    const headers = { ...SECURITY_HEADERS, 'Content-Type': CONTENT_TYPES[extname(file)] };
    if (file === 'index.html') headers['Set-Cookie'] = cookieHeader;
    res.writeHead(200, headers);
    res.end(content);
  } catch {
    sendError(res, 500, `Could not read public/${file}`);
  }
}
