// Every file in public/ must be served. The server only serves files it lists by name, so a new
// image or script that is not on the list fails silently in the browser (a 404 on an image or a mask
// just makes it disappear). This catches that.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import * as orchestrator from '../src/core/orchestrator.js';
import { startDashboard } from '../support/dashboard-harness.js';

process.chdir(mkdtempSync(join(tmpdir(), 'static-test-')));

const config = orchestrator.loadConfig({ REPO_URL: 'https://example.com/repo.git' });
let app;
before(async () => {
  app = await startDashboard({ config });
});
after(() => app.close());

const files = readdirSync(new URL('../public/', import.meta.url));

test('every file in public/ is served', async () => {
  assert.ok(files.length > 5);
  for (const file of files) {
    const path = file === 'index.html' ? '/' : `/${file}`;
    const response = await app.call('GET', path, { headers: { Host: `127.0.0.1:${app.port}` } });
    assert.equal(response.status, 200, `${path} is in public/ but the server does not serve it`);
  }
});

test('images are served with an image type', async () => {
  for (const file of files.filter((name) => name.endsWith('.png'))) {
    const response = await app.call('GET', `/${file}`, { headers: { Host: `127.0.0.1:${app.port}` } });
    assert.equal(response.headers['content-type'], 'image/png', file);
  }
});
