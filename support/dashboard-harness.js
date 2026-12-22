// Starts a dashboard on a free port for a test and gives helpers that talk to it the way the
// browser does: first the page (which hands out the session cookie), then the API with that cookie.
import { request } from 'node:http';
import { createServer } from 'node:net';
import { createDashboard } from '../src/server/dashboard.js';

async function freePort() {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export async function startDashboard(options) {
  const port = await freePort();
  const dashboard = createDashboard({ ...options, port });
  await new Promise((resolve) => dashboard.server.listen(port, '127.0.0.1', resolve));

  const origin = `http://localhost:${port}`;

  // node:http, not fetch, because tests need to choose the Host and Origin headers
  const call = (method, path, { headers = {}, body, json = true } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
      const req = request(
        { host: '127.0.0.1', port, method, path, headers: { ...(json && payload ? { 'Content-Type': 'application/json' } : {}), ...headers } },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed;
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = undefined;
            }
            resolve({ status: res.statusCode, headers: res.headers, text, json: parsed });
          });
        },
      );
      req.on('error', reject);
      req.end(payload);
    });

  const page = await call('GET', '/', { headers: { Host: `127.0.0.1:${port}` } });
  const cookie = page.headers['set-cookie'][0].split(';')[0];
  const authed = (extra = {}) => ({ Cookie: cookie, Host: `127.0.0.1:${port}`, ...extra });

  return {
    dashboard,
    port,
    origin,
    cookie,
    call,
    authed,
    get: (path) => call('GET', path, { headers: authed() }),
    post: (path, body, extra = {}) => call('POST', path, { body, headers: authed({ Origin: origin, ...extra }) }),
    close: () => dashboard.close(),
  };
}
