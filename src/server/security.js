// Anyone who can make this server do something can make an agent run commands on this
// computer, so every request is checked:
//  - Host must be the name the dashboard is reached by (blocks "DNS rebinding": a site
//    pointing its own domain at 127.0.0.1).
//  - /api needs the session cookie. It is random for each run of the server, only handed
//    out with the page itself, and SameSite=Strict, so other sites cannot use it.
//  - Actions (POST) also need an Origin from the dashboard itself and a JSON body.
import { randomBytes, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = 'orchestrator_session';

export function createGuard(port) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const sessionToken = randomBytes(32).toString('hex');

  return {
    allowsHost: (req) => allowedHosts.has(req.headers.host),
    allowsOrigin: (req) => allowedOrigins.has(req.headers.origin),

    hasValidCookie(req) {
      const value = (req.headers.cookie ?? '')
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${COOKIE_NAME}=`))
        ?.slice(COOKIE_NAME.length + 1);
      if (!value || value.length !== sessionToken.length) return false;
      return timingSafeEqual(Buffer.from(value), Buffer.from(sessionToken));
    },

    // The cookie travels with the page and nothing else
    cookieHeader: () => `${COOKIE_NAME}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`,
  };
}
